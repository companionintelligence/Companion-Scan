/**
 * A LAS reader for the tests of the LAS download (las.test.ts, point_cloud_las*.test.ts). Written from the layout of the
 * LAS 1.2 specification and sharing no constant or helper with the writer it checks (server/las.ts), so a field the
 * writer puts at the wrong offset reads back wrong here.
 */
export interface ReadLas {
  signature: string
  version: string
  systemIdentifier: string
  generatingSoftware: string
  creationDay: number
  creationYear: number
  headerSize: number
  pointsAt: number
  vlrCount: number
  pointFormat: number
  recordLength: number
  pointCount: number
  pointsByReturn: number[]
  scale: number[]
  offset: number[]
  min: number[]
  max: number[]
  vlrs: Array<{ userId: string; recordId: number; description: string; data: Uint8Array }>
  points: Array<{ position: [number, number, number]; returnByte: number; rgb: [number, number, number] | null }>
}

export function readLas(bytes: Uint8Array): ReadLas {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at: number, width: number) =>
    String.fromCharCode(...bytes.subarray(at, at + width)).replace(/\0+$/, '')
  const triple = (at: number, stride = 8) => [0, 1, 2].map((k) => view.getFloat64(at + k * stride, true))

  const headerSize = view.getUint16(94, true)
  const pointsAt = view.getUint32(96, true)
  const vlrCount = view.getUint32(100, true)
  const pointFormat = view.getUint8(104)
  const recordLength = view.getUint16(105, true)
  const pointCount = view.getUint32(107, true)
  const scale = triple(131)
  const offset = triple(155)

  const vlrs: ReadLas['vlrs'] = []
  let at = headerSize
  for (let i = 0; i < vlrCount; i++) {
    const length = view.getUint16(at + 20, true)
    vlrs.push({
      userId: text(at + 2, 16),
      recordId: view.getUint16(at + 18, true),
      description: text(at + 22, 32),
      data: bytes.slice(at + 54, at + 54 + length),
    })
    at += 54 + length
  }
  if (at !== pointsAt) throw new Error(`the records end at ${at}, the points are said to start at ${pointsAt}`)
  if (bytes.length !== pointsAt + pointCount * recordLength) {
    throw new Error(`${bytes.length} bytes is not ${pointCount} records of ${recordLength} after ${pointsAt}`)
  }

  const points: ReadLas['points'] = []
  for (let i = 0; i < pointCount; i++) {
    const record = pointsAt + i * recordLength
    points.push({
      position: [0, 1, 2].map((k) => view.getInt32(record + 4 * k, true) * scale[k]! + offset[k]!) as [number, number, number],
      returnByte: view.getUint8(record + 14),
      rgb: pointFormat === 2
        ? [0, 1, 2].map((k) => view.getUint16(record + 20 + 2 * k, true)) as [number, number, number]
        : null,
    })
  }

  return {
    signature: text(0, 4),
    version: `${view.getUint8(24)}.${view.getUint8(25)}`,
    systemIdentifier: text(26, 32),
    generatingSoftware: text(58, 32),
    creationDay: view.getUint16(90, true),
    creationYear: view.getUint16(92, true),
    headerSize,
    pointsAt,
    vlrCount,
    pointFormat,
    recordLength,
    pointCount,
    pointsByReturn: [0, 1, 2, 3, 4].map((k) => view.getUint32(111 + 4 * k, true)),
    scale,
    offset,
    // The header holds max then min for each axis in turn.
    max: triple(179, 16),
    min: triple(187, 16),
    vlrs,
    points,
  }
}

/** The one provenance record of a downloaded scan cloud, parsed. */
export function lasProvenance<T = Record<string, unknown>>(las: ReadLas): T {
  const vlr = las.vlrs.find((v) => v.userId === 'companion-scan' && v.recordId === 1)
  if (!vlr) throw new Error('no companion-scan record')
  return JSON.parse(new TextDecoder().decode(vlr.data)) as T
}

/** A binary little-endian PLY in the LingBot-Map worker's layout: float x, y, z and, when given, uchar r, g, b. */
export function lingbotPly(points: number[][], colours?: number[][]): Uint8Array<ArrayBuffer> {
  const header = new TextEncoder().encode(
    `ply\nformat binary_little_endian 1.0\nelement vertex ${points.length}\n` +
      'property float x\nproperty float y\nproperty float z\n' +
      (colours ? 'property uchar red\nproperty uchar green\nproperty uchar blue\n' : '') +
      'end_header\n',
  )
  const stride = colours ? 15 : 12
  const bytes = new Uint8Array(header.length + points.length * stride)
  bytes.set(header)
  const view = new DataView(bytes.buffer, header.length)
  points.forEach((p, i) => {
    p.forEach((v, k) => view.setFloat32(i * stride + 4 * k, v, true))
    colours?.[i]?.forEach((v, k) => view.setUint8(i * stride + 12 + k, v))
  })
  return bytes
}
