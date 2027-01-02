import { Matrix4, Triangle, Vector3 } from 'three'
import type { FitPoint, FitSurface } from '../shared/surface-fit.ts'

export const DESIGN_BYTE_LIMIT = 2 * 1024 * 1024

/** A small, triangulated OBJ in metres. Never fetch materials, scripts or linked files.
 * Keep only numeric geometry. Names/comments supplied by the file are never displayed. */
export function designSurfaces(text: string, intoScan: Matrix4): FitSurface[] {
  const vertices: FitPoint[] = []
  const surfaces: FitSurface[] = []
  let group: FitSurface | undefined
  const vertex = (arg: string) => {
    const ref = arg.split('/')[0]!
    if (!/^-?[0-9]+$/.test(ref)) throw Error('Invalid OBJ index.')
    const id = Number(ref)
    const p = vertices[id < 0 ? vertices.length + id : id - 1]
    if (!p) throw Error('OBJ faces must refer to existing vertices.')
    return p
  }
  const tri = new Triangle()
  let count = 0
  if (text.length > DESIGN_BYTE_LIMIT) throw Error('Choose a design under 2 MB.')
  for (const line of text.split(/\r?\n/)) {
    const [command,...args] = line.split('#',1)[0]!.trim().split(/\s+/)
    if (!command || ['vn','vt','s','usemtl','mtllib'].includes(command)) continue
    if (command === 'v') {
      if (args.length !== 3 || vertices.length >= 12288) throw Error('Use up to 12,288 XYZ vertices.')
      const v = new Vector3().fromArray(args.map(Number)).applyMatrix4(intoScan)
      if (!(v.length() <= 10000)) throw Error('Check the OBJ coordinates and units.')
      vertices.push(v.toArray())
    } else if (command === 'o' || command === 'g') group = undefined
    else if (command === 'f') {
      if (args.length !== 3 || ++count > 4096) throw Error('Use a triangulated OBJ with at most 4,096 faces.')
      const corners: [FitPoint,FitPoint,FitPoint] = [vertex(args[0]!), vertex(args[1]!), vertex(args[2]!)]
      tri.a.fromArray(corners[0]); tri.b.fromArray(corners[1]); tri.c.fromArray(corners[2])
      if (!(tri.getArea() > 1e-9)) throw Error('The design contains a collapsed triangle.')
      if (!group) {
        group = { id: 'design-' + surfaces.length, label: 'design surface', triangles: [] }
        surfaces.push(group)
      }
      group.triangles.push(corners)
    } else throw Error('Use a triangulated OBJ with geometry only.')
  }
  if (!count) throw Error('No design faces found.')
  return surfaces
}

/** An OBJ group is not necessarily a plane. Require consistent winding as well
 * as coplanarity so that "positive" has one meaning across the entire group. */
export function designNormal(surface: FitSurface): Vector3 | null {
  const anchor = surface.triangles[0]?.[0]
  if (!anchor) return null
  const origin = new Vector3(...anchor)
  const axis = new Vector3()
  const tri = new Triangle()
  const v = new Vector3()
  for (const [i, [a, b, c]] of surface.triangles.entries()) {
    tri.a.fromArray(a)
    tri.b.fromArray(b)
    tri.c.fromArray(c)
    if (!(tri.getArea() > 1e-9)) return null
    tri.getNormal(v)
    if (!i) axis.copy(v)
    if (!(axis.dot(v) >= 1 - 1e-8)) return null
    for (const point of [a, b, c])
      if (!(Math.abs(v.fromArray(point).sub(origin).dot(axis)) <= 1e-6)) return null
  }
  return axis
}

/** Always offset a single group from the unmodified import. Shared vertices
 * on adjacent groups stay put. No inferred joints or repair of seams. */
export function offsetDesign(original: FitSurface[], index: number, mm: number): FitSurface[] {
  const surface = original[index]
  const normal = surface && designNormal(surface)
  if (!surface || !normal) throw Error('Choose a flat group with consistent face directions.')
  if (!Number.isInteger(mm) || Math.abs(mm) > 1000) throw Error('Enter whole millimetres from −1000 to 1000.')
  const step = normal.multiplyScalar(mm / 1000)
  const shift = (p: FitPoint): FitPoint => {
    const moved = new Vector3(...p).add(step)
    if (!(moved.length() <= 10000)) throw Error('Offset puts the group outside the design range.')
    return moved.toArray()
  }
  const next = original.slice()
  next[index] = { ...surface, triangles: surface.triangles.map(([a, b, c]) => [shift(a), shift(b), shift(c)]) }
  return next
}

/** Export back into the source coordinate frame. Do not copy file metadata,
 * names, material references or user-entered text into the local draft. */
export function draftObj(surfaces: FitSurface[], fromScan: Matrix4): string {
  const lines: string[] = []
  // Reuse actual shared corners on the generated room. Never weld distinct
  // vertices of an imported CAD model merely because their positions match.
  const indices = new Map<FitPoint, number>()
  for (const [i, surface] of surfaces.entries()) {
    lines.push('g group_' + (i + 1))
    for (const triangle of surface.triangles) {
      const face = triangle.map(vertex => {
        const existing = indices.get(vertex)
        if (existing) return existing
        const v = new Vector3(...vertex).applyMatrix4(fromScan)
        if (!Number.isFinite(v.lengthSq())) throw Error('Check the design frame before saving.')
        lines.push('v ' + v.toArray().join(' '))
        const index = indices.size + 1
        indices.set(vertex, index)
        return index
      })
      lines.push('f ' + face.join(' '))
    }
  }
  return lines.join('\n') + '\n'
}
