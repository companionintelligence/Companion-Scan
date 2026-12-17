/**
 * Optional public renderings for a specifically configured editor. A project, token, URL parameter
 * or manifest string alone never opts a page in. The link token never travels to the media site.
 */
export function explorePath(content: string | undefined, origin: string, privateView: boolean): string | null {
  if (!content?.trim() || !privateView) return null
  try {
    const url = new URL(content, origin)
    if (!/^https?:$/.test(url.protocol) || url.origin !== origin || url.username || url.password ||
        url.search || url.hash || url.pathname.startsWith('//')) return null
    return url.pathname
  } catch {
    return null
  }
}

/** Match both identifiers. Only the short key is used and it cannot name another path. */
export function roomMedia(data: unknown, slug: string, scanId: string) {
  if (!slug || !scanId || !data || typeof data !== 'object' || !('rooms' in data) || !Array.isArray(data.rooms)) return null
  const matches = data.rooms.filter(row => row?.slug === slug && row?.scanId === scanId)
  const key = matches[0]?.key
  return matches.length === 1 && typeof key === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(key)
    ? { key, base: '/atlas/rooms/' + key + '/', points: matches[0].hasPoints === true, video: matches[0].hasVideo === true } : null
}

async function readPublic(path: string, limit: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(path, { mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Unavailable rendering')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new Error('Rendering too large')
    }
    chunks.push(value)
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result.buffer
}

export async function readRooms(): Promise<unknown> {
  const bytes = await readPublic('/atlas/manifest.json', 1024 * 1024)
  return JSON.parse(new TextDecoder().decode(bytes))
}

/** Only self-contained GLBs. No secondary requests to external, private or data URLs from GLTFLoader. */
export function checkPublicGlb(bytes: ArrayBuffer, kind: 'points' | 'surface'): void {
  const view = new DataView(bytes)
  const length = view.getUint32(12, true)
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== bytes.byteLength || view.getUint32(16, true) !== 0x4e4f534a ||
      !length || length > 1024 * 1024 || length + 28 > bytes.byteLength) throw new Error('Invalid GLB')
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)))
  if (json.buffers?.length !== 1 || 'uri' in json.buffers[0] ||
      json.images?.some((image: object) => 'uri' in image || !('bufferView' in image)) ||
      json.extensionsUsed?.some((name: string) => name !== 'KHR_materials_unlit') ||
      json.accessors?.some((a: { count: number, sparse?: unknown }) => a.sparse || !(a.count > 0 && a.count <= 1500000)) ||
      !json.meshes?.length || !json.nodes?.length || json.nodes.length > 1024) throw new Error('Unsupported GLB')
  for (const mesh of json.meshes) {
    for (const prim of mesh.primitives) {
      if ((prim.mode ?? 4) !== (kind === 'points' ? 0 : 4)) throw new Error('Unexpected primitive')
    }
  }
}

export async function readRendering(base: string, kind: 'points' | 'surface', signal: AbortSignal): Promise<ArrayBuffer> {
  const bytes = await readPublic(base + kind + '.glb', 16 * 1024 * 1024, signal)
  checkPublicGlb(bytes, kind)
  return bytes
}
