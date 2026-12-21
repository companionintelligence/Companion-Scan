/** Offline inspection of one explicitly selected, uncompressed 3DGS PLY.
 * The returned closure retains coordinates only. It cannot open another file. */
import { constants, promises as fs } from 'node:fs'
import { parsePlyHeader, plyShDegree, readPlyCentres, SPLAT_PLY_PROPERTIES, type PlyHeader } from './splat_ply_stats.ts'

const maxBytes = 128 * 1024 * 1024
const maxCount = 1_500_000
export const coordinateLimit = 1e9
export const resultLimit = 16
export const limitation = 'Gaussian centres in file coordinates only. Scale, surface visibility, occupancy and object identity are unknown.'
export type Vec3 = [number, number, number]
type Box = { min: number[]; max: number[] }
type Ray = { origin: number[]; direction: number[]; radius: number; maxDistance: number; limit?: number }
type Match = { index: number; centre: Vec3; distanceAlongRay: number; distanceToRay: number }

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid or unsupported Gaussian PLY.')
}

async function snapshot(path: string) {
  const drive = process.platform === 'win32' && /^[a-z]:[/\\]/i.test(path)
  requireValid(/\.ply$/i.test(path) && (drive || !/^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(path)))
  const checked = await fs.lstat(path)
  requireValid(checked.isFile() && checked.size > 0 && checked.size <= maxBytes)
  const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const before = await file.stat()
    requireValid(before.isFile() && before.ino === checked.ino && before.dev === checked.dev && before.size === checked.size)
    // Reading a fixed byte budget also bounds a file growing after stat().
    const bytes = Buffer.alloc(before.size)
    for (let offset = 0; offset < bytes.length;) {
      const n = (await file.read(bytes, offset, bytes.length - offset, offset)).bytesRead
      requireValid(n > 0)
      offset += n
    }
    const after = await file.stat()
    requireValid(before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs)
    return bytes
  } finally {
    await file.close()
  }
}

function checkedHeader(bytes: Buffer) {
  // The shared reader intentionally tolerates unusual or incomplete PLYs for
  // quality diagnostics. Inspection must reject ambiguous offsets or counts.
  const header = parsePlyHeader(bytes)
  requireValid(header && header.vertexCount > 0 && header.vertexCount <= maxCount)
  const prefix = bytes.toString('latin1', 0, header.dataOffset)
  requireValid(!/[^\x20-\x7e\n\r\t]/.test(prefix) && !/\r(?!\n)/.test(prefix))
  const lines = prefix.trimEnd().split(/\r?\n/).filter(l => !/^comment(?:\s|$)/.test(l))
  requireValid(lines[0] === 'ply' && lines[1] === 'format ' + header.format + ' 1.0' &&
    lines[2] === 'element vertex ' + header.vertexCount && lines.at(-1) === 'end_header')
  const names = new Set(header.propertyNames)
  requireValid(names.size === header.propertyNames.length && names.size <= 62 && names.size === lines.length - 4)
  requireValid(lines.slice(3,-1).every(l => /^property\s+(?:float|float32)\s+\w{1,32}$/.test(l)))
  requireValid(SPLAT_PLY_PROPERTIES.every(k => names.has(k)))
  const degree = plyShDegree(header)
  requireValid(degree !== null)
  const rest = 3 * ((degree + 1) ** 2 - 1)
  for (let i = 0; i < rest; i++) requireValid(names.has('f_rest_' + i))
  const normals = ['nx','ny','nz'].filter(k => names.has(k)).length
  requireValid((normals === 0 || normals === 3) && names.size === SPLAT_PLY_PROPERTIES.length + rest + normals)
  return { header, degree }
}

function binaryCentres(bytes: Buffer, h: PlyHeader) {
  requireValid(bytes.length === h.dataOffset + h.vertexCount * h.stride)
  const data = new DataView(bytes.buffer, bytes.byteOffset + h.dataOffset, bytes.length - h.dataOffset)
  for (let i = 0; i < data.byteLength; i += 4) requireValid(Number.isFinite(data.getFloat32(i,true)))
  const points = readPlyCentres(bytes)
  requireValid(points && points.xyz.length === 3 * h.vertexCount)
  return points.xyz
}

