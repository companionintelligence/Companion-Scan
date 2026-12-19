/** Join evidence in scan space on an export copy. The original GLB, masks, edits and sidecars are never rewritten. */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { Primitive, type Document, type Node } from '@gltf-transform/core'
import { photoSessionMatches } from './photo_session.ts'
import { multiplyMat4 } from '../src/world/mat4.ts'
import { transformPoint } from '../src/world/geo.ts'
import { isSplatPrimitive } from './layers/khr_gaussian_splatting.ts'
import { isMaskEngine } from '../src/shared/mask-engines.ts'
import { isObjectId, legacyObjectName } from '../src/shared/object-id.ts'
import { parseDetectObjects } from '../src/world/detect-objects.ts'
import { splatMaskLinks } from './splat/splat_mask_match.ts'
import { splatPoseFrame } from '../src/world/splat-frame.ts'
import type { ScanManifest, Vec3, Quat, WorldJob } from '../src/world/types.ts'
import type { SenseNovaEvidence } from './sensenova_artifacts.ts'
import { readSidecarDetections, readVec3, readQuat, type SidecarDetection } from './world/sidecar_detections.ts'
import { GROUNDED_MASKS, WILDLIFE_MASKS } from './grounded_sam2.ts'
import type { PanopticDetectionsSidecar } from './panoptic/panoptic_lift.ts'

type Fields = Record<string, unknown>
interface Candidate {
  objectId: string
  label: string
  worldPos: Vec3
  confidence: number | null
  size?: Vec3
  rotation?: Quat
  /** Derived from the server's manifests and keyframe log. Never read from GLB extras. */
  canLinkMask?: boolean
  cells5cm?: number[][]
  evidence: Fields
}

export interface ScanTags {
  capture: SidecarDetection[]
  candidates: Candidate[]
  summary: Fields
  warnings: string[]
}

const hash = (input: string) => createHash('sha256').update(input).digest('hex')
const id = (source: string, key: unknown) => source + '-' + hash(JSON.stringify(key)).slice(0, 24)
const finiteScore = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1
const validLabel = (s: unknown): s is string => typeof s === 'string' && !!s.trim() && s.length <= 200 && !/[\u0000-\u001f]/.test(s)
const fileName = /^kf-\d+\.(?:jpg|jpeg|png)$/i
const digest = /^[a-f0-9]{64}$/

/** Link validated outputs only to views of the very same bytes. A frame match never changes a
 * label, score, mask, pose or review decision. Store the manifest once per scan, outside the nodes. */
export function withSenseNovaContext(tags: ScanTags, scanId: string, jobs: WorldJob[]): ScanTags {
  const latest = new Map<string, {jobId: string; evidence: SenseNovaEvidence}>()
  for (const job of jobs.filter(j => j.scanId === scanId && j.type === 'sensenova-vision' &&
    j.status === 'completed' && j.outcome !== 'skipped').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))) {
    const meta = job.artifacts?.find(a => a.type === 'sensenova-output')?.metadata
    const ev = meta?.evidence as SenseNovaEvidence | undefined
    if (!ev || latest.has(ev.task) || !Array.isArray(ev.inputs) || !ev.inputs.length ||
        !Array.isArray(ev.outputs) || !ev.outputs.length ||
        !ev.inputs.every(i => i && fileName.test(i.file) && digest.test(i.sha256)) ||
        !ev.outputs.every(o => o && validLabel(o.file) && !/[\\/]/.test(o.file) &&
          digest.test(o.sha256) && Number.isSafeInteger(o.bytes) && o.bytes > 0)) continue
    latest.set(ev.task, {jobId:job.jobId,evidence:ev})
  }
  if (!latest.size) return tags
  const used = new Set<string>()
  const candidates = tags.candidates.map(candidate => {
    const observations = candidate.evidence.observations
    if (!Array.isArray(observations)) return candidate
    const views = observations.map(view => {
      const matches = [...latest.values()].filter(({evidence}) =>
        evidence.inputs.some(i => i.file === view.file && i.sha256 === view.imageSha256))
      if (!matches.length) return view
      const frameContextJobs = matches.map(({jobId}) => jobId)
      frameContextJobs.forEach(id => used.add(id))
      return {...view, frameContextJobs}
    })
    return {...candidate, evidence:{...candidate.evidence, observations:views}}
  })
  if (!used.size) return tags
  const senseNovaFrames = [...latest.values()].filter(job => used.has(job.jobId))
  return {...tags, candidates, summary:{...tags.summary, senseNovaFrames}}
}

