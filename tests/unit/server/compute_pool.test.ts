import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { rootCertificates } from 'node:tls'
import { poolMasks } from '../../../server/compute/masks.ts'
import { dispatch, localTrainer, readRoster } from '../../../server/compute/pool.ts'
import { preparePacket, receivePacket } from '../../../server/compute/transfer.ts'
import { noFileLinks } from '../../support/links.ts'

async function scratch(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'scan-compute-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function configure(t: TestContext, dir?: string) {
  const previous = process.env.SCAN_COMPUTE_DIR
  function set(value?: string) {
    if (value === undefined) delete process.env.SCAN_COMPUTE_DIR
    else process.env.SCAN_COMPUTE_DIR = value
  }
  set(dir)
  t.after(() => set(previous))
}

function wire(header: unknown, data = '') {
  const json = Buffer.from(JSON.stringify(header))
  const size = Buffer.alloc(4)
  size.writeUInt32BE(json.length)
  return Buffer.concat([size, json, Buffer.from(data)])
}

const frame = { name: 'kf-00001.jpg', size: 3 }
const input = { version: 1, stage: 'colmap', options: {}, files: [frame] }
const live = new AbortController().signal

for (const [stage, direction, names] of [
  ['masks', 'inputs', [frame.name, 'kf-00042.jpg']],
  ['masks', 'outputs', ['masks.json']],
  ['colmap', 'inputs', ['keyframes.jsonl', frame.name]],
  ['colmap', 'outputs', ['cameras.bin', 'images.bin', 'points3D.bin']],
  ['brush', 'inputs', ['transforms.json', 'sparse_pc.ply', 'images/' + frame.name]],
  ['brush', 'outputs', ['splat_20.ply']],
] as const) {
  test(`${stage} ${direction} preserve binary contents and byte counts across fragmented reads`, async (t) => {
    const root = await scratch(t)
    const sources = names.map((name, i) => ({ name, path: join(root, 'source-' + i) }))
    const payloads = sources.map((_, i) => Buffer.from([0, 255, i, 10]))
    await Promise.all(sources.map((s, i) => writeFile(s.path, payloads[i])))
    const options = { label: 'café', count: 20 }
    const packet = await preparePacket(stage, direction, options, sources)
    const stream = new PassThrough()
    const [raw] = await Promise.all([buffer(stream), packet.send(stream, live)])
    assert.equal(raw.length, packet.length)
    const fragments = Array.from(raw, (_, i) => raw.subarray(i, i + 1))
    const result = await receivePacket(Readable.from(fragments), root, stage, direction, live)
    assert.deepEqual(result.options, options)
    assert.deepEqual(result.files.map((f) => f.name), names)
    for (const [i, name] of names.entries()) assert.deepEqual(await readFile(join(root, name)), payloads[i])
  })
}

test('invalid headers, paths, counts and size budgets are refused before unpacking', async (t) => {
  const root = await scratch(t)
  const receive = (header: unknown) => receivePacket(Readable.from([wire(header)]), root, 'colmap', 'inputs', live)
  for (const patch of [{ version: 2 }, { stage: 'brush' }, { options: null }, { files: Array(2003).fill(frame) }]) {
    await assert.rejects(receive({ ...input, ...patch }), /Bad packet/)
  }
  for (const name of ['../kf-1.jpg', '/kf-1.jpg', 'images/kf-1.jpg', '..\\kf-1.jpg', 'kf-1.jpg\0', 'splat_1.ply']) {
    await assert.rejects(receive({ ...input, files: [frame, { name, size: 1 }] }), /Unexpected file/)
  }
  await assert.rejects(receive({ ...input, files: [frame, frame] }), /Unexpected file/)
  for (const size of [0, -1, 1.5, '10', 12_000_001]) {
    await assert.rejects(receive({ ...input, files: [{ ...frame, size }] }), /Invalid size/)
  }
  const files = Array.from({ length: 540 }, (_, i) => ({ name: `kf-${i}.jpg`, size: 12_000_000 }))
  await assert.rejects(receive({ ...input, files }), /Invalid size/)
  await assert.rejects(receive({ ...input, files: [] }), /No frames/)
  const brush = { ...input, stage: 'brush', files: [{ name: 'images/kf-1.jpg', size: 1 }] }
  await assert.rejects(receivePacket(Readable.from([wire(brush)]), root, 'brush', 'inputs', live), /Missing transforms/)
  const partial = { ...input, files: [{ name: 'cameras.bin', size: 1 }] }
  await assert.rejects(receivePacket(Readable.from([wire(partial)]), root, 'colmap', 'outputs', live), /Missing result/)
  assert.deepEqual(await readdir(root), [])
})

