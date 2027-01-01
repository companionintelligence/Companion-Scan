import { readTracking, type Tracking } from '../shared/object-tracks.ts'
import { asScaleKind, type ScaleKind } from '../world/scale-mode.ts'
import { embeddedField } from './embedded.ts'
import type { Anchor, Plan } from './model.ts'

export const roomByteLimit = 96 * 1024 * 1024
type Layer = 'fusion' | 'room' | 'points' | 'bounds'
export interface RoomModel {
  tracking?: Tracking
  scenes: Partial<Record<Layer, number>>
  anchors: Anchor[]
  plan?: Plan
  pointCount: number
  hasField: boolean
  fieldDamaged: boolean
  texture?: number
  depthPhotos?: { scene: number; fraction: number }
  estimated?: number
  missing?: number
  surfacePhotos?: Map<string, number>
  returnView?: { id:string; aim:number[]; from:number[]; trail:number[][] }
  scale?: ScaleKind | 'relative' | 'unspecified'
  fieldNote?: string
  pointSource?: string
  measuredOnly?: boolean
  reconstructed?: 'planes' | 'mesh'
}
type Item = Record<string, unknown>
function record(obj: unknown): obj is Item {
  return typeof obj === 'object' && obj !== null && !Array.isArray(obj)
}
function vec(v: unknown, size: number): v is number[] {
  return Array.isArray(v) && v.length === size && v.every((n) => Number.isFinite(n) && Math.abs(n) < 1e6)
}
function rows(list: unknown, max: number) {
  if (!Array.isArray(list) || list.length > max || !list.every(record))
    throw Error('Unexpected room structure')
  return list as Item[]
}
function index(items: Item[], i: unknown) {
  if (typeof i !== 'number' || !Number.isInteger(i) || !items[i]) throw Error('Invalid room reference')
  return items[i]
}
function string(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 512
}
function anchor(a: unknown): a is Anchor {
  return (
    record(a) &&
    string(a.id) &&
    string(a.tag) &&
    string(a.nodeName) &&
    (a.boundary === undefined || string(a.boundary)) &&
    (a.role === 'object' || a.role === 'surface') &&
    vec(a.center, 3) &&
    vec(a.rotation, 4) &&
    vec(a.size, 3) &&
    (a.corners === undefined ||
      (Array.isArray(a.corners) && a.corners.length <= 512 && a.corners.every((v) => vec(v, 3))))
  )
}
function measuredPlan(anchors: Anchor[]): Plan | undefined {
  const floor = anchors.find((a) => a.tag === 'FLOOR')
  const ceiling = anchors.find((a) => a.tag === 'CEILING')
  if (!floor?.corners || floor.corners.length < 3) return
  const polygon = floor.corners.map(([x, , z]) => [x, -z])
  const areaM2 =
    Math.abs(
      polygon.reduce((s, [x, y], i) => {
        const [u, v] = polygon[(i + 1) % polygon.length]
        return s + x * v - u * y
      }, 0),
    ) / 2
  if (!areaM2) return
  const floorZ = floor.center[1]
  return {
    floorZ,
    rooms: [{ polygon }],
    walls: [],
    areaM2,
    ceilingZ: ceiling?.center[1],
    ceilingHeightM: ceiling && ceiling.center[1] > floorZ ? ceiling.center[1] - floorZ : undefined,
  }
}
const fraction = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined)

/** A companion room is self-contained. Discover scenes by primitive and anchor data,
 * never by scene order or by constructing auxiliary URLs from imported metadata. */
