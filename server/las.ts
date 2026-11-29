/**
 * A LAS 1.2 writer, written by hand (no library): the 227-byte public header, variable length records, and one point per
 * record in point data format 0 (position) or 2 (position and RGB). Little-endian throughout, as the ASPRS LAS
 * specification has it. LAS 1.2 rather than 1.4 because every reader of 1.4 reads it too, and nothing here needs what
 * 1.4 adds (more than 2^32 points, the extended point formats, extended records).
 *
 * A LAS file has no field for its units. A caller that knows them, or knows that it does not, says so in a variable
 * length record of its own (server/point_cloud_las.ts does).
 *
 * Pure: no file, clock or environment is read.
 */

export const LAS_HEADER_BYTES = 227
export const LAS_VLR_HEADER_BYTES = 54

/** The largest value a point's X, Y or Z record can hold. */
const INT32_MAX = 2_147_483_647
/** The coarsest step a caller gets unless the coordinates would overflow: a thousandth of one coordinate unit. */
const COARSEST_PREFERRED_SCALE_EXPONENT = -3

export interface LasVlr {
  /** At most 16 bytes of ASCII: who defined the record. */
  userId: string
  recordId: number
  /** At most 32 bytes of ASCII. */
  description: string
  /** At most 65535 bytes. */
  data: Uint8Array
}

export interface LasInput {
  /** x, y, z of each point in turn, in the file's own axes. Every value must be finite. */
  positions: ArrayLike<number>
  /** 16-bit red, green, blue of each point in turn. Absent for a cloud with no colour (point format 0). */
  rgb?: Uint16Array | null
  /** At most 32 bytes of ASCII: what the points came from. */
  systemIdentifier: string
  /** At most 32 bytes of ASCII: what wrote the file. */
  generatingSoftware: string
  createdAt: Date
  vlrs?: LasVlr[]
}

export interface LasFile {
  bytes: Uint8Array<ArrayBuffer>
  pointCount: number
  pointFormat: 0 | 2
  /** The step between two adjacent stored values, the same on all three axes. */
  scale: number
  offset: [number, number, number]
}

/**
 * The step and origin the stored integers count from. The origin is each axis's minimum rounded down to a whole unit, so
 * it reads as a round number and no stored value is negative. The step is a thousandth of a unit, or finer when the cloud
 * is under one unit across, so that there are always at least a thousand steps across it (a cloud in solver units can be
 * that small), and coarser only when the integers would not otherwise fit in 32 bits.
 */
export function lasQuantization(min: readonly number[], max: readonly number[]): { scale: number; offset: [number, number, number] } {
  const offset = [0, 1, 2].map((k) => Math.floor(min[k]!)) as [number, number, number]
  const extent = Math.max(...[0, 1, 2].map((k) => max[k]! - min[k]!))
  let exponent = extent > 0
    ? Math.min(COARSEST_PREFERRED_SCALE_EXPONENT, Math.floor(Math.log10(extent)) - 3)
    : COARSEST_PREFERRED_SCALE_EXPONENT
  const reach = Math.max(...[0, 1, 2].map((k) => max[k]! - offset[k]!))
  // Parsed from text so the step is exactly the double nearest the power of ten.
  while (Math.round(reach / Number(`1e${exponent}`)) > INT32_MAX) exponent++
  return { scale: Number(`1e${exponent}`), offset }
}

/** A fixed-width ASCII field, null-padded. Throws rather than cutting a value short or writing a byte that is not ASCII. */
function writeText(bytes: Uint8Array, at: number, width: number, text: string): void {
  if (text.length > width || !/^[\x20-\x7e]*$/.test(text)) {
    throw new Error(`LAS: "${text}" does not fit a ${width}-byte ASCII field`)
  }
  for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i)
}

/** The day of the year (1 for 1 January) and the year, in UTC. */
function dayAndYear(date: Date): { day: number; year: number } {
  const year = date.getUTCFullYear()
  const day = Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / 86_400_000) + 1
  return { day, year }
}

