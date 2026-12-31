/**
 * Splat-detect overlay: labeled 3D object boxes from the `splat-detect` job.
 *
 * When a scan has been through the `splat-detect` world job, the server lands
 * two sidecars next to the source scan (see main.ts artifact allowlist):
 *
 *   /scans/<base>.interactions.json          splat-analyzer objects + boxes
 *   /scans/<base>.splat-detect.manifest.json run index (status/objectCount/prompt)
 *
 * `interactions.json` is copied verbatim from splat_analyzer's run_local.py; its
 * shape is `{ objects: [{ label, position{x,y,z}, rotation{x,y,z,w}, scale{x,y,z},
 * frames:[…] }], frame_annotations:{} }`. Each object is an oriented bounding box:
 * `position` is the centre, `scale` the full extent, `rotation` a quaternion.
 *
 * This module fetches both sidecars and, for the `ok` case, builds a THREE.Group
 * of wireframe boxes + label markers ready to attach under the selected scan's
 * root — mirroring the LingBot-Map overlay attach pattern so the transform gizmo
 * moves the boxes with the rest of the scan. Label DOM sprites are the viewer's
 * job (it owns the projected-label container); this module returns the world
 * positions + text so the caller can create them.
 */
import * as THREE from 'three'
import type { ScanManifest, SplatDetectManifest as ServerSplatDetectManifest } from '../world/types.ts'
import { type DetectObject, parseDetectObjects } from '../world/detect-objects.ts'
import {
  fetchScanSplatAlign,
  resolveSplatPlacement,
  scanArtifactBase,
  splatManifestUrl,
  staleSplatDerivative,
  type SplatPlace,
  type SplatTrainManifest,
} from './splat-layer.ts'

// The interactions.json shape + parser moved to ../world/detect-objects.ts so
// the server-side memory push can read the same sidecar without type-importing
// this file (it imports `three`) — ADR 0001/0002. Re-exported here because
// this module has been the import point for both since they were written.
export { type DetectObject, type DetectObjectRecord, parseDetectObjects, parseDetectRecords } from '../world/detect-objects.ts'

/**
 * Viewer-side read of a splat-detect manifest — the real server type
 * (SplatDetectManifest, defined in src/world/manifests.ts as an extension of
 * PipelineManifestBase and re-exported from src/world/types.ts), loosened
 * for older on-disk manifests: `schemaVersion`/`tool` predate this ticket's
 * shared envelope, `prompt` predates detect's open-vocab prompt support, and
 * `timing.elapsedMs` predates timing being recorded at all.
 */
export type SplatDetectManifest = Omit<ServerSplatDetectManifest, 'schemaVersion' | 'tool' | 'prompt' | 'timing'> & {
  schemaVersion?: number
  tool?: string
  prompt?: string
  timing?: { elapsedMs?: number }
}

export interface DetectLabelMarker {
  text: string
  frameVotes?: number
  score?: number
  /** A zero extent uses a placeholder wireframe. It must never clip the splat. */
  canCrop: boolean
  /** The box the caption names, which says where the caption stands. */
  object: THREE.Object3D
}

export interface ScanDetectLayer {
  scanId: string
  manifest: SplatDetectManifest
  /** Detection succeeded, but its coordinates no longer describe this scan. */
  unavailable?: string
  /** Wireframe-box group, ready to attach under the scan root. It carries the splat's own placement there. */
  boxesGroup: THREE.Group
  /** Label text and box for each detected object. */
  labels: DetectLabelMarker[]
  objectCount: number
}

/** URL of a scan's splat-detect manifest on the gated artifact route. */
export function detectManifestUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat-detect.manifest.json`)}`
}

/** URL of a scan's interactions.json on the gated artifact route. */
export function detectInteractionsUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.interactions.json`)}`
}

const BOX_MATERIAL = new THREE.LineBasicMaterial({
  color: 0x7cc4ff,
  transparent: true,
  opacity: 0.9,
})

/**
 * Build a wireframe-box group + label anchors from parsed detect objects.
 * Each box is a unit BoxGeometry edge set scaled to the object's extent and
 * placed/oriented by its pose. Exported so the unit/integration test can build
 * boxes without hitting the network.
 */
