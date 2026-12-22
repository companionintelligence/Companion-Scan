/**
 * A small scan model for the phone's 3D view specs (wave 29's 0012 and 0013): a 4 x 3 m room of dots with each thing a
 * labelled box the editor names. The room's middle is the model's origin; a scan's matrix puts it in the place.
 */
import { Buffer } from 'node:buffer'

/** One thing in the room: its node's name and extras, its box's size and its middle. */
export interface GlbThing { id: string, label: string, confidence: number, size: [number, number, number], at: [number, number, number], description?: string, frameIndex?: number }

/** A one-pixel PNG, for keyframes. */
export const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')

/**
 * A binary glTF: the room's walls and floor as dots, with each thing a labelled box the editor names. `across` and `deep`
 * are the room's sides in metres.
 */
export function roomGlb(things: readonly GlbThing[], across = 4, deep = 3): Buffer {
  const dots: number[] = []
  const step = 0.08
  const [w, d] = [across / 2, deep / 2]
  for (let x = -w; x <= w + 0.0001; x += step) for (let z = -d; z <= d + 0.0001; z += step) dots.push(x, 0, z)
  for (let y = 0; y <= 2.4001; y += step) {
    for (let x = -w; x <= w + 0.0001; x += step) dots.push(x, y, -d, x, y, d)
    for (let z = -d; z <= d + 0.0001; z += step) dots.push(-w, y, z, w, y, z)
  }
  const box = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5]
  const faces = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]
  const dotBytes = Buffer.from(new Float32Array(dots).buffer)
  const boxBytes = Buffer.from(new Float32Array(box).buffer)
  const faceBytes = Buffer.from(new Uint16Array(faces).buffer)
  const bin = Buffer.concat([dotBytes, boxBytes, faceBytes, Buffer.alloc((4 - ((dotBytes.length + boxBytes.length + faceBytes.length) % 4)) % 4)])
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: things.map((_, i) => i + 1).concat(0) }],
    nodes: [
      { name: 'points', mesh: 0 },
      ...things.map((thing) => ({
        name: thing.id, mesh: 1, translation: thing.at, scale: thing.size,
        extras: { label: thing.label, confidence: thing.confidence, ...(thing.description ? { description: thing.description } : {}),
          ...(thing.frameIndex !== undefined ? { frameIndex: thing.frameIndex } : {}) },
      })),
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] },
      { primitives: [{ attributes: { POSITION: 1 }, indices: 2, mode: 4 }] },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: dotBytes.length },
      { buffer: 0, byteOffset: dotBytes.length, byteLength: boxBytes.length },
      { buffer: 0, byteOffset: dotBytes.length + boxBytes.length, byteLength: faceBytes.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: dots.length / 3, type: 'VEC3', min: [-w, 0, -d], max: [w, 2.4, d] },
      { bufferView: 1, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 2, componentType: 5123, count: faces.length, type: 'SCALAR' },
    ],
  }
  let text = Buffer.from(JSON.stringify(json))
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8)
  const chunk = (bytes: Buffer, kind: string): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(bytes.length, 0)
    head.write(kind, 4)
    return Buffer.concat([head, bytes])
  }
  return Buffer.concat([header, chunk(text, 'JSON'), chunk(bin, 'BIN\0')])
}
