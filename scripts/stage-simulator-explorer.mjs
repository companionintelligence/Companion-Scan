// Copy only the public, synthetic media used by the local browser into a fresh lab build.
// Never stage raw capture logs or training checkpoints in a static web root.
import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifiedField } from '../src/explore/embedded.ts'

const [review, site, option] = process.argv.slice(2)
assert(
  review && site && (!option || option === '--verify'),
  'Supply Scan-Review, local Vite build and optionally --verify',
)
const verify = option === '--verify'
const atlas = join(site, 'atlas')
const text = (path) => readFile(path, 'utf8')
const json = async (path) => JSON.parse(await text(path))
const manifest = await json(join(review, 'manifest.json'))
assert.equal(manifest.source, 'Meta XR Simulator')
assert.equal(manifest.version, 1)
assert(manifest.rooms.length > 0)
const pages = await Promise.all(
  ['explore.html', 'viewer.html'].map(async (file) => {
    const path = join(site, file)
    const html = await text(path)
    assert(
      html.includes('<head>') && html.includes('name="scan-explore"') === verify,
      'Expected a clean local build for staging or an enabled build for verification',
    )
    return { path, html }
  }),
)
if (!verify) await mkdir(atlas)
const keys = new Set()
let count = 0
for (const room of manifest.rooms) {
  const k = room.key
  assert.match(k, /^[a-zA-Z0-9-]{1,96}$/)
  assert(!keys.has(k), 'Duplicate room')
  keys.add(k)
  const target = join(atlas, 'rooms', k)
  const r = join(review, 'rooms', k)
  const summary = await json(join(r, 'summary.json'))
  assert(summary.simulated && summary.source === manifest.source)
  const anchors = await json(join(r, 'atlas-anchors.json'))
  assert.equal(anchors.filter((a) => a.role === 'object').length, room.objects)
  assert.equal(anchors.filter((a) => a.role === 'surface').length, room.surfaces)
  if (!verify) await mkdir(target, { recursive: true })
  async function asset(folder, file, dest = file) {
    const src = join(folder, file),
      dst = join(target, dest)
    if (verify) {
      if (dest === 'anchors.json') assert.deepEqual(await json(dst), anchors)
      else assert((await readFile(src)).equals(await readFile(dst)), 'Different bytes in ' + k + '/' + dest)
    } else await copyFile(src, dst, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    count++
  }
  for (const name of [
    'plan.json',
    'room.glb',
    'direct.glb',
    'surface.glb',
    'surface.json',
    'atlas.glb',
    'association.json',
    'cameras.json',
    'validation.json',
    'scene-graph.json',
  ])
    await asset(r, name)
  await asset(r, 'atlas-anchors.json', 'anchors.json')
  if (room.joint) {
    const n = join(r, 'field')
    const previous = join(r, 'previous')
    const field = await verifiedField(new Uint8Array(await readFile(join(r, 'atlas.glb'))).buffer)
    assert(
      Buffer.from(field.weights).equals(await readFile(join(n, 'field.npz'))),
      'Unexpected embedded weights',
    )
    assert.deepEqual(field.cameras, await json(join(n, 'novel-cameras.json')))
    assert.equal((await json(join(n, 'alignment.json'))).points, room.after.points)
    assert.equal((await json(join(previous, 'alignment.json'))).points, room.before.points)
    await asset(join(r, 'native'), 'spaces.json')
    await asset(previous, 'field-points.glb', 'before-points.glb')
    await asset(previous, 'surface.glb', 'before-surface.glb')
    for (const name of ['nerf.jpg', 'preview.jpg']) await asset(r, name)
    for (const name of ['alignment.json', 'metrics.json']) await asset(n, name)
    await asset(n, 'field-points.glb', 'points.glb')
    await asset(n, 'presentation.mp4', 'nerf.mp4')
    for (const [prefix, dir] of [
      ['before', join(previous, 'detail')],
      ['after', join(n, 'render')],
    ]) {
      await asset(dir, 'view-000.png', prefix + '.png')
      for (let j = 0; j < 4; j++) await asset(dir, 'view-00' + j + '.png', prefix + j + '.png')
    }
    continue
  }
  await asset(join(review, 'simulator', 'extra', k), 'spaces.json')
  for (const f of [
    'before-points.glb',
    'before-surface.glb',
    'before.png',
    ...[0, 1, 2, 3].map((i) => 'before' + i + '.png'),
  ])
    await asset(join(review, 'before', k), f)
  const images = join(review, 'images', k)
  await asset(images, 'preview.jpg')
  for (const detail of room.detail ? [false, true] : [false]) {
    const pre = detail ? 'detail-' : ''
    const n = join(review, 'nerf', detail ? 'strong' : '', k)
    const alignment = await json(join(n, 'alignment.json'))
    assert.equal(alignment.points, (detail ? room.detail : room.after).points)
    if (detail) {
      for (const f of ['atlas.glb', 'surface.glb']) await asset(join(review, 'detail', k), f, pre + f)
    } else for (const f of ['alignment.json', 'metrics.json']) await asset(n, f)
    for (const f of ['field.npz', 'novel-cameras.json']) await asset(n, f, pre + f)
    await asset(n, 'field-points.glb', pre + 'points.glb')
    await asset(n, 'presentation.mp4', pre + 'nerf.mp4')
    await asset(images, pre + 'nerf.jpg')
    await asset(n, 'render/view-000.png', pre + 'after.png')
    for (let j = 0; j < 4; j++) await asset(n, 'render/view-00' + j + '.png', pre + 'after' + j + '.png')
  }
}
if (verify) assert.deepEqual(await json(join(atlas, 'manifest.json')), manifest)
else {
  await writeFile(join(atlas, 'manifest.json'), JSON.stringify(manifest, null, 2))
  for (const { path, html } of pages)
    await writeFile(path, html.replace('<head>', '<head><meta name="scan-explore" content="/explore.html">'))
}
console.log(verify ? 'Verified' : 'Staged', count, 'simulator files across', keys.size, 'rooms')
