/**
 * Bytes the upload route takes as a scan in tests that don't need a real model: the 12-byte binary glTF 2.0 header,
 * which is all the route reads (server/glb_header.ts), written over the start of the test's own bytes. The bytes after
 * it are left as they were, so a test still tells its uploads apart by their length and fill.
 */
export function withGlbHeader<T extends Uint8Array>(bytes: T): T {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.byteLength, true)
  return bytes
}

/** `length` bytes of `fill` that start with the binary glTF 2.0 header. */
export const glbOfLength = (length: number, fill = 0): Uint8Array<ArrayBuffer> =>
  withGlbHeader(new Uint8Array(new ArrayBuffer(length)).fill(fill))
