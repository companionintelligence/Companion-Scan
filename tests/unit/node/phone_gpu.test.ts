import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { trainedFixture } from '../../support/trained-room.ts'
import { pairAddress, roomSegments, runPhoneRoom } from '../../../src/capture/phone-gpu.ts'
import { roomArchive } from '../../../src/capture/room-archive.ts'
import type { CaptureRecord } from '../../../src/scene/store.ts'
import { angleAdvice } from '../../../src/viewer/proposal/trained-report.ts'

const origin = 'https://my-gpu.test:8843'
const key = 'ab_Z-'.repeat(8) + 'ABC'
const pair = pairAddress(origin + '#' + key)!
const signal = () => new AbortController().signal
const current = () => true
const digest = async (b: Blob) => createHash('sha256').update(new Uint8Array(await b.arrayBuffer())).digest('hex')
function frame(index: number, room = 1, epoch = 1, arRunId = 'run') {
  return {
    captureIndex: index, arRunId, timestamp: index * 100, checkpoint: { room, epoch, wholeHome: true },
    pose: { position: { x: index, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    blob: new Blob([new Uint8Array([255,216,255,index,255,217])]),
  } as CaptureRecord
}
const source = { rows: Array.from({ length: 18 }, (_, i) => frame(i)), available: async () => true }

test('pairing text accepts one explicit origin and an opaque one-room key', () => {
  assert.deepEqual(pair, { origin, key })
  assert(pairAddress('http://127.0.0.1:8765#' + key))
  for (const host of ['http://192.168.1.10', 'https://site/x', 'https://a?b', 'https://foo@bar',
    'http://localhost.evil', 'https://a:87656', 'https://127.0.1', 'file:///foo', 'https://a%2eb']) {
    assert.equal(pairAddress(host + '#' + key), null)
  }
  assert.equal(pairAddress(origin + '#' + key.slice(1)), null)
})

test('walks never pool unrelated rooms, tracking epochs, lost or unretained photos', () => {
  const missing = frame(31)
  missing.blob = null
  const groups = roomSegments([frame(21,1,1,'new'), frame(20,1,2), frame(19,2), missing, ...source.rows])
  assert.deepEqual(groups.map(g => [g.rows.length, g.usable]), [[18,true],[1,false],[1,false],[1,false]])
  assert(!roomSegments(Array.from({length:481}, (_,i) => frame(i)))[0].usable)
})

test('the ZIP has stable bytes across wall-clock changes and input ordering', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-01T01:00:00Z') })
  const a = await roomArchive(source.rows, current)
  t.mock.timers.tick(86400000)
  const b = await roomArchive(source.rows.toReversed(), current)
  assert.equal(await digest(a), await digest(b))
})

test('lost upload acknowledgement resumes by reading only, matching bytes and wide camera guidance', async t => {
  const fixture = trainedFixture()
  const angles = { fieldDegrees: 90, minimumPhotos: 2, samples: 9216, supported: 2000, thinBands: ['left'] }
  let hash = ''
  const methods: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer ' + key)
    assert(!url.includes(key))
    assert(url.startsWith(origin + '/v1/room'))
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    methods.push(init.method!)
    if (init.method === 'POST') {
      hash = await digest(init.body as Blob)
      assert.equal(headers.get('X-Scan-SHA256'), hash)
      throw new TypeError('disconnect')
    }
    if (url.endsWith('room.ply')) return new Response(new Uint8Array(fixture.ply))
    if (url.endsWith('.json')) return Response.json({ ...fixture.report, wideView: angles })
    return Response.json(hash ? { state: 'ready', sha256: hash } : { state: 'idle' })
  })
  const run = () => runPhoneRoom(pair, source, signal(), current, () => {})
  const opened = await run()
  assert.match(angleAdvice(opened), /left/)
  assert.deepEqual(methods, ['GET','POST','GET','GET','GET'])
  await run()
  assert.equal(methods.filter(m => m === 'POST').length, 1)
  angles.thinBands = ['unexpected']
  await assert.rejects(run())
})

test('check access again immediately before POST and reject reuse, wrong payloads and stale results', async t => {
  let calls = 0, state = 'idle', valid = true
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(init.method, 'GET')
    calls++
    if (state === 'stale') valid = false
    if (state === 'overflow') return new Response(' '.repeat(16385))
    return Response.json({ state, sha256: 'a'.repeat(64) })
  })
  const run = (available: () => Promise<boolean>) =>
    runPhoneRoom(pair, { ...source, available }, signal(), () => valid, () => {})
  for (state of ['idle','ready','unexpected','overflow','stale']) {
    let checks = 0
    await assert.rejects(run(async () => ++checks === 1))
  }
  assert.equal(calls, 5)
})
