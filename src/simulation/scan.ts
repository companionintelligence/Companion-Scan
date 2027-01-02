import type { ARProvider, Pose, SceneCapability } from '../ar/provider'
import { exportToGLB, type SimulationTag } from '../export/gltf'
import { sceneVolumeDetection } from '../scene/scene-objects'
import { PointCloud } from '../scene/pointcloud'
import type { StoredDetection } from '../scene/store'
import { isCapacitorShell } from '../shared/api-base'
import { isStableObjectId } from '../shared/object-id'
import { MAX_DEPTH_M } from '../shared/panoptic_lift'
import { saveFile } from '../shared/save-file'
import { resolveDetections } from '../spatial/resolver'
import { castSceneRay } from '../spatial/scene-raycast'
import type { SceneGraphSummary, SceneVolume } from '../world/types'
import { repairSurface } from './surface-repair'
import { poseAt, startSimulation, type Observation, type SimulationContext } from './studio'

const eye = { x: 0, y: 0, z: 0 }
const identity = { x: 0, y: 0, z: 0, w: 1 }

// The resolver normally tests the box centre. With a foreground mask the
// centre might be empty, e.g. a chair back, so supply its interior pixel hit.
function maskProvider(pose: Pose, hit: { point: typeof eye; distance: number }): ARProvider {
  return {
    start: async () => {}, stop: () => {},
    captureFrame: async () => { throw new Error('Simulation has no camera') },
    hitTest: () => ({ position: hit.point, distance: hit.distance, rotation: identity }),
    featurePoints: () => [], getPose: () => pose, isTracking: () => true,
    trackingStatus: () => 'NORMAL', scaleKind: () => 'estimated-metric',
    getCameraFovY: () => 2 * Math.atan(720 / 960) * 180 / Math.PI,
    getCameraAspect: () => 960 / 720,
  }
}

