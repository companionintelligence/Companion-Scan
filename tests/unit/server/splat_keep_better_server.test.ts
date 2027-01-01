/**
 * A walk built three times through the real job queue, with a stand-in for Brush that draws the photos it is told to leave
 * out as well or as badly as the test says: the better build is shown, the other is kept, and a person can swap them.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { emptyGlb } from './georef_server_support.ts'
import { startServer, waitForJob, type JobRecord, type RunningServer } from './server_core_harness.ts'

const SIZE = 64
const FRAMES = 32

/** Reads the dataset as Brush does, holds out every 8th frame and draws those with `noise` levels of error. */
const TRAINER = (tools: string) => `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const sharp = require(${JSON.stringify(createRequire(import.meta.url).resolve('sharp'))})
const [dataset, ...args] = process.argv.slice(2)
const option = (name) => args[args.indexOf(name) + 1]
const out = option('--export-path'), steps = option('--total-train-iters')
const noise = Number(fs.readFileSync(${JSON.stringify(join(tools, 'noise'))}, 'utf8'))
const { frames } = JSON.parse(fs.readFileSync(path.join(dataset, 'transforms.json'), 'utf8'))
const points = 4000, body = Buffer.alloc(points * 12)
for (let i = 0; i < points * 3; i++) body.writeFloatLE(((i * 7919) % 1000) / 250 - 2, i * 4)
fs.writeFileSync(path.join(out, 'splat_' + steps + '.ply'), Buffer.concat([Buffer.from('ply\\nformat binary_little_endian 1.0\\nelement vertex ' + points +
  '\\nproperty float x\\nproperty float y\\nproperty float z\\nend_header\\n'), body]))
;(async () => {
  if (args.includes('--eval-split-every')) {
    const held = frames.filter((_, i) => i % 8 === 0)
    fs.appendFileSync(${JSON.stringify(join(tools, 'held'))}, held.map((f) => path.basename(f.file_path)).join(' ') + '\\n')
    const folder = path.join(out, 'eval_' + steps, 'images')
    fs.mkdirSync(folder, { recursive: true })
    for (const { file_path } of held) {
      const { data, info } = await sharp(path.join(dataset, file_path)).raw().toBuffer({ resolveWithObject: true })
      for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, data[i] + (i % 2 ? noise : -noise)))
      await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png().toFile(path.join(folder, path.basename(file_path, '.jpg') + '.png'))
    }
    console.log('Loaded dataset with ' + (frames.length - held.length) + ' training, ' + held.length + ' eval views')
    console.log('Eval iter ' + steps + ': PSNR 20, ssim 0.8')
  }
})()
`

async function photo(index: number): Promise<Buffer> {
  const bytes = Buffer.alloc(SIZE * SIZE * 3)
  for (let i = 0; i < bytes.length; i++) bytes[i] = 60 + ((i * (index + 3)) % 120)
  return await sharp(bytes, { raw: { width: SIZE, height: SIZE, channels: 3 } }).jpeg({ quality: 95 }).toBuffer()
}