export function writeLas(input: LasInput): LasFile {
  const { positions, rgb } = input
  if (positions.length % 3 !== 0) throw new Error('LAS: positions are not triples')
  const count = positions.length / 3
  if (count > 0xffff_ffff) throw new Error('LAS: too many points for LAS 1.2')
  if (rgb && rgb.length !== positions.length) throw new Error('LAS: the colours do not match the points')

  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i]!
    if (!Number.isFinite(v)) throw new Error('LAS: a coordinate is not finite')
    const k = i % 3
    if (v < min[k]!) min[k] = v
    if (v > max[k]!) max[k] = v
  }
  if (count === 0) {
    min.fill(0)
    max.fill(0)
  }
  const { scale, offset } = lasQuantization(min, max)

  const vlrs = input.vlrs ?? []
  const vlrBytes = vlrs.reduce((sum, vlr) => {
    if (vlr.data.length > 0xffff) throw new Error('LAS: a variable length record is over 65535 bytes')
    return sum + LAS_VLR_HEADER_BYTES + vlr.data.length
  }, 0)
  const pointFormat = rgb ? 2 : 0
  const recordLength = rgb ? 26 : 20
  const pointsAt = LAS_HEADER_BYTES + vlrBytes

  const bytes = new Uint8Array(pointsAt + count * recordLength)
  const view = new DataView(bytes.buffer)

  writeText(bytes, 0, 4, 'LASF')
  // File source id, global encoding and the project GUID (bytes 4 to 23) stay zero: none is assigned.
  view.setUint8(24, 1) // version 1.2
  view.setUint8(25, 2)
  writeText(bytes, 26, 32, input.systemIdentifier)
  writeText(bytes, 58, 32, input.generatingSoftware)
  const { day, year } = dayAndYear(input.createdAt)
  view.setUint16(90, day, true)
  view.setUint16(92, year, true)
  view.setUint16(94, LAS_HEADER_BYTES, true)
  view.setUint32(96, pointsAt, true)
  view.setUint32(100, vlrs.length, true)
  view.setUint8(104, pointFormat)
  view.setUint16(105, recordLength, true)
  view.setUint32(107, count, true)
  view.setUint32(111, count, true) // points by return: every point is the first and only return
  for (let k = 0; k < 3; k++) {
    view.setFloat64(131 + 8 * k, scale, true)
    view.setFloat64(155 + 8 * k, offset[k]!, true)
  }

  let at = LAS_HEADER_BYTES
  for (const vlr of vlrs) {
    // Two reserved bytes, zero.
    writeText(bytes, at + 2, 16, vlr.userId)
    view.setUint16(at + 18, vlr.recordId, true)
    view.setUint16(at + 20, vlr.data.length, true)
    writeText(bytes, at + 22, 32, vlr.description)
    bytes.set(vlr.data, at + LAS_VLR_HEADER_BYTES)
    at += LAS_VLR_HEADER_BYTES + vlr.data.length
  }

  // The header's extents are those of the stored points, so they are taken from the integers as written.
  const lo = [INT32_MAX, INT32_MAX, INT32_MAX]
  const hi = [-INT32_MAX, -INT32_MAX, -INT32_MAX]
  for (let i = 0; i < count; i++) {
    const record = pointsAt + i * recordLength
    for (let k = 0; k < 3; k++) {
      const stored = Math.round((positions[i * 3 + k]! - offset[k]!) / scale)
      view.setInt32(record + 4 * k, stored, true)
      if (stored < lo[k]!) lo[k] = stored
      if (stored > hi[k]!) hi[k] = stored
    }
    // Intensity (12) is zero: none was measured. Return 1 of 1. Classification and the rest stay zero.
    view.setUint8(record + 14, 0b0000_1001)
    if (rgb) {
      for (let k = 0; k < 3; k++) view.setUint16(record + 20 + 2 * k, rgb[i * 3 + k]!, true)
    }
  }
  // Max X, min X, max Y, min Y, max Z, min Z.
  for (let k = 0; k < 3; k++) {
    view.setFloat64(179 + 16 * k, count ? hi[k]! * scale + offset[k]! : 0, true)
    view.setFloat64(187 + 16 * k, count ? lo[k]! * scale + offset[k]! : 0, true)
  }

  return { bytes, pointCount: count, pointFormat, scale, offset }
}