async function file(path: string, limit = 16 << 20, since = 0) {
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.size > limit || stat.mtimeMs < since) return null
    return await fs.readFile(path, 'utf8')
  } catch { return null }
}

async function record<T = Fields>(path: string, since = 0, limit?: number): Promise<T | null> {
  const text = await file(path, limit, since)
  if (!text) return null
  try { return JSON.parse(text) as T } catch { return null }
}

interface MaskFrame {
  file: string
  sha256: string
  recordSha256: string
  depthSha256: string
  depthSource: string
  epoch: number
  width: number
  height: number
  instances: Array<{
    label: string; detectorScore: number; predictedIoU: number | null; bboxPx: number[]; areaPx: number
    depthCoverage: number; depthSamples: number; medianDepthM: number; review: string[]
    detectorBoxPxXYWH?: number[]; biologySkipped?: string
    maskPng?: string
    biology?: { group: string; candidates: Array<{ label: string; cosine: number }> }
  }>
}
interface Masks {
  scanId: string; sessionId: string; engine: string; models: Record<string, string>; threshold?: number; frames: MaskFrame[]
  objects: Array<{ label: string; confidence: number; worldPos: Vec3; visibleSizeM: Vec3; views: Record<string, number>; cells5cm?: number[][] }>
}

/** Keep the intrinsics and camera-to-scan pose that actually supported each mask, never the rest of a log line. */
function cameraFor(row: Fields, f: MaskFrame) {
  const pose = row.pose as Fields | undefined
  const position = readVec3(pose?.position), rotation = readQuat(pose?.rotation)
  const lens = (f.depthSource === 'color-frame' ? (row.depth as Fields)?.intrinsics : row.intrinsics) as Fields | undefined
  if (!position || !rotation || !lens) return
  const { fx, fy, cx, cy } = lens
  if (![fx, fy, cx, cy].every(Number.isFinite) || Number(fx) <= 0 || Number(fy) <= 0 ||
      Math.abs(Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) - 1) > 0.01) return
  return { position, rotation, intrinsicsPx: { fx, fy, cx, cy }, lookAxis: '-z', upAxis: 'y' }
}