test('receiver rejects short prefix, header and payload, bad lengths and surplus data in either chunk', async (t) => {
  const raw = wire(input, 'abc')
  const receive = async (...chunks: Buffer[]) =>
    receivePacket(Readable.from(chunks), await scratch(t), 'colmap', 'inputs', live)
  for (const length of [3, 7, raw.length - 1]) await assert.rejects(receive(raw.subarray(0, length)), /Short transfer/)
  for (const byte of [0, 255]) await assert.rejects(receive(Buffer.alloc(4, byte)), /Invalid header size/)
  const extra = Buffer.from('!')
  await assert.rejects(receive(Buffer.concat([raw, extra])), /Unexpected trailing data/)
  await assert.rejects(receive(raw, extra), /Unexpected trailing data/)
})

test('sender rejects links', { skip: noFileLinks }, async (t) => {
  const path = join(await scratch(t), frame.name)
  await writeFile(path, 'original')
  await symlink(path, path + '.link')
  await assert.rejects(preparePacket('colmap', 'inputs', {}, [{ name: frame.name, path: path + '.link' }]), /Expected a file/)
})

test('sender rejects changed inputs, receiver never overwrites an existing destination', async (t) => {
  const root = await scratch(t)
  const path = join(root, frame.name)
  await writeFile(path, 'original')
  const packet = await preparePacket('colmap', 'inputs', {}, [{ name: frame.name, path }])
  await writeFile(path, 'changed')
  await assert.rejects(packet.send(new PassThrough(), live), /Input changed/)
  await assert.rejects(receivePacket(Readable.from([wire(input, 'abc')]), root, 'colmap', 'inputs', live), { code: 'EEXIST' })
  assert.equal(await readFile(path, 'utf8'), 'changed')
})

test('cancelled receive and dispatch cannot create files or trigger local fallback', async (t) => {
  const root = await scratch(t)
  configure(t, root)
  const stop = AbortSignal.abort()
  await assert.rejects(receivePacket(Readable.from([wire(input, 'abc')]), root, 'colmap', 'inputs', stop), { name: 'AbortError' })
  await assert.rejects(dispatch('colmap', {}, [], root, stop), { name: 'AbortError' })
  const stream = new PassThrough()
  const control = new AbortController()
  const stalled = receivePacket(stream, root, 'colmap', 'inputs', control.signal)
  control.abort()
  await assert.rejects(stalled, { name: 'AbortError' })
  assert.equal(stream.destroyed, true)
  assert.deepEqual(await readdir(root), [])
})

