/** Export only the server-generated surface from reconstruct-room.mjs.
 * The OBJ is regenerated from numeric arrays. The Blender process never
 * receives a GLB, user-provided file name, material name or URI. */
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { strToU8, zipSync } from 'fflate'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { REPO_ROOT } from '../repo-root.ts'
import { runWithDeadline } from '../run_with_deadline.ts'

const maxBytes = 192 * 1024 * 1024

async function surface(glb: Uint8Array) {
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
  const root = (await io.readBinary(glb)).getRoot()
  const scene = root.getDefaultScene()
  const node = scene?.listChildren()[0]
  const primitives = node?.getMesh()?.listPrimitives()
  const primitive = primitives?.[0]
  const position = primitive?.getAttribute('POSITION')
  // Generated surface vertices are unindexed and already in room space.
  // Never silently flatten a point cloud, transformed mesh, or anchor layer.
  if (
    !node ||
    scene?.getName() !== 'Room surface' ||
    scene.listChildren().length !== 1 ||
    node.getMatrix().some((n, i) => n !== (i % 5 === 0 ? 1 : 0)) ||
    node.listChildren().length ||
    primitives?.length !== 1 ||
    !primitive ||
    primitive.getMode() !== 4 ||
    primitive.getIndices() ||
    !position ||
    position.getType() !== 'VEC3' ||
    !position.getCount() ||
    position.getCount() % 3 ||
    position.getCount() > 2_000_000
  )
    throw Error('No supported room surface')
  const count = position.getCount()
  const uv = primitive.getAttribute('TEXCOORD_0')
  const texture = primitive.getMaterial()?.getBaseColorTexture()
  const image = texture?.getImage()
  if (uv || texture) {
    if (
      !uv ||
      uv.getCount() !== count ||
      uv.getType() !== 'VEC2' ||
      !image ||
      texture?.getMimeType() !== 'image/jpeg' ||
      image[0] !== 255 ||
      image[1] !== 216 ||
      image[2] !== 255
    ) {
      throw Error('Invalid room atlas')
    }
  }
  const chunks: Buffer[] = []
  let lines = 'mtllib room.mtl\no Room\nusemtl Surface\ns off\n'
  let bytes = 0
  function flush() {
    const chunk = Buffer.from(lines, 'ascii')
    bytes += chunk.length
    if (bytes > maxBytes) throw Error('Room surface too large')
    chunks.push(chunk)
    lines = ''
  }
  const xyz: number[] = [],
    st: number[] = []
  for (let i = 0; i < count; i++) {
    position.getElement(i, xyz)
    if (!xyz.every(Number.isFinite)) throw Error('Invalid room position')
    lines += 'v ' + xyz.join(' ') + '\n'
    if (uv) {
      uv.getElement(i, st)
      if (!st.every(Number.isFinite)) throw Error('Invalid room coordinates')
      lines += 'vt ' + st[0] + ' ' + (1 - st[1]) + '\n'
    }
    if (i % 3 === 2) {
      const a = i - 1,
        b = i,
        c = i + 1
      lines +=
        (uv ? 'f ' + a + '/' + a + ' ' + b + '/' + b + ' ' + c + '/' + c : 'f ' + a + ' ' + b + ' ' + c) +
        '\n'
    }
    if (lines.length > 262144) flush()
  }
  flush()
  const mtl = 'newmtl Surface\nKd 1 1 1\nKs 0 0 0\nillum 1\n' + (image ? 'map_Kd room.jpg\n' : '')
  const files: Record<string, Uint8Array> = { 'room.obj': Buffer.concat(chunks), 'room.mtl': strToU8(mtl) }
  if (image) files['room.jpg'] = image
  return files
}

export async function meshArchive(glb: Uint8Array, format: 'obj' | 'usdz' | 'fbx'): Promise<Uint8Array> {
  const blender = process.env.ROOM_BLENDER
  if (format !== 'obj' && (!blender || (format !== 'usdz' && format !== 'fbx')))
    throw Error('Room converter unavailable')
  const files = await surface(glb)
  if (format === 'obj') return zipSync(files, { level: 1 })
  const dir = await mkdtemp(join(tmpdir(), 'scan-export-'))
  try {
    for (const [name, bytes] of Object.entries(files))
      await writeFile(join(dir, name), bytes, { mode: 0o600, flag: 'wx' })
    const child = await runWithDeadline(
      blender!,
      {
        args: [
          '--background',
          '--factory-startup',
          '--disable-autoexec',
          '--python-exit-code',
          '1',
          '--python',
          fileURLToPath(new URL('scripts/room-export.py', REPO_ROOT)),
          '--',
          format,
        ],
        processGroup: true,
        cwd: dir,
        clearEnv: true,
        env: {
          HOME: dir,
          TMPDIR: dir,
          TEMP: dir,
          TMP: dir,
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
        },
        stdin: 'null',
        stdout: 'null',
        stderr: 'null',
      },
      120_000,
    )
    if (!child.success || child.timeoutReason) throw Error('Room conversion failed')
    const output = join(dir, 'room.' + format)
    const info = await lstat(output)
    if (!info.isFile() || info.size < 64 || info.size > maxBytes) throw Error('Invalid room conversion')
    const bytes = await readFile(output)
    const header = format === 'usdz' ? 'PK\x03\x04' : 'Kaydara FBX Binary'
    if (!bytes.subarray(0, header.length).equals(Buffer.from(header))) throw Error('Invalid room archive')
    // Blender writes absolute texture references alongside the embedded
    // JPEG. Redact the worker's private path without moving FBX byte offsets.
    if (format === 'fbx' && files['room.jpg']) {
      for (const path of new Set([dir, await realpath(dir)])) {
        const prefix = Buffer.from(path)
        const full = Buffer.from(join(path, 'room.fbm', 'room.jpg'))
        for (let i = bytes.indexOf(full); i >= 0; i = bytes.indexOf(full, i + full.length)) {
          bytes.fill(47, i, i + prefix.length)
          bytes[i] = 46
        }
      }
      if (!bytes.includes(files['room.jpg'])) throw Error('Room atlas missing from FBX')
    }
    return bytes
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
