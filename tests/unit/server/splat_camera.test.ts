import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, mkdir, symlink, writeFile, link, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { scanIdFor } from '../../../server/scan_id.ts'
import { createAccountSource } from '../../../server/agent_mcp/account_source.ts'
import { accountTools } from '../../../server/agent_mcp/account_tools.ts'
import { cameraBinding, cameraBundle, lens, withRenderSlot } from '../../../server/agent_mcp/splat_camera.ts'
import { raster } from '../../../server/agent_mcp/splat_raster.ts'
import { SPLAT_PLY_PROPERTIES } from '../../../server/splat/splat_ply_stats.ts'
import { noFileLinks } from '../../support/links.ts'

const sessionId = 'sess-demo-test',
  glbFilename = 'study.glb'
const scanId = scanIdFor(glbFilename)
const owner = { sub: 'private-user', email: 'test@example.org' }
const pose = { frame: 5, position: [0, 0, 0], rotation: [0, 0, 0, 1], description: 'Desk' }
const view = { frame: 5, yaw: 0, pitch: 0, fov: 60 }
const props = SPLAT_PLY_PROPERTIES
const header = [
  'ply',
  'format binary_little_endian 1.0',
  'element vertex 1',
  ...props.map((n) => 'property float ' + n),
  'end_header',
  '',
].join('\n')
const values = [0, 0, -3, 1, -1, -1, 6, -1.6, -2.4, -2.4, 1, 0, 0, 0]
const bytes = Buffer.concat([Buffer.from(header), Buffer.from(new Float32Array(values).buffer)])
const bundle = cameraBundle.parse({
  schema: 1,
  binding: cameraBinding(owner.sub, glbFilename, sessionId),
  sessionId,
  scanId,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  axes: 'y-up',
  simulated: true,
  cameras: [pose],
})
test('camera accepts registered poses and strict bounded controls only', async () => {
  for (const p of [
    { yaw: 31 },
    { pitch: 21 },
    { frame: -1 },
    { fov: 44 },
    { fov: 81 },
    { yaw: 1.1 },
    { frame: '5' },
    { path: './model' },
  ])
    assert.equal(lens.safeParse({ ...view, ...p }).success, false)
  for (const p of [{ rotation: [0, 0, 0, 0] }, { position: [0, Infinity, 0] }, { description: 'a\nb' }])
    assert.equal(cameraBundle.safeParse({ ...bundle, cameras: [{ ...pose, ...p }] }).success, false)
  assert(!cameraBundle.safeParse({ ...bundle, cameras: [pose, pose] }).success)
  assert.equal(await raster({ view, bundle, bytes: bytes.subarray(0, -4) }), null)
  assert.equal(await raster({ view: { ...view, frame: 7 }, bundle, bytes }), null)
  const result = await withRenderSlot(() => withRenderSlot(() => withRenderSlot(async () => true)))
  assert.equal(result, null)
  assert.equal(await withRenderSlot(async () => true), true)
})
test('perspective, sign of yaw, pitch and field of view affect real projected pixels', async () => {
  async function centroid(yaw: number, pitch: number, fov: number) {
    const r = await raster({ view: { ...view, yaw, pitch, fov }, bundle, bytes })
    assert(r)
    const img = await sharp(Buffer.from(r.jpeg, 'base64')).extractChannel(0).raw().toBuffer()
    let sx = 0,
      sy = 0,
      n = 0
    for (let i = 0; i < img.length; i++)
      if (img[i] > 95) {
        sx += i % r.width
        sy += Math.floor(i / r.width)
        n++
      }
    return { x: sx / n, y: sy / n, n }
  }
  const c = await centroid(0, 0, 60),
    turned = await centroid(10, 6, 60),
    zoom = await centroid(0, 0, 45)
  assert(Math.abs(c.x - 640) < 2 && Math.abs(c.y - 360) < 2)
  assert(turned.x < c.x - 100 && turned.y > c.y + 50 && zoom.n > c.n * 1.7)
})
test('MCP validates grant, ownership, linked session, file type, checksums, scan deletion and payload', async (t) => {
  const scansDir = await mkdtemp(join(tmpdir(), 'mcp-camera-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const dir = join(scansDir, 'sessions', sessionId)
  await mkdir(dir, { recursive: true })
  const save = (name: string, data: object) => writeFile(join(dir, name), JSON.stringify(data))
  const record = { sessionId, registeredScanId: scanId, glbFilename, owner, simulated: true }
  await writeFile(join(scansDir, glbFilename), 'glTF')
  await writeFile(join(scansDir, 'study.json'), JSON.stringify(record))
  await save('session.json', record)
  const model = join(dir, 'mcp-splat.ply')
  await writeFile(model, bytes)
  await save('mcp-cameras.json', bundle)
  const opts = { scansDir, sub: owner.sub, splats: true }
  let removed = false
  const s = createAccountSource({ ...opts, sessionIsBeingDeleted: () => removed })
  const [row] = (await s.list()).scans
  assert(row.hasSplatViews)
  const id = row.scan
  assert.equal(await createAccountSource({ ...opts, sub: 'stranger' }).cameras(id), null)
  assert.equal(await createAccountSource({ ...opts, splats: false, photos: true }).render(id, view), null)
  const tools = accountTools(s, false, s)
  assert(!tools.some((t) => t[0] === 'photo'))
  const call = (name: string, params: object) => tools.find((t) => t[0] === name)![2]({ scan: id, ...params })
  const cameras = await call('scene_cameras', {})
  assert(!JSON.stringify(cameras).includes('private-user') && !JSON.stringify(cameras).includes('rotation'))
  assert(JSON.stringify(cameras).includes('Desk'))
  assert('isError' in (await call('render_view', { ...view, path: 'file' })))
  const reply = await call('render_view', view)
  assert.equal(reply.content[1]?.type, 'image')
  assert('structuredContent' in reply && reply.structuredContent.simulated === true)
  await save('mcp-cameras.json', { ...bundle, sessionId: 'sess-wrong' })
  assert.equal(await s.cameras(id), null)
  await save('mcp-cameras.json', bundle)
  await save('session.json', { ...record, registeredScanId: undefined })
  assert(await s.cameras(id))
  await save('session.json', { ...record, registeredScanId: 'other' })
  assert.equal(await s.cameras(id), null)
  await save('session.json', record)
  await link(model, model + '.copy')
  assert.equal(await s.render(id, view), null)
  await unlink(model)
  await t.test('a model that is a link', { skip: noFileLinks }, async () => {
    await symlink(model + '.copy', model)
    assert.equal(await s.render(id, view), null)
    await unlink(model)
  })
  await writeFile(model, 'other model')
  assert.equal(await s.render(id, view), null)
  await writeFile(model, bytes)
  removed = true
  assert.equal(await s.cameras(id), null)
  removed = false
  await save('session.json', { ...record, owner: { ...owner, sub: 'other' } })
  assert.equal(await s.render(id, view), null)
  await writeFile(join(scansDir, 'study.json'), JSON.stringify({ ...record, owner: { ...owner, sub: 'other' } }))
  const newOwner = createAccountSource({ ...opts, sub: 'other' })
  const [changed] = (await newOwner.list()).scans
  assert(!changed.hasSplatViews)
  assert.equal(await newOwner.cameras(changed.scan), null)
})
