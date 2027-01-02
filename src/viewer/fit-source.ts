/** Read only the recorded room layers, in the scan's own frame. The camera,
 * its LOD, splats, pseudo-geometry for tags and other visits have no vote. */
import { Matrix4, Mesh, Points, Triangle, Vector3, type Object3D } from 'three'
import type { FitPoint, FitSurface } from '../shared/surface-fit.ts'
import { LIDAR_NODE_TYPE } from '../shared/lidar-glb.ts'
import { scaleKindOfMode } from '../world/scale-mode.ts'
import type { ScanManifest } from '../world/types.ts'
import { classifyPointScale } from './measure-area.ts'
import { sceneNodeOf, sceneNodeTag } from './scene-nodes.ts'

export interface FitScan {
  manifest: Pick<ScanManifest, 'scaleKind' | 'scaleMode' | 'qualitySummary' | 'source'>
  root: Object3D
  layerNodes: Map<string, Set<Object3D>>
  points: Points[]
}
export type FitRole = 'both' | 'reference' | 'observations'
type Source = { surfaces: FitSurface[], points: FitPoint[], source: string } | { reason: string }

// Quest Space Setup often extends rectangular wall bounds above the recorded
// ceiling. Never guide a rescan to those extensions. A stepped or sloped room
// has no unique vertical interval, so retain its source polygons as reported.
function boundWalls(surfaces: FitSurface[]): FitSurface[] {
  function level(label: string) {
    const ys = surfaces.filter(s => s.label === label).flatMap(s => s.triangles.flat().map(p => p[1]))
    if (!ys.length || Math.max(...ys) - Math.min(...ys) > .001) return null
    return label === 'floor' ? Math.min(...ys) : Math.max(...ys)
  }
  const floor = level('floor'), ceiling = level('ceiling')
  if (floor === null || ceiling === null || ceiling <= floor) return surfaces
  if (!surfaces.some(s => s.label === 'wall' &&
    s.triangles.some(tri => tri.some(p => p[1] < floor || p[1] > ceiling)))) return surfaces
  const cut = (vertices: FitPoint[], y: number, keep: (h: number) => boolean): FitPoint[] => {
    const polygon: FitPoint[] = []
    vertices.forEach((p, i) => {
      const prev = vertices[(i + vertices.length - 1) % vertices.length]
      if (keep(p[1]) !== keep(prev[1])) {
        const t = (y - prev[1]) / (p[1] - prev[1])
        polygon.push([prev[0] + t * (p[0] - prev[0]), y, prev[2] + t * (p[2] - prev[2])])
      }
      if (keep(p[1])) polygon.push(p)
    })
    return polygon
  }
  const area = new Triangle()
  return surfaces.flatMap(surface => {
    if (surface.label !== 'wall') return [surface]
    const triangles: FitSurface['triangles'] = []
    for (const tri of surface.triangles) {
      const poly = cut(cut(tri, floor, y => y >= floor), ceiling, y => y <= ceiling)
      for (let i = 2; i < poly.length; ++i) {
        const a = poly[0], b = poly[i - 1], c = poly[i]
        area.a.fromArray(a)
        area.b.fromArray(b)
        area.c.fromArray(c)
        if (area.getArea() > 1e-10) triangles.push([a, b, c])
      }
    }
    return triangles.length ? [{ ...surface, triangles }] : []
  })
}