/** Run the live placement and export paths with just this replay's data in memory. */
async function prepareSimulation({ env, positions, indices, texture }: SimulationContext) {
  const points = []
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (let i = 0; i < positions.length; i += 3) {
    const p = { x: positions[i], y: positions[i + 1], z: positions[i + 2] }
    for (const axis of ['x', 'y', 'z'] as const) {
      min[axis] = Math.min(min[axis], p[axis])
      max[axis] = Math.max(max[axis], p[axis])
    }
    if (i % 27 === 0) points.push(p)
  }
  const pointCloud = new PointCloud()
  pointCloud.add(points)

  // This local replay has no real GPS or calibrated project transform.
  const meshId = 'simulated-' + (env.room ?? 'hdri')
  const source = env.room === 'quest' ? 'meta-openxr' : 'webxr'
  const summary: SceneGraphSummary = {
    version: 1, source, referenceSpace: 'simulation-' + (env.room ?? 'hdri'), floorY: null, ceilingY: null,
    planes: [], volumes: [], meshes: [{
      id: meshId, source, semanticLabel: null, rawSemanticLabel: null,
      pose: { position: eye, rotation: identity }, boundsLocal: { min, max },
      vertexCount: positions.length / 3, triangleCount: indices.length / 3,
    }],
  }
  const sceneGraph: SceneCapability = {
    snapshot: () => summary,
    meshGeometry: id => id === meshId ? { positions, indices } : null,
    counts: () => ({ planes: 0, meshes: 1, volumes: summary.volumes.length }),
    roomSetupAvailable: false, startRoomSetup: async () => false, onChange: () => () => {},
  }
  const poseHistory = Array.from({ length: 61 }, (_, i) => poseAt(env, i / 60))
  const cameraPose = poseHistory[0]
  const sessionId = 'local-simulation-' + env.name
  const detections = new Map<string, StoredDetection>()
  const tags = new Map<string, SimulationTag>()
  const objects: Observation[] = []
  for (const obj of env.objects) {
    if ('anchor' in obj) {
      // Scene objects already have a position. Recasting them from the eye
      // would move the tag onto an occluder, especially in a furnished room.
      const [x, y, z] = obj.position
      const [qx, qy, qz, qw] = obj.quaternion
      const volume: SceneVolume = {
        id: obj.anchor, semanticLabel: obj.label, rawSemanticLabel: obj.label, source,
        center: { x, y, z }, rotation: { x: qx, y: qy, z: qz, w: qw },
        size: { x: obj.size[0], y: obj.size[1], z: obj.size[2] || .012 },
      }
      const det = sceneVolumeDetection(volume, cameraPose.timestamp, sessionId)
      det.objectId = obj.objectId
      det.description = 'Simulator anchor · ' + obj.anchor
      if (obj.placement === 'scene-plane') {
        // Only the display box has thickness. Keep the zero-depth source
        // extent and plane provenance in the exported tag and sidecar.
        det.placement = 'scene-plane'
        if (det.obb) det.obb.basis = 'manual'
      } else {
        summary.volumes.push(volume)
      }
      tags.set(obj.objectId, { thingId: obj.id, simulatorAnchor: { key: obj.anchor, size: obj.size } })
      detections.set(obj.objectId, det)
      objects.push(obj)
      continue
    }
    const [x, y, z] = obj.ray
    const hit = castSceneRay(summary, eye, { x, y, z }, sceneGraph.meshGeometry, { near: .1, far: 80 })
    if (!hit) throw new Error('Unplaced mask ' + obj.maskId)
    if (!isStableObjectId(obj.objectId) || detections.has(obj.objectId)) throw new Error('Invalid simulation object ID')
    const raw = {
      label: obj.label, bbox: obj.bbox, confidence: obj.confidence, captureIndex: 1,
      description: 'Simulation · ' + env.title + ' · estimated monocular depth · mask ' + obj.maskId,
    }
    const [det] = await resolveDetections([raw], cameraPose.timestamp, {
      provider: maskProvider(cameraPose, hit), cameraPose, sessionId,
    })
    if (!det) throw new Error('Lost tag for mask ' + obj.maskId)
    // Only a verified long mesh ray may replace a rejected live hit. Never
    // export the resolver's fixed-distance fallback as reconstructed geometry.
    if (det.placement === 'fallback' && hit.distance > MAX_DEPTH_M) {
      det.worldPos = hit.point
      det.worldRot = identity
      delete det.seenFrom
      det.placement = 'depth'
      det.observations = det.observations.map(o => ({ ...o, worldPos: hit.point, worldRot: identity }))
      det.description += ' · mesh ray outside live range'
    } else if (det.placement !== 'hit-test') {
      throw new Error('Unresolved simulation placement for mask ' + obj.maskId)
    }
    det.objectId = obj.objectId
    detections.set(obj.objectId, det)
    tags.set(obj.objectId, {
      thingId: obj.id,
      ...(obj.recognition ? { recognition: obj.recognition } : {}),
      mask: {
        id: obj.maskId, sha256: obj.maskSha256, pixel: obj.pixel, iou: obj.maskIoU, rangeM: hit.distance, ray: obj.ray,
        ...(obj.views ? { views: obj.views, iouBasis: 'projected-mask-consensus' as const } : {}),
      },
    })
    const p = det.worldPos
    objects.push({ ...obj, position: [p.x, p.y, p.z], placement: det.placement, rangeM: hit.distance })
  }

  // Only the display and exported surface can change. Both variants retain the exact
  // same detections, observed points and ray hits on the unmodified source grid.
  const original = { positions, indices, uv: texture.uv }
  const corrected = env.room ? undefined : repairSurface(original, texture.image)
  async function write(useRepair: boolean) {
    const fixed = useRepair ? corrected : undefined
    const surface = fixed ?? original
    const repair = fixed?.repair
    const output: SceneCapability = { ...sceneGraph }
    if (fixed) {
      const lo = { ...min }, hi = { ...max }
      for (let i = positions.length; i < fixed.positions.length; i += 3) {
        lo.x = Math.min(lo.x, fixed.positions[i])
        lo.y = Math.min(lo.y, fixed.positions[i + 1])
        lo.z = Math.min(lo.z, fixed.positions[i + 2])
        hi.x = Math.max(hi.x, fixed.positions[i])
        hi.y = Math.max(hi.y, fixed.positions[i + 1])
        hi.z = Math.max(hi.z, fixed.positions[i + 2])
      }
      output.snapshot = () => ({
        ...summary,
        meshes: [{
          ...summary.meshes[0], boundsLocal: { min: lo, max: hi },
          vertexCount: fixed.positions.length / 3, triangleCount: fixed.indices.length / 3,
        }],
      })
      output.meshGeometry = id => id === meshId ? fixed : null
    }
    const result = await exportToGLB({
      store: { sessionId, serverSessionOfThisRun: null, currentRunDetections: () => detections },
      pointCloud, poseHistory, sceneGraph: output,
      simulation: {
        tags, texture: { image: texture.image, uv: surface.uv }, provenance: env.room ? {
          environment: env.name, source: env.room, sourceSha256: env.sourceSha256,
          cameraOrigin: env.cameraOrigin, origin: env.origin, yaw: env.yaw, depth: 'simulator-geometry',
        } : {
          environment: env.name, source: env.source, origin: env.origin, yaw: env.yaw,
          ...(repair ? { surfaceRepair: repair } : {}),
          depth: 'estimated', model: env.model, models: env.models, depthRevision: env.depthRevision,
          exrSha256: env.exrSha256, frameSha256: env.frameSha256, gridSha256: env.gridSha256, textureSha256: env.textureSha256,
        },
      },
    }, { download: false, upload: false, filenamePrefix: 'simulation-' + env.name })
    if (result.upload !== 'skipped' || !result.metadata) throw new Error('Invalid local export')
    return { objects, filename: result.filename, glb: result.glb, metadata: result.metadata }
  }
  return { original, corrected, write }
}

