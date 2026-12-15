import type { ARProvider, Pose, SceneCapability } from '../ar/provider'
import { exportToGLB, type SimulationTag } from '../export/gltf'
import { sceneVolumeDetection } from '../scene/scene-objects'
import { PointCloud } from '../scene/pointcloud'
import type { StoredDetection } from '../scene/store'
import { isCapacitorShell } from '../shared/api-base'
import { isStableObjectId } from '../shared/object-id'
import { MAX_DEPTH_M } from '../shared/panoptic_lift'
import { resolveDetections } from '../spatial/resolver'
import { castSceneRay } from '../spatial/scene-raycast'
import type { SceneGraphSummary, SceneVolume } from '../world/types'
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
export async function buildScanSimulation({ env, positions, indices, texture }: SimulationContext) {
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
      mask: { id: obj.maskId, sha256: obj.maskSha256, pixel: obj.pixel, iou: obj.maskIoU, rangeM: hit.distance, ray: obj.ray },
    })
    const p = det.worldPos
    objects.push({ ...obj, position: [p.x, p.y, p.z], placement: det.placement, rangeM: hit.distance })
  }

  const result = await exportToGLB({
    store: { sessionId, serverSessionOfThisRun: null, currentRunDetections: () => detections },
    pointCloud, poseHistory, sceneGraph,
    simulation: {
      tags, texture, provenance: env.room ? {
        environment: env.name, source: env.room, sourceSha256: env.sourceSha256,
        cameraOrigin: env.cameraOrigin, origin: env.origin, yaw: env.yaw, depth: 'simulator-geometry',
      } : {
        environment: env.name, source: env.source, origin: env.origin, yaw: env.yaw,
        depth: 'estimated', model: env.model, models: env.models, depthRevision: env.depthRevision,
        exrSha256: env.exrSha256, frameSha256: env.frameSha256, gridSha256: env.gridSha256, textureSha256: env.textureSha256,
      },
    },
  }, { download: false, upload: false, filenamePrefix: 'simulation-' + env.name })
  if (result.upload !== 'skipped' || !result.metadata) throw new Error('Invalid local export')
  return { objects, filename: result.filename, glb: result.glb, metadata: result.metadata }
}

interface ExportPlugins {
  ScanExport?: { prepare(file: { name: string, base64: string }): Promise<{ uri: string }> }
  Share?: { share(options: { files: string[] }): Promise<unknown> }
}

// A WebView cannot hand a blob: link to a different app. The native bridge
// writes only the selected file to private cache. Share grants access to it.
async function shareExport(name: string, blob: Blob, signal: AbortSignal) {
  const plugins = (globalThis as { Capacitor?: { Plugins?: ExportPlugins } }).Capacitor?.Plugins
  if (!plugins?.ScanExport || !plugins.Share) throw new Error('Missing native share support')
  if (blob.size > 32 * 1024 * 1024) throw new RangeError('Export too large')
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  if (signal.aborted) return
  const { uri } = await plugins.ScanExport.prepare({ name, base64 })
  if (signal.aborted) return
  if (!uri?.startsWith('file://')) throw new Error('Invalid file URL')
  await plugins.Share.share({ files: [uri] })
}

export function startScanSimulation() {
  return startSimulation({
    app: 'Scan',
    async mount(context) {
      const { objects, filename, glb, metadata } = await buildScanSimulation(context)
      const native = isCapacitorShell()
      const controller = new AbortController()
      const message = document.createElement('span')
      message.setAttribute('role', 'status')
      const buttons: HTMLButtonElement[] = []
      const download = (id: string, label: string, name: string, blob: Blob) => {
        // Keep browser downloads synchronous with the tap for user activation.
        const url = native ? null : URL.createObjectURL(blob)
        const button = document.createElement('button')
        buttons.push(button)
        button.id = id
        button.type = 'button'
        button.textContent = label
        button.addEventListener('click', async () => {
          if (url !== null) {
            const link = document.createElement('a')
            link.download = name
            link.href = url
            link.click()
            return
          }
          for (const action of buttons) action.disabled = true
          message.textContent = 'Preparing file…'
          try {
            await shareExport(name, blob, controller.signal)
            message.textContent = ''
          } catch (error) {
            const cancelled = error instanceof Error && (error.name === 'AbortError' || /cancel/i.test(error.message))
            message.textContent = cancelled ? '' : error instanceof RangeError
              ? 'This file is too large to share here. Export it in a browser.'
              : 'Could not share the file. Try again or export it in a browser.'
          } finally {
            for (const action of buttons) action.disabled = false
          }
        })
        context.actions.append(button)
        return () => { if (url !== null) URL.revokeObjectURL(url); button.remove() }
      }
      const clearGLB = download('sim-export', 'Export GLB', filename, new Blob([glb], { type: 'model/gltf-binary' }))
      const clearJSON = download('sim-metadata', 'Metadata', filename.replace(/\.glb$/, '.json'), new Blob([metadata], { type: 'application/json' }))
      if (native) context.actions.append(message)
      return { objects, dispose() { controller.abort(); clearGLB(); clearJSON(); message.remove() } }
    },
  })
}