async function addMasks(tags: ScanTags, session: string, scan: ScanManifest, artifact: typeof GROUNDED_MASKS | typeof WILDLIFE_MASKS, meta: Fields | null) {
  const wildlife = artifact === WILDLIFE_MASKS
  const data = await record<Masks>(session + '/' + artifact, 0, 32 << 20)
  if (!data || !isMaskEngine(data.engine) || data.scanId !== scan.scanId || data.sessionId !== scan.sessionId ||
      (data.engine === 'megadetector-sam2') !== wildlife ||
      !Array.isArray(data.objects) || !Array.isArray(data.frames)) return
  const frames = new Map(data.frames.map(f => [f.file, f]))
  const records = new Map<string, { hash: string; row: Fields }>()
  const epochs = meta?.frameEpochs as Fields | undefined
  const scene = meta?.sceneGraph as Fields | undefined
  // Inspect the whole log: a training photo need not have been selected for segmentation.
  let firstSpace: string | undefined
  let metric = !!scan.sessionId && meta?.sessionId === scan.sessionId &&
    (scan.scaleKind == null || scan.scaleKind === 'metric') && frames.size === data.frames.length &&
    !wildlife
  for (const line of (await file(session + '/keyframes.jsonl', 32 << 20) ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      const epoch = row.epoch
      if (!Number.isSafeInteger(epoch) || epoch < 0 || !['webxr-metric', 'native-metric'].includes(row.scaleMode) ||
          (scan.scaleMode != null && scan.scaleMode !== row.scaleMode) ||
          (row.arRunId != null && typeof row.arRunId !== 'string') ||
          [epochs?.baseEpoch, epochs?.currentEpoch, epochs?.floorEpoch, scene?.epoch].some(e => e != null && e !== epoch) ||
          (meta?.arRunId != null && meta.arRunId !== row.arRunId)) metric = false
      const space = JSON.stringify([row.arRunId ?? null, epoch, row.scaleMode])
      firstSpace ??= space
      if (firstSpace !== space || records.has(row.file)) metric = false
      if (frames.has(row.file)) records.set(row.file, { hash: hash(line), row })
    } catch { metric = false }
  }
  const total = data.frames.reduce((n, f) => n + f.instances.length, 0)
  let used = 0
  const cameras = new Map<string, ReturnType<typeof cameraFor>>()
  const rejected: Record<string, number> = {}
  for (const f of frames.values()) {
    for (const mask of f.instances) for (const reason of mask.review) {
      if (/^[a-z-]{1,48}$/.test(reason)) rejected[reason] = (rejected[reason] ?? 0) + 1
    }
  }
  for (const obj of data.objects.slice(0, 192)) {
    if (wildlife && (obj.label !== 'animal' || Object.keys(obj.views).length !== 1)) continue
    const worldPos = readVec3(obj.worldPos), size = readVec3(obj.visibleSizeM)
    if (!worldPos || !size || Math.min(size.x, size.y, size.z) < 0 || !validLabel(obj.label) || !finiteScore(obj.confidence)) continue
    const observations = []
    for (const [name, index] of Object.entries(obj.views)) {
      const f = frames.get(name), m = f?.instances[index]
      const record = records.get(name)
      if (!f || !m || !record || !fileName.test(name) || !digest.test(f.sha256) || !digest.test(f.depthSha256) ||
          !f.recordSha256 || f.recordSha256 !== record.hash ||
          (record.row.imageSha256 != null && record.row.imageSha256 !== f.sha256) ||
          (record.row.depthSha256 != null && record.row.depthSha256 !== f.depthSha256) || m.label !== obj.label || m.review.length ||
          !finiteScore(m.detectorScore) || !finiteScore(m.depthCoverage) || m.depthCoverage < 0.50 ||
          !Number.isInteger(m.depthSamples) || m.depthSamples < 24) continue
      const biology = m.biology?.candidates?.slice(0, 3)
        .filter(c => validLabel(c.label) && Number.isFinite(c.cosine) && Math.abs(c.cosine) <= 1)
        .map(({ label, cosine }) => ({ label, cosine }))
      observations.push({
        file: name, index, imageSha256: f.sha256, depthSha256: f.depthSha256, recordSha256: f.recordSha256,
        ...(typeof m.maskPng === 'string' ? { maskSha256: createHash('sha256').update(Buffer.from(m.maskPng, 'base64')).digest('hex') } : {}),
        ...(wildlife && Number.isFinite(record.row.timestamp) ? { timestamp: record.row.timestamp } : {}),
        ...(wildlife && Array.isArray(m.detectorBoxPxXYWH) && m.detectorBoxPxXYWH.length === 4 &&
          m.detectorBoxPxXYWH.every(Number.isFinite) ? { detectorBoxPxXYWH: m.detectorBoxPxXYWH } : {}),
        ...(m.biologySkipped === 'small-crop' ? { biologySkipped: 'small-crop' } : {}),
        epoch: f.epoch, depthSource: f.depthSource, width: f.width, height: f.height, bboxPx: m.bboxPx,
        areaPx: m.areaPx, detectorScore: m.detectorScore, predictedIoU: m.predictedIoU,
        depthCoverage: m.depthCoverage, depthSamples: m.depthSamples, medianDepthM: m.medianDepthM,
        ...(biology?.length ? { biology: { status: 'unconfirmed', candidates: biology } } : {}),
      })
    }
    if (!observations.length || observations.length !== Object.keys(obj.views).length) {
      tags.warnings.push('A 3D tag has incomplete or replaced keyframe evidence and was omitted.')
      continue
    }
    for (const view of observations) {
      const camera = cameraFor(records.get(view.file)!.row, frames.get(view.file)!)
      if (camera) cameras.set(view.file, camera)
    }
    used += observations.length
    const first = observations[0]
    const origin = cameras.get(first.file)?.position
    // A second observation must bring a different image and a camera
    // centre at least a cell away. Retries cannot certify the same mask.
    const canLinkMask = !wildlife && metric && !!origin &&
      observations.every(view => {
        const row = records.get(view.file)!.row
        return cameras.has(view.file) && row.epoch === view.epoch &&
          (view.depthSource === 'color-frame' || view.depthSource === 'sensor-reprojected') &&
          !!view.maskSha256 && row.imageSha256 === view.imageSha256 && row.depthSha256 === view.depthSha256
      }) &&
      new Set(observations.map(view => view.imageSha256)).size === observations.length &&
      observations.some(view => {
        const p = cameras.get(view.file)!.position
        return Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) >= 0.05
      })
    const objectId = id('rgbd', [scan.scanId, data.engine, obj.label, first.imageSha256, first.bboxPx,
      ...(wildlife ? [first.file, first.index] : [])])
    tags.candidates.push({
      label: obj.label, confidence: obj.confidence, worldPos, size, objectId,
      ...(canLinkMask ? { canLinkMask } : {}),
      cells5cm: wildlife ? undefined : obj.cells5cm,
      evidence: { source: data.engine, meshInputId: objectId, basis: 'visible-depth', visibleSizeM: size, observations, viewCount: observations.length,
        ...(wildlife ? { temporalScope: 'sighting' } : {}) },
    })
  }
  tags.summary[wildlife ? 'wildlife' : 'masks'] = { engine: data.engine, models: data.models, total, placed: used, unplaced: total-used, rejected,
    ...(finiteScore(data.threshold) ? { threshold: data.threshold } : {}),
    bboxFormat: 'pixel-xyxy-inclusive', cameraToScan: Object.fromEntries(cameras) }
}