// A single-walk check needs both layers. A return visit can measure the
// earlier planes even when it has no room layout of its own.
export function fitSource({ root, manifest, layerNodes, points }: FitScan, role: FitRole = 'both'): Source {
  if (manifest.source === 'person-capture') return { reason: 'Surface check is for room scans only.' }
  const rootScale = root.getWorldScale(new Vector3())
  if ((manifest.scaleMode !== undefined && scaleKindOfMode(manifest.scaleMode) !== 'metric') ||
      !Number.isFinite(rootScale.length()) || classifyPointScale({ scan: manifest, reconstruction: false, rootScale }) !== 'metric')
    return { reason: 'Choose a scan in metres at its original size.' }
  const shifted = 'Use a scan recorded without a tracking reset.'
  if (manifest.qualitySummary?.mixedEpochs || manifest.qualitySummary?.frameShifts || root.userData.frameEpochs?.mixedEpochs)
    return { reason: shifted }

  const inverse = root.matrixWorld.clone().invert()
  const inScan = (node: Object3D) => new Matrix4().multiplyMatrices(inverse, node.matrixWorld)
  const surfaces: FitSurface[] = []
  let triangleCount = 0
  const v = new Vector3()
  const area = new Triangle()
  const epochs = new Set<number>()
  function oneEpoch(node: Mesh | Points, parent?: Record<string,unknown>) {
    for (const epoch of [node.userData.epoch, node.userData.frameEpoch, parent?.epoch, parent?.frameEpoch]) {
      if (epoch === undefined) continue
      if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 0) return false
      epochs.add(epoch)
    }
    return epochs.size <= 1 && !node.geometry.getAttribute('_frame_epoch') && !node.geometry.getAttribute('_FRAME_EPOCH')
  }
  for (const mesh of layerNodes.get('floor') ?? []) {
    const plane = sceneNodeOf(mesh, root)
    const label = sceneNodeTag(plane)
    if (!(mesh instanceof Mesh) || plane?.type !== 'xr_plane' || !label || !['floor', 'wall', 'ceiling'].includes(label)) continue
    if (!oneEpoch(mesh, plane.data)) return { reason: shifted }
    if (role === 'observations') continue
    const position = mesh.geometry.getAttribute('position')
    const index = mesh.geometry.index
    if (!position) continue
    const length = index?.count ?? position.count
    triangleCount += length / 3
    if (triangleCount > 4096 || length % 3) return { reason: 'Choose a simpler room layout to compare its surfaces.' }
    mesh.updateWorldMatrix(true, false)
    const transform = inScan(mesh)
    const vertex = (i: number) => v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform)
    const triangles: FitSurface['triangles'] = []
    for (let i = 0; i < length; i += 3) {
      area.a.copy(vertex(i))
      area.b.copy(vertex(i + 1))
      area.c.copy(vertex(i + 2))
      if (area.getArea() > 1e-10) triangles.push([area.a.toArray(), area.b.toArray(), area.c.toArray()])
    }
    if (triangles.length) surfaces.push({ id: 'surface-' + surfaces.length, label, triangles })
  }
  if (role !== 'observations' && !surfaces.length) return { reason: 'This scan has no recorded floor, wall or ceiling planes.' }

  const depth = [...(layerNodes.get('depth') ?? [])].filter((o): o is Points => o instanceof Points && o.userData.type === LIDAR_NODE_TYPE)
  const registered = points.filter(o => o.userData.source === 'registered depth' && !o.userData.type)
  const features = points.filter(o => o.userData.type === 'slam_feature_points')
  const meshes = [...(layerNodes.get('mesh') ?? [])].filter((o): o is Mesh => o instanceof Mesh && sceneNodeOf(o, root)?.type === 'xr_mesh')
  const nodes = depth.length ? depth : registered.length ? registered : meshes.length ? meshes : features
  const source = role === 'reference' ? 'Room planes' : depth.length ? 'LiDAR' : registered.length ? 'Registered depth' : meshes.length ? 'Room mesh vertices' : 'Feature points'
  const total = nodes.reduce((n, o) => n + (o.geometry.getAttribute('position')?.count ?? 0), 0)
  const stride = Math.max(1, Math.ceil(total / 100000))
  const observed: FitPoint[] = []
  let start = 0
  for (const node of nodes) {
    if (!oneEpoch(node, sceneNodeOf(node, root)?.data)) return { reason: shifted }
    if (role === 'reference') continue
    const geometry = node.geometry
    const position = geometry.getAttribute('position')
    if (!position) continue
    const confidence = geometry.getAttribute('_confidence') ?? geometry.getAttribute('_CONFIDENCE')
    node.updateWorldMatrix(true, false)
    const transform = inScan(node)
    // A GLB primitive can address only part of a shared position buffer.
    // Sample each referenced position once, independent of the current LOD.
    const index = geometry.index
    const used = index ? new Uint8Array(position.count) : null
    if (index && used) for (let j = 0; j < index.count; j++) {
      const i = index.getX(j)
      if (!Number.isInteger(i) || i < 0 || i >= position.count) return { reason: 'The scan has invalid geometry.' }
      used[i] = 1
    }
    let i = start
    for (; i < position.count; i += stride) {
      if (used && !used[i]) continue
      if (confidence && !(confidence.getX(i) >= .5)) continue
      v.fromBufferAttribute(position, i).applyMatrix4(transform)
      if (Number.isFinite(v.lengthSq())) observed.push(v.toArray())
    }
    start = i - position.count
  }
  if (role !== 'reference' && !observed.length) return { reason: 'This scan needs depth, feature points or a room mesh to compare with its planes.' }
  const bounded = boundWalls(surfaces)
  return {
    surfaces: bounded,
    points: observed,
    source: bounded === surfaces ? source : source + ' · walls limited to room height',
  }
}
