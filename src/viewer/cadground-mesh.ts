/** Geometry-only CADground handoff. Build a new GLB rather than serialising the editor:
 * even a clone of an apparently bare wall can have a picture, a URL and a location in extras.
 */
import { Document, WebIO } from '@gltf-transform/core'
import { Box3, Matrix4, Mesh, Vector3, type Object3D } from 'three'
import { frameIdOf, isInPlaceFrame } from '../world/frame-generations.ts'
import { scaleKindOfMode, scaleKindOfScan } from '../world/scale-mode.ts'
import { checkPlacementMatrix, PLACEMENT_TOLERANCE } from '../world/scan-placement.ts'
import { sameMatrix } from '../world/scan-hand-placement.ts'
import type { ProjectSpatialFrame, ScanManifest } from '../world/types.ts'

export interface RoomSource {
  scan: ScanManifest
  root: Object3D
  frame: Pick<ProjectSpatialFrame, 'method'> & { frameId?: string } | null | undefined
  moved: boolean
}

/** A two-point calibration alone says nothing about whether the current Place
 * still uses those marks. Only export rigid poses in its known generation. */
export function exclusion({ scan, frame, moved }: RoomSource): string | null {
  if (scan.qualitySummary?.mixedEpochs || scan.qualitySummary?.frameShifts)
    return 'Tracking changed during this scan'
  if (scan.source === 'person-capture') return 'Person scan'
  if (scaleKindOfScan(scan) !== 'metric' || (scan.scaleMode !== undefined && scaleKindOfMode(scan.scaleMode) !== 'metric'))
    return 'Needs measured units'
  if (!isInPlaceFrame(scan) || frame?.method !== 'two-point-ground' || !frameIdOf(frame) ||
    (scan.calibrationStatus !== 'verified' && scan.calibrationStatus !== 'provisional') ||
    scan.calibrationFrameId !== frameIdOf(frame) || scan.placementStale || scan.projectTransformRejected ||
    (scan.placementSource && !['georeference', 'place-frame'].includes(scan.placementSource)) || moved ||
    (scan.placementSource !== 'georeference' && scan.calibratedLocalToWorld && !sameMatrix(scan.localToWorld, scan.calibratedLocalToWorld)))
    return 'Needs current sync marks'
  // The georeferenced scene matrix includes an Earth-based offset. Use the original Place pose only.
  const pose = checkPlacementMatrix(placePose(scan))
  if (!pose.ok || Math.abs(pose.scale - 1) > PLACEMENT_TOLERANCE) return 'Needs original scale and alignment'
  return null
}

export function placePose(scan: ScanManifest) {
  return scan.placementSource === 'georeference' ? scan.calibratedLocalToWorld : scan.localToWorld
}

export function canCombine(scan: ScanManifest) {
  return scan.calibrationStatus === 'verified' && scan.calibrationCheckedBy === 'constellation' &&
    Number.isInteger(scan.calibrationFitPointsUsed) && (scan.calibrationFitPointsUsed ?? 0) >= 3 &&
    Number.isFinite(scan.calibrationFitRmsM) && (scan.calibrationFitRmsM ?? -1) >= 0
}

type FaceSource = { mesh: Mesh, matrix: Matrix4, kind: 'mesh' | 'plane' }
export interface RoomGeometry {
  frameId: string
  standalone: boolean
  surfaces: FaceSource[]
  triangles: number
  bounds: Box3
}

const invalid = 'Invalid surface geometry. Check the scan and try again.'
const tooLarge = 'Too many triangles. Choose fewer scans.'
const MAX_TRIANGLES = 750_000 // At most 27 MB of packed positions in the shared file.

/** Include only measured, static room structure. A mesh can be hoisted into
 * a child by the optimiser. Never descend into a detection or camera. */