async function walk(server: RunningServer): Promise<{ base: string; scanId: string; dir: string }> {
  const { sessionId } = (await server.post('/sessions', {})).json<{ sessionId: string }>()
  const dir = join(server.sessionsDir, sessionId)
  let lines = ''
  for (let index = 0; index < FRAMES; index++) {
    const file = `kf-${String(index).padStart(5, '0')}.jpg`
    await writeFile(join(dir, file), await photo(index))
    lines += JSON.stringify({
      index, file, pose: { position: { x: index / 10, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      intrinsics: { width: SIZE, height: SIZE, fovYDeg: 55 },
    }) + '\n'
  }
  await writeFile(join(dir, 'keyframes.jsonl'), lines)
  const body = new FormData()
  body.append('file', new Blob([emptyGlb(4096)]), 'room.glb')
  const { filename } = (await server.request('POST', '/upload-scan', { body })).json<{ filename: string }>()
  assert.equal((await server.post(`/sessions/${sessionId}/finalize`, { glbFilename: filename })).status, 200)
  const { scans } = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>()
  return { base: filename.replace(/\.glb$/, ''), scanId: scans.find((scan) => scan.filename === filename)!.scanId, dir }
}

async function setUp(t: TestContext) {
  const tools = await mkdtemp(join(tmpdir(), 'keep-better-'))
  t.after(() => rm(tools, { recursive: true, force: true }))
  await writeFile(join(tools, 'brush'), TRAINER(tools), { mode: 0o700 })
  const server = await startServer({ SPLAT_BACKEND: 'brush', BRUSH_BIN: join(tools, 'brush'), BRUSH_TRAIN_ITERS: '40', SCAN_BUILD_AFTER_MIN: '0', SPLAT_FINISH_AUTO: '0' })
  t.after(() => server.stop())
  const scan = await walk(server)
  const train = async (noise: number, payload: Record<string, unknown> = {}): Promise<JobRecord> => {
    await writeFile(join(tools, 'noise'), String(noise))
    const queued = await server.post('/worlds/default/jobs', { type: 'splat-train', scanId: scan.scanId, payload })
    assert.equal(queued.status, 202, queued.text)
    return await waitForJob(server, 'default', queued.json<JobRecord>().jobId)
  }
  const manifest = async (name: string) => (await server.get(`/scans/${scan.base}.${name}.manifest.json`)).json<{ holdout?: { photos?: Array<{ id: string; psnr: number }> }; createdAt?: string; trainedAt?: string }>()
  const score = async (name: string) => { const photos = (await manifest(name)).holdout!.photos!; return photos.reduce((sum, { psnr }) => sum + psnr, 0) / photos.length }
  const held = async () => (await readFile(join(tools, 'held'), 'utf8')).trim().split('\n')
  return { server, scan, train, manifest, score, held }
}

test('the better build is shown, the other is kept, and a person can have it back', { skip: process.platform === 'win32' }, async (t) => {
  const { server, scan, train, manifest, score, held } = await setUp(t)
  const first = await train(30)
  assert.equal(first.status, 'completed', `${first.error}\n${server.log()}`)
  assert.equal((await manifest('splat-train')).holdout?.photos?.length, FRAMES / 8, server.log())
  const blurry = await score('splat-train')

  const second = await train(6)
  assert.match(second.result ?? '', /It matches the same 4 photos better than the one before/)
  const sharp_ = await score('splat-train')
  assert.ok(sharp_ > blurry + 5)
  assert.equal(await score('splat-other'), blurry)

  const third = await train(20)
  assert.equal(third.status, 'completed')
  assert.match(third.result ?? '', /^Kept the photo-real 3D you had: the new one matches the same 4 photos less well .* The new one is kept beside it\.$/)
  assert.deepEqual(third.artifacts, [])
  assert.equal(await score('splat-train'), sharp_)
  const beside = await score('splat-other')
  assert.ok(beside > blurry && beside < sharp_)

  // The walk loses three photos, one of them a check photo: the ones that are left are held out again.
  const log = join(scan.dir, 'keyframes.jsonl')
  const lines = (await readFile(log, 'utf8')).trim().split('\n')
  await writeFile(log, lines.filter((_, i) => ![8, 9, 10].includes(i)).join('\n') + '\n')
  assert.match((await train(3)).result ?? '', /It matches the same 3 photos better/)
  const checks = (await held()).map((line) => new Set(line.split(' ')))
  assert.deepEqual([...checks[0]!].filter((file) => checks[3]!.has(file)).length, 3)
  const best = await score('splat-train')

  // Its photos are gone, as they are once a server's keeping time is over. Going back needs none.
  await rm(scan.dir, { recursive: true, force: true })
  const otherBuild = (await manifest('splat-other')).createdAt
  const back = await train(0, { useOther: true, otherBuild })
  assert.equal(back.status, 'completed', back.error ?? '')
  assert.match(back.result ?? '', /^The other version of the photo-real 3D is shown now/)
  assert.equal(await score('splat-train'), sharp_)
  assert.equal(await score('splat-other'), best)
  assert.ok((await manifest('splat-train')).trainedAt)

  // Run again, as a server that stopped before it noted the job as done does: the same build stays shown.
  const again = await train(0, { useOther: true, otherBuild })
  assert.equal(again.status, 'completed', again.error ?? '')
  assert.ok(again.artifacts?.some(({ type }) => type === 'splat-ply'))
  assert.equal(await score('splat-train'), sharp_)
  assert.equal(await score('splat-other'), best)

  // Both builds go with the scan.
  assert.equal((await server.request('DELETE', `/scans/${scan.base}.glb`)).status, 200)
  assert.deepEqual((await readdir(server.scansDir)).filter((name) => name.startsWith(scan.base)), [])
})

test('with no other version there is nothing to go back to, and the splat stays', { skip: process.platform === 'win32' }, async (t) => {
  const { server, scan, train } = await setUp(t)
  assert.equal((await train(10, { evalHoldout: false })).status, 'completed')
  const before = (await stat(join(server.scansDir, `${scan.base}.splat.ply`))).mtimeMs
  const none = await train(0, { useOther: true })
  assert.equal(none.status, 'failed')
  assert.match(none.error ?? '', /no other version/)
  assert.equal((await stat(join(server.scansDir, `${scan.base}.splat.ply`))).mtimeMs, before)
})