function addPanoptic(tags: ScanTags, sidecar: PanopticDetectionsSidecar, scan: ScanManifest) {
  if ((sidecar.metricFrame && sidecar.schemaVersion !== 2) || sidecar.source !== 'panoptic-lift' || sidecar.scanId !== scan.scanId ||
      (sidecar.sessionId && sidecar.sessionId !== scan.sessionId) || !Array.isArray(sidecar.detections)) return
  for (const detection of sidecar.detections.slice(0, 1024)) {
    const { file, label, segmentIndex, confidence, cameraSource, depthM, segScore, areaPx, centroidPx } = detection
    let position = readVec3(detection.worldPos)
    if (!position || !validLabel(label) || !fileName.test(file) || !Number.isInteger(segmentIndex) || !finiteScore(confidence)) continue
    if (cameraSource === 'solved') {
      const m = sidecar.metricFrame?.toScanFrame
      if (!m || m.length !== 16 || !m.every(Number.isFinite)) continue
      const { x, y, z } = position
      const coord = (i: number) => x*m[i] + y*m[i+1] + z*m[i+2] + m[i+3]
      position = readVec3({ x: coord(0), y: coord(4), z: coord(8) })
      if (!position) continue
    }
    tags.candidates.push({
      label, confidence, worldPos: position, objectId: id('panoptic', [scan.scanId, file, segmentIndex, label]),
      evidence: { source: 'panoptic-lift', basis: 'point-cloud', file, segmentIndex, segScore, areaPx, centroidPx,
        depthM, cameraSource: cameraSource ?? 'capture', residualM: sidecar.metricFrame?.residualM },
    })
  }
}