test('cancellation during packet preparation stops before inspecting further input files', async t => {
  const root = await scratch(t)
  const path = join(root, frame.name)
  await writeFile(path, 'abc')
  const control = new AbortController()
  const pending = preparePacket('colmap', 'inputs', {}, [
    { name: frame.name, path }, { name: 'kf-2.jpg', path: join(root, 'missing') },
  ], control.signal)
  control.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

const worker = { name: 'worker-1', ip: '100.64.0.1', stages: ['brush', 'colmap'] }
test('only distinct named workers in the Tailscale IPv4 range and supported stages enter the roster', () => {
  const last = { ...worker, name: 'worker-2', ip: '100.127.255.254' }
  assert.deepEqual(readRoster(JSON.stringify([worker, last])), [worker, last])
  for (const ip of ['100.63.255.255', '100.128.0.0', '100.64.0.256', '127.0.0.1', '10.0.0.1', '::1', 'host.invalid']) {
    assert.throws(() => readRoster(JSON.stringify([{ ...worker, ip }])), /Invalid worker/)
  }
  for (const patch of [{ name: '../worker' }, { stages: ['exec'] }, { name: worker.name }, { ip: worker.ip }]) {
    assert.throws(() => readRoster(JSON.stringify([worker, { ...last, ...patch }])), /Invalid worker/)
  }
  assert.throws(() => readRoster(JSON.stringify(Array(33).fill(worker))), /Invalid pool/)
})

test('dispatch probes readiness before sending, accepts a framed response and cools down a failed peer', async (t) => {
  const root = await scratch(t)
  configure(t, root)
  await mkdir(join(root, 'tls'))
  // The transport is fully in memory. Only the public root fixture needs to parse as an X.509 certificate.
  await writeFile(join(root, worker.name + '.crt'), rootCertificates[0])
  for (const name of ['peer.crt', 'peer.key']) await writeFile(join(root, 'tls', name), 'fixture')
  await writeFile(join(root, 'pool.json'), JSON.stringify([worker]))
  const calls: https.RequestOptions[] = []
  const sent: Buffer[] = []
  const result = { ...input, stage: 'brush', files: [{ name: 'splat_20.ply', size: 3 }] }
  let ready = false, fail = false
  let afterProbe: AbortController | undefined
  t.mock.method(https, 'request', (opts: https.RequestOptions, callback?: (res: Readable) => void) => {
    calls.push(opts)
    const req = new Writable({ write(chunk, _, done) { sent.push(chunk); done() } })
    req.once('finish', () => {
      if (callback) {
        callback(Object.assign(Readable.from([]), { statusCode: ready ? 204 : 503 }))
        afterProbe?.abort()
      } else req.emit('response', Object.assign(Readable.from([wire(result, 'ply')]), { statusCode: fail ? 500 : 200 }))
    })
    return req
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const sources = ['transforms.json', 'images/kf-1.jpg'].map((name) => ({ name, path: join(root, 'photo') }))
  await writeFile(sources[0].path, 'abc')
  const submit = () => dispatch('brush', { trainIters: 20 }, sources, root)
  assert.equal(await submit(), null)
  assert.deepEqual(calls.map((c) => c.path), ['/ready'])
  assert.equal(sent.length, 0)
  ready = true
  // A caller can leave after the probe succeeds but before dispatch resumes.
  // Nothing should open a new upload, nor should the healthy worker be penalized.
  afterProbe = new AbortController()
  await assert.rejects(dispatch('brush', {}, sources, root, afterProbe.signal), { name: 'AbortError' })
  assert.deepEqual(calls.map(c => c.path), ['/ready', '/ready'])
  assert.equal(sent.length, 0)
  afterProbe = undefined
  // A local packet error cannot penalize the peer or disable later jobs.
  assert.equal(await dispatch('brush', {}, [{ name: 'wrong.file', path: sources[0].path }], root), null)
  assert.equal(sent.length, 0)
  const logs = t.mock.method(console, 'log', () => {})
  const received = await submit()
  assert.deepEqual(received?.packet, result)
  assert.equal(logs.mock.callCount(), 0)
  received?.accepted()
  assert.equal(logs.mock.callCount(), 1)
  assert.ok(logs.mock.calls[0].arguments.join(' ').includes('brush served by ' + worker.name))
  assert.equal(await readFile(join(root, 'splat_20.ply'), 'utf8'), 'ply')
  assert.deepEqual(calls.map((c) => c.path), ['/ready', '/ready', '/ready', '/ready', '/brush'])
  assert.equal(calls[4].servername, worker.name + '.scan.internal')
  assert.equal(calls[4].rejectUnauthorized, true)
  assert.deepEqual(calls[4].headers, { 'Content-Type': 'application/octet-stream', 'Content-Length': Buffer.concat(sent).length })
  await rm(join(root, 'splat_20.ply'))
  fail = true
  assert.equal(await submit(), null)
  await assert.rejects(readFile(join(root, 'splat_20.ply')), { code: 'ENOENT' })
  assert.equal(await submit(), null)
  assert.equal(calls.length, 7)
})

test('unconfigured dispatch stays local and a configured single GPU serializes fallback after failure and cancellation', async (t) => {
  configure(t)
  assert.equal(await dispatch('brush', {}, [], ''), null)
  assert.equal(await localTrainer(async () => 'local'), 'local')
  await assert.rejects(dispatch('brush', {}, [], '', AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(localTrainer(async () => 'unexpected', AbortSignal.abort()), { name: 'AbortError' })
  process.env.SCAN_COMPUTE_DIR = await scratch(t)
  const gate = Promise.withResolvers<void>()
  const events: string[] = []
  const first = localTrainer(async () => { events.push('start'); await gate.promise; events.push('fail'); throw Error('trainer failed') })
  const control = new AbortController()
  const cancelled = localTrainer(async () => events.push('cancelled'), control.signal)
  const last = localTrainer(async () => events.push('finish'))
  await Promise.resolve()
  assert.deepEqual(events, ['start'])
  control.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.deepEqual(events, ['start'])
  gate.resolve()
  await Promise.all([assert.rejects(first, /trainer failed/), last])
  assert.deepEqual(events, ['start', 'fail', 'finish'])
})

test('masks require strict auth, coordinator opt-in, an eligible fixed model and no custom prompt', t => {
  const before = process.env.SCAN_MASK_POOL
  t.after(() => {
    if (before === undefined) delete process.env.SCAN_MASK_POOL
    else process.env.SCAN_MASK_POOL = before
  })
  process.env.SCAN_MASK_POOL = '1'
  const engine = 'room-crosscheck'
  configure(t, 'configured')
  assert.equal(poolMasks(false, engine, {}), false)
  for (const id of [engine, 'rf-detr-seg-small', 'eomt-small-coco']) {
    assert.equal(poolMasks(true, id, {}), true)
    assert.equal(poolMasks(true, id, { bioclip: true }), false)
    assert.equal(poolMasks(true, id, { prompt: 'private label' }), false)
  }
  for (const id of ['grounded-sam2', 'megadetector-sam2', 'not-a-model']) {
    assert.equal(poolMasks(true, id, {}), false)
  }
  delete process.env.SCAN_MASK_POOL
  assert.equal(poolMasks(true, engine, {}), false)
})

test('mask transfers are limited to sixteen photos and one bounded response', async t => {
  const root = await scratch(t)
  const send = (files: typeof frame[], direction: 'inputs' | 'outputs' = 'inputs') => receivePacket(
    Readable.from([wire({ ...input, stage: 'masks', files })]), root, 'masks', direction, live)
  for (const name of ['keyframes.jsonl', 'kf-1.depth', 'transforms.json', '../kf-01.jpg', 'masks.json']) {
    await assert.rejects(send([{ name, size: 1 }]), /Unexpected file/)
  }
  await assert.rejects(send(Array.from({ length: 17 }, (_, i) => ({ name: 'kf-' + i + '.jpg', size: 1 }))), /Too many/)
  await assert.rejects(send([{ name: 'masks.json', size: 32 * 1024 ** 2 + 1 }], 'outputs'), /Invalid size/)
  await assert.rejects(send([frame], 'outputs'), /Unexpected file/)
  assert.deepEqual(await readdir(root), [])
  configure(t, root)
  await writeFile(join(root, 'pool.json'), JSON.stringify([worker]))
  assert.equal(await dispatch('masks', {}, [], root), null)
  assert.deepEqual(readRoster(JSON.stringify([{ ...worker, stages: ['masks'] }]))[0].stages, ['masks'])
})

test('a new camera direction reaches the mask peer without labels, poses or session metadata', async t => {
  const { pooledMaskSample } = await import('../../../server/indoor_sampling.ts')
  const root = await scratch(t)
  const peer = join(root, 'peer')
  await mkdir(peer)
  const rows = Array.from({length:9}, (_,index) => ({
    file: 'kf-' + String(index).padStart(5,'0') + '.jpg', index, epoch:0, arRunId:'private-run',
    pose:{rotation:index===5?{x:0,y:1,z:0,w:0}:{x:0,y:0,z:0,w:1}},
    frameTags:index===7 ? [{label:'potted plant',confidence:0.42,bbox:[0,0,0.5,0.5]}] : [],
  }))
  await writeFile(join(root,'keyframes.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'))
  for (const row of rows) await writeFile(join(root,row.file),Buffer.from([255,216,row.index,255,217]))
  const selected = await pooledMaskSample(root,4,[],live)
  assert.deepEqual(selected.attention,{rare:1,weak:1,directions:1})
  const options = {engine:'rf-detr-seg-small',threshold:0.3}
  const packet = await preparePacket('masks','inputs',options,selected.frames.map(name=>({name,path:join(root,name)})))
  const stream = new PassThrough()
  const [raw] = await Promise.all([buffer(stream),packet.send(stream,live)])
  const result = await receivePacket(Readable.from([raw]),peer,'masks','inputs',live)
  assert.deepEqual(result.options,options)
  assert.deepEqual(result.files.map(f=>f.name), [0,5,7,8].map(i=>rows[i]!.file))
  assert.doesNotMatch(raw.toString(),/private-run|potted plant|pose|attention/)
})
