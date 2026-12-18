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
import { dispatch, localTrainer, readRoster } from '../../../server/compute/pool.ts'
import { preparePacket, receivePacket } from '../../../server/compute/transfer.ts'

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

test('sender rejects links and changed inputs, receiver never overwrites an existing destination', async (t) => {
  const root = await scratch(t)
  const path = join(root, frame.name)
  await writeFile(path, 'original')
  await symlink(path, path + '.link')
  const prepare = (file: string) => preparePacket('colmap', 'inputs', {}, [{ name: frame.name, path: file }])
  await assert.rejects(prepare(path + '.link'), /Expected a file/)
  const packet = await prepare(path)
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
  t.mock.method(https, 'request', (opts: https.RequestOptions, callback?: (res: Readable) => void) => {
    calls.push(opts)
    const req = new Writable({ write(chunk, _, done) { sent.push(chunk); done() } })
    req.once('finish', () => {
      if (callback) callback(Object.assign(Readable.from([]), { statusCode: ready ? 204 : 503 }))
      else req.emit('response', Object.assign(Readable.from([wire(result, 'ply')]), { statusCode: fail ? 500 : 200 }))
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
  const logs = t.mock.method(console, 'log', () => {})
  const received = await submit()
  assert.deepEqual(received?.packet, result)
  assert.equal(logs.mock.callCount(), 0)
  received?.accepted()
  assert.equal(logs.mock.callCount(), 1)
  assert.ok(logs.mock.calls[0].arguments.join(' ').includes('brush served by ' + worker.name))
  assert.equal(await readFile(join(root, 'splat_20.ply'), 'utf8'), 'ply')
  assert.deepEqual(calls.map((c) => c.path), ['/ready', '/ready', '/brush'])
  assert.equal(calls[2].servername, worker.name + '.scan.internal')
  assert.equal(calls[2].rejectUnauthorized, true)
  assert.deepEqual(calls[2].headers, { 'Content-Type': 'application/octet-stream', 'Content-Length': Buffer.concat(sent).length })
  await rm(join(root, 'splat_20.ply'))
  fail = true
  assert.equal(await submit(), null)
  await assert.rejects(readFile(join(root, 'splat_20.ply')), { code: 'ENOENT' })
  assert.equal(await submit(), null)
  assert.equal(calls.length, 5)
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