/** Only verified capture-space boxes. A solver-space PLY is never assumed to share the scan's axes or scale. */
async function addSplat(tags: ScanTags, base: string, since: number, scan: ScanManifest) {
  const ply = await fs.lstat(base + '.splat.ply').catch(() => null)
  if (!ply?.isFile() || ply.mtimeMs < since) return
  const train = await record<Parameters<typeof splatPoseFrame>[0] & Fields>(base + '.splat-train.manifest.json', ply.mtimeMs)
  const detect = await record(base + '.splat-detect.manifest.json', ply.mtimeMs)
  if (detect?.status !== 'ok' || detect.input !== 'splat') return
  if (train?.status !== 'ok' || splatPoseFrame(train) !== 'capture' || train.tool === 'splatkit') {
    tags.warnings.push('Splat boxes are outside the verified capture frame and were omitted.')
    return
  }
  if ([train, detect].some(m => (m.scanId != null && m.scanId !== scan.scanId) ||
      (m.sessionId != null && m.sessionId !== scan.sessionId))) {
    tags.warnings.push('Splat boxes belong to another scan or session and were omitted.')
    return
  }
  const canLinkMask = train.poseFrame === 'capture' && (train.otherEpochFrames ?? 0) === 0 &&
    !!scan.sessionId && [train, detect].every(m => m.sessionId === scan.sessionId && m.scanId === scan.scanId)
  const interactions = await record(base + '.interactions.json', ply.mtimeMs)
  for (const obj of parseDetectObjects(interactions).slice(0, 512)) {
    const { label, position, scale, rotation, score, frameVotes } = obj
    if (!validLabel(label) || !rotation || Math.min(scale.x, scale.y, scale.z) <= 0 ||
        Math.abs(Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w)-1) > 0.01) continue
    tags.candidates.push({
      label, confidence: finiteScore(score) ? score : null, worldPos: position, size: scale, rotation,
      objectId: id('splat', [scan.scanId, label, position, scale]),
      ...(canLinkMask ? { canLinkMask } : {}),
      evidence: { source: 'splat-detect', basis: 'splat-box', frameVotes, scale, rotation },
    })
  }
}

export async function readScanTags(base: string, scan: ScanManifest, session: string | null): Promise<ScanTags> {
  const meta = await record(base + '.json')
  const tags: ScanTags = { capture: readSidecarDetections(meta?.detections), candidates: [], warnings: [], summary: {} }
  const since = (await fs.lstat(base + '.glb').catch(() => null))?.mtimeMs ?? 0
  const epochs = meta?.frameEpochs as { mixedEpochs?: boolean } | undefined
  if (epochs?.mixedEpochs || scan.scaleKind === 'arbitrary') {
    tags.warnings.push('Derived tags omitted because the scan mixes epochs or has arbitrary scale.')
    return tags
  }
  const panoptic = await record<PanopticDetectionsSidecar>(base + '.panoptic.detections.json', since)
  // Derived masks belong to the registered capture, even when a world still lists a moved scan.
  if (session && (!meta?.sessionId || meta.sessionId === scan.sessionId) &&
      (meta?.source !== 'quest-passthrough' || await photoSessionMatches(session, scan, meta))) {
    await addMasks(tags, session, scan, GROUNDED_MASKS, meta)
    await addMasks(tags, session, scan, WILDLIFE_MASKS, meta)
  }
  if (panoptic) addPanoptic(tags, panoptic, scan)
  await addSplat(tags, base, since, scan)
  return tags
}

/** Translucent proxy geometry makes tag nodes pickable after re-import by Three.js. Shared immutable mesh. */
function proxy(doc: Document) {
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer()
  const vertices = doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array([
    -0.5,-0.5,-0.5, 0.5,-0.5,-0.5, 0.5,0.5,-0.5, -0.5,0.5,-0.5,
    -0.5,-0.5,0.5, 0.5,-0.5,0.5, 0.5,0.5,0.5, -0.5,0.5,0.5,
  ]))
  const indices = doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([
    0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,0,4,7,0,7,3,1,2,6,1,6,5,
  ]))
  const material = doc.createMaterial('Tag overlay').setBaseColorFactor([0.03, 0.65, 0.91, 0.16]).setAlphaMode('BLEND').setMetallicFactor(0)
  return doc.createMesh('Tag proxy').setExtras({ role: 'tag-overlay', collision: false }).addPrimitive(doc.createPrimitive().setAttribute('POSITION', vertices).setIndices(indices).setMaterial(material))
}

// Keep the server's match on the live node only. The capture ID survives
// folding, and neither re-imported nor fabricated GLB extras can supply a view.
const maskSources = new WeakMap<Node, string>()
export function maskSource(node: Node) {
  return maskSources.get(node)
}