/** Standalone export uses the same corrected surface as the initial Scan view. */
export async function buildScanSimulation(context: SimulationContext, useRepair = true) {
  return (await prepareSimulation(context)).write(useRepair)
}

export function startScanSimulation() {
  return startSimulation({
    app: 'Scan',
    async mount(context) {
      const { original, corrected, write } = await prepareSimulation(context)
      const native = isCapacitorShell()
      const controller = new AbortController()
      const message = document.createElement('span')
      message.setAttribute('role', 'status')
      const buttons: HTMLButtonElement[] = []
      function busy(value: boolean) {
        for (const button of buttons) button.disabled = value
      }
      const prepare = (result: Awaited<ReturnType<typeof write>>) => {
        const file = (name: string, blob: Blob) => ({
          name, blob, url: native ? null : URL.createObjectURL(blob),
        })
        return {
          glb: file(result.filename, new Blob([result.glb], { type: 'model/gltf-binary' })),
          json: file(result.filename.replace(/\.glb$/, '.json'), new Blob([result.metadata], { type: 'application/json' })),
        }
      }
      const initial = await write(true)
      const repaired = prepare(initial)
      let source: typeof repaired | undefined
      let selected = repaired
      const download = (id: string, label: string, kind: 'glb' | 'json') => {
        const button = document.createElement('button')
        buttons.push(button)
        button.id = id
        button.type = 'button'
        button.textContent = label
        button.addEventListener('click', async () => {
          // Keep browser downloads synchronous with the tap for user activation.
          const { name, blob, url } = selected[kind]
          if (url !== null) {
            const link = document.createElement('a')
            link.download = name
            link.href = url
            link.click()
            return
          }
          busy(true)
          message.textContent = 'Preparing file…'
          try {
            await saveFile(document, name, blob, controller.signal)
            message.textContent = ''
          } catch (error) {
            message.textContent = error instanceof RangeError
              ? 'This file is too large to share here. Export it in a browser.'
              : 'Could not share the file. Try again or export it in a browser.'
          } finally {
            busy(false)
          }
        }, { signal: controller.signal })
        context.actions.append(button)
      }
      download('sim-export', 'Export GLB', 'glb')
      download('sim-metadata', 'Metadata', 'json')
      if (corrected && corrected.repair.addedTriangles) {
        const toggle = document.createElement('button')
        const label = document.createElement('span')
        const detail = document.createElement('small')
        label.textContent = 'Surface repair'
        label.append(detail)
        toggle.append(label)
        toggle.type = 'button'
        toggle.id = 'sim-repair'
        toggle.setAttribute('role', 'switch')
        toggle.setAttribute('aria-label', 'Surface repair')
        toggle.title = 'Switch the preview and both downloads. The original depth and tags are preserved.'
        buttons.push(toggle)
        context.actions.append(toggle)
        function preview(on: boolean) {
          toggle.setAttribute('aria-checked', String(on))
          detail.textContent = on ? 'Preview and export repaired mesh' : 'Preview and export original mesh'
          context.previewSurface?.(on && corrected ? corrected : original)
        }
        preview(true)
        toggle.addEventListener('click', async () => {
          const on = selected !== repaired
          busy(true)
          preview(on)
          message.textContent = ''
          try {
            // Generate the original only on demand. A redo uses the exact first download.
            if (!on && !source) {
              message.textContent = 'Preparing original files…'
              const result = await write(false)
              if (controller.signal.aborted) return
              source = prepare(result)
            }
            selected = on ? repaired : source!
            message.textContent = ''
          } catch {
            preview(!on)
            message.textContent = 'Could not switch meshes. Your previous export is still selected.'
          } finally {
            busy(false)
          }
        }, { signal: controller.signal })
      }
      context.actions.append(message)
      return {
        objects: initial.objects,
        dispose() {
          controller.abort()
          for (const pair of [source, repaired]) {
            if (pair?.glb.url) URL.revokeObjectURL(pair.glb.url)
            if (pair?.json.url) URL.revokeObjectURL(pair.json.url)
          }
          for (const button of buttons) button.remove()
          message.remove()
        },
      }
    },
  })
}
