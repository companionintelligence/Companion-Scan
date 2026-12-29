import { prepareReconstruction } from './reconstruction-simplify.ts'
import { WebXRScene } from '../../ar/xr-scene.ts'
import { triangulatePolygon } from '../../export/scene-gltf.ts'
import { builder, type Mesh } from './reconstruction-geometry.ts'

/** Read scene geometry only while the XR frame is active. WebXRScene coalesces
 * observations by runtime object, applies measured transforms and updates
 * changed polygons. Access to the session camera is neither requested nor used.
 * The controller is single-use. Never combine data across a reset. */
export function createCapture() {
  void prepareReconstruction()
  let scene: WebXRScene | undefined
  let space: XRReferenceSpace | undefined
  let session: XRSession | undefined
  let closed = false
  let error = ''
  let status = 'Looking for mapped surfaces…'
  let next = 0
  function release() {
    closed = true
    scene?.dispose()
    scene = undefined
    space = undefined
    session = undefined
  }
  function lost() {
    error = 'Tracking changed. Start a fresh room capture.'
    release()
  }
  function frame(frame: XRFrame, floor: XRReferenceSpace): string {
    if (closed) return error || 'Capture ended.'
    if (!floor || !frame.session || (space && space !== floor) || (session && session !== frame.session)) {
      lost()
      return error
    }
    const now = performance.now()
    if (now < next) return status
    next = now + 250
    try {
      if (!scene) {
        space = floor
        session = frame.session
        scene = new WebXRScene(session, { referenceSpace: () => 'local-floor', log: () => {} })
      }
      scene.onFrame(frame, floor, now, 0)
      if (!scene.usable) return (status = 'Room geometry unavailable. Check headset permissions.')
      const counts = scene.counts()
      if (counts.planes > 256 || counts.meshes > 256) throw Error('Too many surfaces.')
      status =
        counts.planes || counts.meshes
          ? counts.planes + ' planes · ' + counts.meshes + ' meshes. Exit to review.'
          : 'No surfaces yet. Check room setup.'
    } catch {
      error = 'Room capture incomplete. Check room setup and try again.'
      release()
      return error
    }
    return status
  }
  function finish(): Mesh {
    try {
      if (!scene?.usable || closed)
        throw Error(error || 'No mapped geometry. Enable room setup and scene access on a supported headset.')
      const snapshot = scene.snapshot()
      const surfaces = builder('headset', snapshot.meshes.length ? 'mesh' : 'planes', 0)
      for (const mesh of snapshot.meshes) {
        const geo = scene.meshGeometry(mesh.id)
        if (!geo || !geo.indices.length) throw Error('Missing or oversized headset mesh. Scan one smaller room.')
        surfaces.add(geo.positions, geo.indices)
      }
      for (const plane of snapshot.planes) {
        if (['door', 'window', 'opening'].includes(plane.semanticLabel ?? '')) continue
        if (plane.semanticLabel === 'floor' && plane.outline.some((p) => Math.abs(p[1]) > 0.08))
          throw Error('The measured floor differs from the headset floor. Check floor setup and recapture.')
        const triangles = triangulatePolygon(plane.polygon)
        if (!triangles) throw Error('Incomplete room outline. Check room setup and recapture.')
        surfaces.add(plane.outline.flat(), triangles.indices)
      }
      return surfaces.finish()
    } finally {
      release()
    }
  }
  return { frame, lost, finish }
}