export function inspectRoom(file: ArrayBuffer): RoomModel {
  if (file.byteLength < 40 || file.byteLength > roomByteLimit) throw Error('Choose a GLB up to 96 MB.')
  const view = new DataView(file)
  const word = (n: number) => view.getUint32(n, true)
  const n = word(12),
    bin = 20 + n
  if (
    word(0) !== 0x46546c67 ||
    word(4) !== 2 ||
    word(8) !== file.byteLength ||
    word(16) !== 0x4e4f534a ||
    n > 8 * 1024 * 1024 ||
    n % 4 ||
    bin + 8 > file.byteLength ||
    word(bin + 4) !== 0x004e4942 ||
    bin + 8 + word(bin) !== file.byteLength
  )
    throw Error('Expected a GLB 2.0 file')
  const doc: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(file, 20, n)),
  )
  if (!record(doc)) throw Error('Expected a room')
  const buffers = rows(doc.buffers, 1)
  if (
    !buffers.length ||
    'uri' in buffers[0] ||
    rows(doc.images ?? [], 32).some(
      (i) =>
        'uri' in i ||
        !Number.isInteger(i.bufferView) ||
        !['image/jpeg', 'image/png'].includes(String(i.mimeType)),
    )
  )
    throw Error('Use embedded buffers and images')
  const views = rows(doc.bufferViews, 16000)
  for (const v of views) {
    const offset = Number(v.byteOffset ?? 0),
      size = Number(v.byteLength)
    if (
      v.buffer !== 0 ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(size) ||
      offset < 0 ||
      size <= 0 ||
      offset + size > word(bin)
    )
      throw Error('Invalid buffer bounds')
  }
  const accessors = rows(doc.accessors, 16000)
  for (const a of accessors) {
    if (!Number.isSafeInteger(a.count) || Number(a.count) <= 0 || Number(a.count) > 4000000 || 'sparse' in a)
      throw Error('Unsupported accessor')
    index(views, a.bufferView)
  }
  const nodes = rows(doc.nodes, 4096),
    scenes = rows(doc.scenes, 16),
    meshes = rows(doc.meshes, 4096)
  const result: RoomModel = { scenes: {}, anchors: [], pointCount: 0, hasField: false, fieldDamaged: false }
  const defaults = doc.scene ?? 0
  index(scenes, defaults)
  for (const [i, scene] of scenes.entries()) {
    let points = 0,
      triangles = false
    const seen = new Set<number>(),
      anchors: Anchor[] = []
    let texture: Item | undefined
    function visit(list: unknown, depth = 0) {
      if (!Array.isArray(list) || depth > 64) throw Error('Invalid room hierarchy')
      for (const j of list) {
        const node = index(nodes, j)
        if (seen.has(j)) throw Error('Repeated room node')
        seen.add(j)
        const extras = node.extras
        if (anchor(extras)) anchors.push({ ...extras, boundary: extras.boundary ?? 'extent' })
        if (node.mesh !== undefined) {
          for (const p of rows(index(meshes, node.mesh).primitives, 128)) {
            if (!record(p.attributes)) throw Error('Missing positions')
            const attr = index(accessors, p.attributes.POSITION)
            if (attr.type !== 'VEC3') throw Error('Unexpected position data')
            if (p.mode === 0) points += Number(attr.count)
            if ((p.mode ?? 4) === 4) {
              triangles = true
              if (record(extras) && extras.projectedAreaFraction != null) texture = extras
            }
          }
        }
        if (node.children) visit(node.children, depth + 1)
      }
    }
    visit(scene.nodes ?? [])
    if (anchors.length > result.anchors.length) {
      result.anchors = anchors
      result.scenes.bounds = i
      result.measuredOnly = !triangles
    }
    if (points > result.pointCount) {
      result.scenes.points = i
      result.pointCount = points
    }
    if (triangles && i !== defaults && record(scene.extras) && scene.extras.derived === 'phone-projected-v1') {
      const { paired, texels, views } = scene.extras
      if (typeof paired === 'number' && Number.isSafeInteger(paired) && paired > 0 &&
          typeof texels === 'number' && Number.isSafeInteger(texels) && texels >= paired && texels <= 3072 ** 2 &&
          typeof views === 'number' && Number.isSafeInteger(views) && views >= 2 && views <= 24)
        result.depthPhotos = { scene: i, fraction: paired / texels }
      continue
    }
    if (triangles && i !== defaults && record(scene.extras) && scene.extras.derived === 'open3d-tsdf-v1') {
      result.scenes.fusion = i
      continue
    }
    if (triangles && (i === defaults || (!anchors.length && result.scenes.room === undefined))) {
      result.scenes.room = i
      result.texture = fraction(texture?.projectedAreaFraction)
      result.estimated = fraction(texture?.estimatedAreaFraction)
    }
  }
  if (result.scenes.room === undefined && !result.pointCount) {
    if (result.scenes.bounds === undefined || result.measuredOnly) throw Error('No renderable room data')
    result.scenes.room = result.scenes.bounds
  }
  if (result.scenes.bounds === result.scenes.room) delete result.scenes.bounds
  result.plan = measuredPlan(result.anchors)
  if (record(doc.extras) && record(doc.extras.roomReconstruction)) {
    const metadata = doc.extras.roomReconstruction
    if (metadata.version === 1) {
      result.scale =
        metadata.scale === 'relative' || metadata.scale === 'unspecified'
          ? metadata.scale
          : asScaleKind(metadata.scale)
      result.tracking = readTracking(metadata.tracking, metadata.epoch)
      result.texture = fraction(metadata.photo)
      result.estimated = fraction(metadata.estimated)
      result.missing = fraction(metadata.missing)
      const gaps = metadata.photoGaps
      if (record(gaps) && Array.isArray(gaps.surfaces) && gaps.surfaces.length <= 128) {
        const ids = new Set(result.anchors.filter(a => a.role === 'surface').map(a => a.id))
        result.surfacePhotos = new Map()
        for (const item of gaps.surfaces) {
          if (record(item) && string(item.id) && ids.has(item.id) &&
            typeof item.fraction === 'number' && item.fraction >= 0 && item.fraction <= 1)
            result.surfacePhotos.set(item.id, item.fraction)
        }
        const v = gaps.next
        if (record(v) && string(v.id) && result.surfacePhotos.has(v.id) && vec(v.from,3) && vec(v.aim,3) &&
          Array.isArray(v.trail) && v.trail.length <= 192 && v.trail.every(t => vec(t,3))) {
          result.returnView = { id:v.id, aim:v.aim, from:v.from, trail:v.trail }
        }
      }
      if (metadata.source === 'mesh' || metadata.source === 'planes') result.reconstructed = metadata.source
      if (string(metadata.pointSource)) result.pointSource = metadata.pointSource
      if (string(metadata.fieldNote)) result.fieldNote = metadata.fieldNote
    }
  }
  if (record(doc.extras) && doc.extras.companionField !== undefined) {
    try {
      embeddedField(file)
      result.hasField = true
    } catch {
      result.fieldDamaged = true
    }
  }
  return result
}

export async function readRoomResponse(r: Response) {
  if (!r.ok || !r.body || Number(r.headers.get('content-length')) > roomByteLimit) {
    await r.body?.cancel()
    throw Error('Room file unavailable or too large')
  }
  const reader = r.body.getReader(),
    parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > roomByteLimit) {
      await reader.cancel()
      throw Error('Room file too large')
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes.buffer
}
