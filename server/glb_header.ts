/**
 * Whether bytes start the way a binary glTF 2.0 file does: the 12-byte header's magic `glTF` and version 2 (glTF 2.0,
 * "Binary glTF Layout"). The upload route checks this before it keeps a scan, so a file that isn't one is refused
 * with a reason instead of being listed as a scan whose optimize job then fails. The optimizer and the other readers
 * parse the rest of the file.
 */

/** `glTF` read as a little-endian uint32. */
const GLB_MAGIC = 0x46546c67
/** magic, version and length, each a uint32. */
const GLB_HEADER_BYTES = 12

export function isBinaryGltf2(bytes: Uint8Array): boolean {
  if (bytes.byteLength < GLB_HEADER_BYTES) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint32(0, true) === GLB_MAGIC && view.getUint32(4, true) === 2
}