/** Run before edit replay so a hidden or renamed capture object takes any associated evidence with it. */
export function addScanTags(doc: Document, root: Node, scan: ScanManifest, tags: ScanTags, protectedIds: ReadonlySet<string> = new Set()) {
  const nodes = new Map<string, Node>()
  root.traverse(node => {
    const e = node.getExtras()
    if (typeof e.label === 'string') nodes.set(isObjectId(e.objectId) ? e.objectId : node.getName(), node)
  })
  let mesh: ReturnType<typeof proxy> | undefined
  const marker = (key: string, position: Vec3, size?: Vec3, rotation?: Quat) => {
    const node = doc.createNode(key).setMesh(mesh ??= proxy(doc)).setTranslation([position.x, position.y, position.z])
    node.setScale(size ? [Math.max(0.01, size.x), Math.max(0.01, size.y), Math.max(0.01, size.z)] : [0.04, 0.04, 0.04])
    if (rotation) {
      const { x, y, z, w } = rotation
      const n = Math.hypot(x,y,z,w)
      node.setRotation([x/n,y/n,z/n,w/n])
    }
    root.addChild(node)
    nodes.set(key, node)
    return node
  }
  for (const [i, item] of tags.capture.entries()) {
    const key = item.objectId ?? legacyObjectName(item.label, i+1)
    const old = nodes.get(key)
    const node = old ?? marker(key, item.obb?.center ?? item.worldPos, item.obb?.size, item.obb?.rotation ?? item.worldRot)
    node.setExtras({ objectType: 'detection', ...item, ...node.getExtras(), objectId: key,
      ...(!old ? { placeholder: true, collision: false, dimensionsEstimated: !item.obb || !['scene-volume', 'scene-mesh'].includes(item.obb.basis), dimensionsBasis: item.obb?.basis ?? 'marker' } : {}) })
  }
  const support = new Map<Node, number[][]>()
  const seen = new Set<string>()
  const links = splatMaskLinks(tags.candidates)
  const masks = new Map<string, Node>()
  const depthNodes = new Set<Node>()
  let linked = 0
  for (const candidate of tags.candidates) {
    const { objectId, label, worldPos, confidence, size, rotation, evidence } = candidate
    if (seen.has(objectId)) continue
    seen.add(objectId)
    // Conservative cross-producer match. Never collapse two groups the depth pass kept apart.
    const sighting = evidence.temporalScope === 'sighting'
    const splat = evidence.source === 'splat-detect'
    // A stored edit or graph binding belongs to this particular candidate.
    // Never fold its id away during a fresh export.
    const keep = protectedIds.has(objectId)
    const matches = sighting || keep ? [] : [...nodes.values()].filter(node => {
      const e = node.getExtras(), p = readVec3(e.worldPos)
      if (e.temporalScope === 'sighting') return false
      if (!p || ![e.label, e.aiLabel].some(s => typeof s === 'string' && s.toLowerCase() === label.toLowerCase())) return false
      // Centre proximity cannot override missing, conflicting or single-view depth evidence.
      if (splat && depthNodes.has(node)) return false
      if (evidence.source !== 'panoptic-lift' && Array.isArray(e.observations3D) &&
          e.observations3D.some(v => v?.source === evidence.source)) return false
      return Math.hypot(p.x-worldPos.x, p.y-worldPos.y, p.z-worldPos.z) < 0.08
    })
    const link = splat && !keep ? links.get(objectId) : undefined
    const mask = link && masks.get(link.maskId)
    if (mask) {
      // A second possible owner (e.g. a nearby capture object) vetoes both
      // automatic links. Keep the splat available for manual review.
      matches.push(mask)
      if (matches.length === 1) linked++
    }
    const target = matches.length === 1 ? matches[0] : marker(objectId, worldPos, size, rotation)
    if (evidence.basis === 'visible-depth') maskSources.set(target, objectId)
    if (!sighting && evidence.basis === 'visible-depth') {
      masks.set(objectId, target)
      depthNodes.add(target)
    }
    if (Array.isArray(candidate.cells5cm)) {
      const cells = support.get(target) ?? []
      for (const c of candidate.cells5cm) if (Array.isArray(c) && c.length === 4 && c.every(Number.isSafeInteger)) cells.push(c)
      support.set(target, cells)
    }
    const e = target.getExtras()
    const prior = Array.isArray(e.observations3D) ? e.observations3D : []
    target.setExtras({
      ...(matches.length === 1 ? e : {
        objectType: 'detection', objectId, label, aiLabel: label, labelSource: 'vision', origin: 'vision',
        ...(sighting ? { temporalScope: 'sighting' } : {}),
        worldPos, confidence, derivedBy: evidence.source, placement: evidence.basis === 'visible-depth' ? 'depth' : 'point-cloud',
        dimensionsEstimated: true, dimensionsBasis: evidence.basis, placeholder: true, collision: false, reviewedByUser: false, reviewRequired: true,
      }),
      observations3D: [...prior, { ...evidence, position: worldPos, confidence,
        ...(mask && target === mask ? { sourceObjectId: objectId, association: { basis: 'mask-cells-5cm', ...link } } : {}) }],
    })
  }
  root.setExtras({ ...root.getExtras(), scanTags: { schemaVersion: 1, frame: 'scan', upAxis: 'y', scaleKind: scan.scaleKind ?? 'unknown', ...tags.summary, ...(linked ? { splatMaskLinks: linked } : {}), warnings: tags.warnings } })
  return support
}