export function buildDetectBoxes(objects: DetectObject[]): {
  group: THREE.Group
  labels: DetectLabelMarker[]
} {
  const group = new THREE.Group()
  group.name = 'splat-detect-boxes'
  // Their switch alone shows or hides them, in every view mode (SceneEditor.setMode).
  group.userData['overView'] = true
  const labels: DetectLabelMarker[] = []
  const unitEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1))
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i]!
    const box = new THREE.LineSegments(unitEdges, BOX_MATERIAL)
    box.scale.set(Math.abs(obj.scale.x) || 0.1, Math.abs(obj.scale.y) || 0.1, Math.abs(obj.scale.z) || 0.1)
    box.position.set(obj.position.x, obj.position.y, obj.position.z)
    if (obj.rotation) {
      box.quaternion.set(obj.rotation.x, obj.rotation.y, obj.rotation.z, obj.rotation.w).normalize()
    }
    box.name = `detect-box-${i}-${obj.label}`
    box.userData['label'] = obj.label
    box.userData['detectIndex'] = i
    group.add(box)
    labels.push({
      text: obj.label, object: box, frameVotes: obj.frameVotes, score: obj.score,
      canCrop: Object.values(obj.scale).every(n => n > 0)
        && (!obj.rotation || Math.hypot(obj.rotation.x, obj.rotation.y, obj.rotation.z, obj.rotation.w) > 0),
    })
  }
  return { group, labels }
}

/**
 * Fetch a scan's splat-detect sidecars and build the box overlay. Returns null
 * when the scan has no detect manifest yet (the job hasn't run). `fetcher` is
 * injectable so callers can add an access token / route it at a test server,
 * mirroring fetchScanSplatLayer / fetchLingBotMapArtifacts.
 */
export async function fetchScanDetectLayer(
  scan: ScanManifest,
  fetcher: (url: string) => Promise<Response> = fetch,
  place: SplatPlace = {},
): Promise<ScanDetectLayer | null> {
  const manifestResp = await fetcher(detectManifestUrl(scan))
  if (!manifestResp.ok || manifestResp.status === 204) return null
  const manifest = (await manifestResp.json()) as SplatDetectManifest

  const empty = new THREE.Group()
  empty.name = 'splat-detect-boxes'
  if (manifest.status !== 'ok') {
    return { scanId: scan.scanId, manifest, boxesGroup: empty, labels: [], objectCount: 0 }
  }

  // A retrain can leave the previous interactions file in place. Never draw or crop
  // those boxes in the new coordinate frame. LingBot boxes belong to a different source.
  const unavailable = (message: string): ScanDetectLayer =>
    ({ scanId: scan.scanId, manifest, boxesGroup: empty, labels: [], objectCount: 0, unavailable: message })
  if ((manifest.scanId && manifest.scanId !== scan.scanId) ||
      (manifest.sessionId && scan.sessionId && manifest.sessionId !== scan.sessionId)) {
    return unavailable('These boxes belong to another scan. Run Detect objects again.')
  }
  let train: SplatTrainManifest | undefined
  if (manifest.input !== 'lingbot-point-cloud') {
    const response = await fetcher(splatManifestUrl(scan))
    if (response.ok && response.status !== 204) train = (await response.json()) as SplatTrainManifest
    if (manifest.input === 'splat' && train?.status !== 'ok') {
      return unavailable('The source splat is unavailable. Check training before reviewing objects.')
    }
    if (train?.status === 'ok' && staleSplatDerivative(train, manifest)) {
      return unavailable('These boxes do not match the current splat. Run Detect objects again.')
    }
  }

  const interactionsResp = await fetcher(detectInteractionsUrl(scan))
  if (!interactionsResp.ok) {
    return { scanId: scan.scanId, manifest, boxesGroup: empty, labels: [], objectCount: manifest.objectCount ?? 0 }
  }
  let objects: DetectObject[] = []
  try {
    objects = parseDetectObjects(await interactionsResp.json())
  } catch (e) {
    console.warn('[splat-detect] interactions parse failed:', e)
  }
  const { group, labels } = buildDetectBoxes(objects)
  if (objects.length > 0 && train?.status === 'ok') {
    resolveSplatPlacement(train, await fetchScanSplatAlign(scan, train, fetcher), scan, place).place(group)
  }
  return {
    scanId: scan.scanId,
    manifest,
    boxesGroup: group,
    labels,
    objectCount: manifest.objectCount ?? objects.length,
  }
}