// Decode bounded rows rather than materializing the entire text and token list.
function asciiCentres(bytes: Buffer, h: PlyHeader) {
  requireValid(bytes.length - h.dataOffset >= h.vertexCount * h.propertyNames.length * 2 - 1)
  const xyz = new Float64Array(3 * h.vertexCount)
  const indexes = ['x','y','z'].map(k => h.propertyNames.indexOf(k))
  let start = h.dataOffset
  for (let i = 0; i < h.vertexCount; i++) {
    const end = bytes.indexOf(10,start)
    const stop = end < 0 ? bytes.length : end
    requireValid(stop > start && stop - start <= 4096)
    const row = bytes.toString('latin1',start,stop)
    requireValid(/^[\t +.0-9eE-]+\r?$/.test(row))
    const cols = row.trim().split(/[\t ]+/)
    requireValid(cols.length === h.propertyNames.length && cols.every(c => Number.isFinite(Math.fround(Number(c)))))
    for (let j = 0; j < 3; j++) xyz[3*i+j] = Number(cols[indexes[j]])
    start = end < 0 ? bytes.length : end + 1
  }
  requireValid(start === bytes.length)
  return xyz
}

const validCoordinate = (v: number) => Number.isFinite(v) && Math.abs(v) <= coordinateLimit
const validVec = (v: number[]) => v.length === 3 && validCoordinate(v[0]) && validCoordinate(v[1]) && validCoordinate(v[2])

function bounds(xyz: Float64Array, box?: Box) {
  if (box && (!validVec(box.min) || !validVec(box.max) || box.min.some((n,i) => n > box.max[i])))
    throw new Error('Expected finite crop bounds with min <= max on every axis.')
  let count = 0
  const min: Vec3 = [Infinity,Infinity,Infinity]
  const max: Vec3 = [-Infinity,-Infinity,-Infinity]
  for (let i = 0; i < xyz.length; i += 3) {
    if (box && (xyz[i] < box.min[0] || xyz[i] > box.max[0] ||
      xyz[i+1] < box.min[1] || xyz[i+1] > box.max[1] || xyz[i+2] < box.min[2] || xyz[i+2] > box.max[2])) continue
    count++
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j],xyz[i+j])
      max[j] = Math.max(max[j],xyz[i+j])
    }
  }
  return { count, bounds: count ? { min,max } : null, limitation }
}

function alongRay(xyz: Float64Array, { origin, direction, radius, maxDistance, limit = 5 }: Ray) {
  if (!validVec(origin) || !validVec(direction) || !validCoordinate(radius) || radius <= 0 ||
      !validCoordinate(maxDistance) || maxDistance <= 0 || !Number.isInteger(limit) || limit < 1 || limit > resultLimit)
    throw new Error('Invalid ray range or result limit.')
  const magnitude = Math.hypot(...direction)
  if (magnitude < 1e-12) throw new Error('Direction vector is too small.')
  const [ux,uy,uz] = direction.map(v => v / magnitude)
  const matches: Match[] = []
  let count = 0
  for (let i = 0; i < xyz.length; i += 3) {
    const x = xyz[i] - origin[0], y = xyz[i+1] - origin[1], z = xyz[i+2] - origin[2]
    const t = x*ux + y*uy + z*uz
    if (t < 0 || t > maxDistance) continue
    const lateral = Math.hypot(x - t*ux,y - t*uy,z - t*uz)
    if (lateral > radius) continue
    count++
    // Bounded by the requested limit, even if all centres lie on the ray.
    let n = matches.length
    while (n > 0) {
      const prev = matches[n-1]
      if (prev.distanceAlongRay < t || (prev.distanceAlongRay === t && prev.distanceToRay <= lateral)) break
      n--
    }
    if (n < limit) {
      matches.splice(n,0,{ index: i/3, centre: [xyz[i],xyz[i+1],xyz[i+2]], distanceAlongRay:t, distanceToRay:lateral })
      if (matches.length > limit) matches.pop()
    }
  }
  return { count, matches, truncated: count > matches.length, limitation }
}

export async function inspectCentres(path: string) {
  const bytes = await snapshot(path)
  const { header, degree } = checkedHeader(bytes)
  const xyz = header.format === 'ascii' ? asciiCentres(bytes, header) : binaryCentres(bytes, header)
  requireValid(xyz.every(validCoordinate))
  const summary = { ...bounds(xyz), format: header.format, shDegreeInFile: degree }
  return {
    summary: () => summary,
    crop: (box: Box) => bounds(xyz,box),
    ray: (request: Ray) => alongRay(xyz,request),
  }
}
