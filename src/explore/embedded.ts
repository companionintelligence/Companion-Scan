// The optional companionField entry references a standard glTF buffer view.
// Generic viewers can open the textured mesh and safely ignore this payload.
const MiB = 1024 * 1024
export function embeddedField(file: ArrayBuffer) {
  const v = new DataView(file)
  const u32 = (i: number) => v.getUint32(i, true)
  if (
    file.byteLength < 40 ||
    file.byteLength > 96 * MiB ||
    u32(0) !== 0x46546c67 ||
    u32(4) !== 2 ||
    u32(8) !== file.byteLength ||
    u32(16) !== 0x4e4f534a
  )
    throw Error('Expected a glTF 2.0 binary room')
  const length = u32(12),
    off = 20 + length
  if (
    length > 8 * MiB ||
    length % 4 ||
    off + 8 > file.byteLength ||
    u32(off + 4) !== 0x004e4942 ||
    u32(off) + off + 8 !== file.byteLength ||
    u32(off) % 4
  )
    throw Error('Invalid room chunks')
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(file, 20, length)))
  const record = doc?.extras?.companionField
  if (
    record?.version !== 1 ||
    record?.encoding !== 'numpy-npz' ||
    !Number.isSafeInteger(record.bufferView) ||
    !/^[a-f0-9]{64}$/.test(record.sha256) ||
    !Array.isArray(record.cameras?.frames) ||
    record.cameras.frames.length !== 4
  )
    throw Error('Missing room field')
  const ref = doc.bufferViews?.[record.bufferView],
    available = doc.buffers?.[0]?.byteLength
  if (
    ref?.buffer !== 0 ||
    !Number.isSafeInteger(available) ||
    available > u32(off) ||
    !Number.isSafeInteger(ref.byteLength) ||
    ref.byteLength < 22 ||
    ref.byteLength > 12 * MiB ||
    !Number.isSafeInteger(ref.byteOffset) ||
    ref.byteOffset < 0 ||
    ref.byteOffset % 4 ||
    ref.byteOffset + ref.byteLength > available ||
    ref.byteStride !== undefined ||
    doc.buffers[0].uri !== undefined
  )
    throw Error('Invalid field extent')
  const start = off + 8 + ref.byteOffset
  return {
    weights: file.slice(start, start + ref.byteLength),
    cameras: record.cameras,
    sha256: record.sha256 as string,
  }
}
export async function verifiedField(file: ArrayBuffer) {
  const model = embeddedField(file)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', model.weights))
  if (Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('') !== model.sha256)
    throw Error('Field checksum mismatch')
  return model
}