/** Categorical glTF vertex attribute, never a colour. Cell numbers are local to this scan.
 * Votes overlap at boundaries. Keep those cells unassigned, as well as single views, hides and moves.
 */
export function markSupportedPoints(doc: Document, root: Node, support: Map<Node, number[][]>) {
  if (!support.size) return
  const owners = new Map<string, number>()
  const keys = ['unassigned']
  for (const [node, cells] of support) {
    const e = node.getExtras()
    const valid = !node.isDisposed() && !e.movedByHand && isObjectId(e.objectId)
    const index = valid ? keys.push(String(e.objectId)) - 1 : 0
    for (const [x, y, z, votes] of cells) {
      const key = x + ',' + y + ',' + z
      owners.set(key, owners.has(key) || votes < 2 ? 0 : index)
    }
  }
  if (![...owners.values()].some(i => i > 0)) return
  let assigned = 0
  let total = 0
  root.traverse(node => {
    const mesh = node.getMesh()
    if (!mesh || (node.getName() !== 'point-cloud' && node.getExtras().type !== 'slam_feature_points')) return
    // Shared primitives can occur in arbitrary uploads. Do not label another instance with this pose.
    if (mesh.listParents().filter(p => p.propertyType === 'Node').length !== 1) return
    // Accumulate only to the scan root. A Place transform and its inverse can round a point
    // across a cell boundary, changing assignments between the two downloads.
    let matrix = [...node.getMatrix()]
    for (let parent = node.getParentNode(); parent && parent !== root; parent = parent.getParentNode()) {
      matrix = multiplyMat4(parent.getMatrix(), matrix)
    }
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== Primitive.Mode.POINTS || isSplatPrimitive(prim) || prim.getAttribute('_SCAN_TAG')) continue
      const positions = prim.getAttribute('POSITION')
      if (!positions || positions.getCount() > 2_000_000 || positions.getType() !== 'VEC3') continue
      const values = new Uint16Array(positions.getCount())
      const p = [0, 0, 0]
      for (let i = 0; i < values.length; i++) {
        positions.getElement(i, p)
        const { x, y, z } = transformPoint(matrix, { x: p[0], y: p[1], z: p[2] })
        const key = Math.floor(x/0.05) + ',' + Math.floor(y/0.05) + ',' + Math.floor(z/0.05)
        values[i] = owners.get(key) ?? 0
        if (values[i]) assigned++
      }
      total += values.length
      prim.setAttribute('_SCAN_TAG', doc.createAccessor().setType('SCALAR').setArray(values).setBuffer(positions.getBuffer()))
    }
  })
  if (total) root.setExtras({ ...root.getExtras(), pointTags: {
    attribute: '_SCAN_TAG', objectIds: keys, unassigned: 0, minimumViews: 2, cellSizeM: 0.05, assigned, total,
  } })
}