export function roomGeometry(source: RoomSource): RoomGeometry {
  const problem = exclusion(source)
  if (problem) throw Error(problem)
  const { root, scan } = source
  if (root.userData.frameEpochs?.mixedEpochs) throw Error('Tracking changed during this scan')
  const surfaces: FaceSource[] = []
  const bounds = new Box3()
  let triangles = 0
  const epochs = new Set<number>()
  function visit(node: Object3D, parent: Matrix4, kind?: FaceSource['kind']) {
    const data = node.userData
    if (data.label != null || data.type === 'camera_trajectory' || data.role === 'tag-overlay' ||
      /^(person|people|hand|human|body|face)$/i.test(String(data.semanticLabel))) return
    const globalMesh = data.source === 'XR_META_spatial_entity_mesh' && data.stageTransformApplied === true &&
      data.coordinateSystem === 'STAGE +Y up -Z forward metres'
    if (data.type === 'xr_mesh' || globalMesh) kind = 'mesh'
    else if (data.type === 'xr_plane') kind = 'plane'
    else if (data.type !== undefined) kind = undefined
    if (kind && data.epoch != null) epochs.add(data.epoch)
    if (epochs.size > 1) throw Error('Surfaces span a tracking reset. Select one aligned walk.')
    const local = node.matrixAutoUpdate ? new Matrix4().compose(node.position, node.quaternion, node.scale) : node.matrix
    const matrix = new Matrix4().multiplyMatrices(parent, local)
    if (kind && node instanceof Mesh) {
      const geometry = node.geometry
      const position = geometry.getAttribute('position')
      const count = geometry.index?.count ?? position?.count ?? 0
      if ('isInstancedMesh' in node || 'isSkinnedMesh' in node || node.morphTargetInfluences?.length ||
        !position || position.itemSize !== 3 || !count || count % 3 || !(matrix.determinant() > 0)) throw Error(invalid)
      triangles += count / 3
      if (triangles > MAX_TRIANGLES) throw Error(tooLarge)
      const surface = { mesh: node, matrix, kind }
      eachVertex(surface, p => bounds.expandByPoint(p))
      surfaces.push(surface)
    }
    for (const child of node.children) visit(child, matrix, kind)
  }
  // The outer scene can be rotated or staged for display. Start at the stored Place pose instead.
  const pose = new Matrix4().fromArray(placePose(scan)!)
  for (const child of root.children) visit(child, pose)
  if (!triangles) throw Error('No room mesh or measured planes')
  return { surfaces, triangles, bounds, frameId: scan.calibrationFrameId!, standalone: !canCombine(scan) }
}

/** Ignore unreferenced vertices (including any hidden data in an oversized source buffer). */
export function eachVertex({ mesh, matrix }: FaceSource, emit: (point: Vector3, index: number) => void) {
  const position = mesh.geometry.getAttribute('position')
  const index = mesh.geometry.index
  const count = index?.count ?? position.count
  const p = new Vector3()
  for (let i = 0; i < count; i++) {
    const id = index ? index.getX(i) : i
    if (!Number.isSafeInteger(id) || id < 0 || id >= position.count) throw Error(invalid)
    p.fromBufferAttribute(position, id).applyMatrix4(matrix)
    if (!Number.isFinite(p.lengthSq()) || p.lengthSq() > 10000 ** 2) throw Error(invalid)
    emit(p, i)
  }
}

export function checkSelection(rooms: RoomGeometry[]) {
  if (rooms.length > 1 && rooms.some(r => r.standalone || r.frameId !== rooms[0].frameId))
    throw Error('Choose this scan alone. Combining scans needs at least three verified marks in the same Place.')

  const triangles = rooms.reduce((n, room) => n + room.triangles, 0)
  if (!triangles) throw Error('Select a room surface.')
  if (triangles > MAX_TRIANGLES) throw Error(tooLarge)
  return triangles
}

export async function cadgroundGlb(rooms: RoomGeometry[]) {
  const positions = new Float32Array(9 * checkSelection(rooms))
  let offset = 0
  for (const room of rooms) for (const surface of room.surfaces) eachVertex(surface, p => {
    p.toArray(positions, offset)
    offset += 3
  })
  if (offset !== positions.length) throw Error(invalid)
  const doc = new Document()
  const xyz = doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(doc.createBuffer())
  const material = doc.createMaterial().setDoubleSided(true).setMetallicFactor(0)
  const mesh = doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', xyz).setMaterial(material))
  doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('Room surfaces').setMesh(mesh)))
  return new WebIO().writeBinary(doc)
}

/** Separate design starting point. OBJ uses metre coordinates and Y up in CADground.
 * One object per recorded planar patch. Never infer a back face, thickness or openings. */
export function planeDraft(rooms: RoomGeometry[]): string {
  checkSelection(rooms)
  const lines = ['# Companion Scan - draft planes - metres, Y up, no thickness']
  let object = 0, vertex = 0, faces = 0
  for (const room of rooms) for (const surface of room.surfaces) {
    if (surface.kind !== 'plane') continue
    lines.push('o Plane_' + (++object))
    const refs = new Map<number, number>()
    const corners: number[] = []
    eachVertex(surface, (p, i) => {
      const key = surface.mesh.geometry.index?.getX(i) ?? i
      if (!refs.has(key)) {
        refs.set(key, ++vertex)
        lines.push('v ' + p.x + ' ' + p.y + ' ' + p.z)
      }
      corners.push(refs.get(key)!)
      if (corners.length === 3) {
        if (++faces > 50000) throw Error('Too many planes for one draft. Choose fewer scans.')
        lines.push('f ' + corners.join(' '))
        corners.length = 0
      }
    })
  }
  if (!object) throw Error('The selection has no measured planes.')
  return lines.join('\n') + '\n'
}
