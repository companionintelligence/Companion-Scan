/**
 * A minimal PNG writer for the keyframe depth tests: greyscale, 16 bits a sample unless a test asks for a header that
 * is wrong on purpose. Samples are big-endian, as the PNG format has them. Not a general encoder: no filters, one IDAT.
 */
import { crc32, deflateSync } from 'node:zlib'

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  const typed = new TextEncoder().encode(type)
  out.set(typed, 4)
  out.set(data, 8)
  const crcInput = new Uint8Array(4 + data.length)
  crcInput.set(typed, 0)
  crcInput.set(data, 4)
  view.setUint32(8 + data.length, crc32(crcInput) >>> 0)
  return out
}

export interface Png16Options {
  /** 16 unless a test wants another; only the header changes, so a wrong one is a header a reader must refuse. */
  bitDepth?: number
  colorType?: number
  interlace?: number
}

/** A width by height PNG whose sample at (x, y) is `sample(x, y)`, millimetres in the depth tests. */
export function png16(width: number, height: number, sample: (x: number, y: number) => number, options: Png16Options = {}): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(13)
  const hv = new DataView(header.buffer)
  hv.setUint32(0, width)
  hv.setUint32(4, height)
  header[8] = options.bitDepth ?? 16
  header[9] = options.colorType ?? 0
  header[10] = 0
  header[11] = 0
  header[12] = options.interlace ?? 0
  const rowBytes = 1 + width * 2
  const raw = new Uint8Array(height * rowBytes)
  const rv = new DataView(raw.buffer)
  for (let y = 0; y < height; y++) {
    raw[y * rowBytes] = 0 // filter: none
    for (let x = 0; x < width; x++) rv.setUint16(y * rowBytes + 1 + x * 2, Math.max(0, Math.min(65535, Math.round(sample(x, y)))))
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** The record a Quest would send with a 4 by 3 depth map: a depth camera at 1.6 m looking down -Z. */
export function depthDescriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    width: 4,
    height: 3,
    units: 'mm',
    kind: 'z',
    pose: { position: { x: 0.1, y: 1.6, z: -0.2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 2.1, fy: 2.1, cx: 2, cy: 1.5 },
    source: 'meta-environment-depth',
    timestampNs: 123456789,
    nearM: 0.1,
    ...overrides,
  }
}
