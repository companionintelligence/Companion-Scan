/**
 * A detection's photo crop as a file beside its scan (wave 25, ticket 0008): server/scan_crops.ts reads the crops of an
 * upload and points the GLB at them under the name the scan is stored as, server/world/scan_store.ts writes them before
 * the scan appears, `/upload-scan` and `GET /scans/<stem>.crops/<objectId>.jpg` carry them, and a scan's deletion takes
 * them with it. src/shared/scan-crops.ts is the naming all three sides read.
 *
 * Run: node --test tests/unit/server/scan_crops.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { cropsOfForm, glbWithCropsAt, MAX_CROP_BYTES } from '../../../server/scan_crops.ts'
import { storeUploadedScan } from '../../../server/world/scan_store.ts'
import { MAX_CHECKED_METADATA_CHARS } from '../../../server/world/patch_validate.ts'
import { cropPathOf, cropReference, cropReferenceId, isCropFileName } from '../../../src/shared/scan-crops.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'

/** A JPEG's first bytes, then `fill`: enough for the server, which checks the signature and nothing else. */
const jpeg = (fill: number, length = 64) => Uint8Array.from({ length }, (_, i) => (i === 0 ? 0xff : i === 1 ? 0xd8 : i === 2 ? 0xff : fill))

/** A GLB of `nodes` (their extras as given) and a binary chunk of `bin`, as GLTFExporter lays it out. */
function glbOf(nodes: Array<Record<string, unknown>>, bin = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])): Uint8Array {
  let json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, nodes, buffers: [{ byteLength: bin.length }] }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  json = padded
  const out = new Uint8Array(12 + 8 + json.length + 8 + bin.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, out.length, true)
  view.setUint32(12, json.length, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.set(json, 20)
  view.setUint32(20 + json.length, bin.length, true)
  view.setUint32(24 + json.length, 0x004e4942, true)
  out.set(bin, 28 + json.length)
  return out
}

function nodesOf(glb: Uint8Array): Array<{ name?: string; extras?: Record<string, unknown> }> {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  assertEquals(view.getUint32(8, true), glb.length, 'the header says the file\'s length')
  const length = view.getUint32(12, true)
  assertEquals(length % 4, 0, 'the JSON chunk keeps its 4-byte alignment')
  return (JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as { nodes: Array<{ name?: string; extras?: Record<string, unknown> }> }).nodes
}

function binOf(glb: Uint8Array): Uint8Array {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  const at = 20 + view.getUint32(12, true)
  return glb.subarray(at + 8, at + 8 + view.getUint32(at, true))
}

test('the names: a reference is `<stem>.crops/<objectId>.jpg` under a safe stem, and only such a reference is ever fetched', () => {
  assertEquals(cropReference('room-scan-2026-12-08T10-00-00.glb', 'chair_001'), 'room-scan-2026-12-08T10-00-00.crops/chair_001.jpg')
  assertEquals(cropReference('my scan (2).glb', 'lamp_002'), 'my_scan__2_.crops/lamp_002.jpg')
  assertEquals(cropReferenceId('1796_room.crops/chair_001.jpg'), 'chair_001')
  assertEquals(cropPathOf('1796_room.crops/chair_001.jpg'), '/scans/1796_room.crops/chair_001.jpg')
  for (const bad of [
    'https://elsewhere.example/chair.jpg', '/scans/x.crops/chair_001.jpg', '../x.crops/chair_001.jpg', 'x.crops/../chair_001.jpg',
    '.crops/chair_001.jpg', '.hidden.crops/chair_001.jpg', 'x.crops/chair 001.jpg', 'x.crops/chair_001.png', 'data:image/jpeg;base64,AA', 7, null,
  ]) {
    assertEquals(cropPathOf(bad), null, `${JSON.stringify(bad)} is not fetched`)
  }
  assert(isCropFileName('chair_001.jpg'))
  for (const bad of ['chair_001.png', '.jpg', '../a.jpg', 'a b.jpg', `${'a'.repeat(97)}.jpg`]) assertEquals(isCropFileName(bad), false, bad)
})

test('cropsOfForm keeps each JPEG crop by its objectId, and leaves out anything else without refusing the scan', async () => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(4)]), 'scan.glb')
  form.append('crop:chair_001', new Blob([jpeg(1)], { type: 'image/jpeg' }), 'chair_001.jpg')
  form.append('crop:lamp_002', new Blob([jpeg(2)], { type: 'image/jpeg' }), 'lamp_002.jpg')
  form.append('crop:not-a-jpeg', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]), 'x.png')
  form.append('crop:../escape', new Blob([jpeg(3)]), 'x.jpg')
  form.append('crop:as-text', 'data:image/jpeg;base64,AA')
  form.append('crop:huge', new Blob([jpeg(4, MAX_CROP_BYTES + 1)]), 'huge.jpg')
  form.append('crop:chair_001', new Blob([jpeg(9)]), 'again.jpg')
  const { crops, refused } = await cropsOfForm(form)
  assertEquals([...crops.keys()], ['chair_001', 'lamp_002'])
  assertEquals(crops.get('chair_001')![3], 1, 'the first of two parts with one name is the one kept')
  assertEquals(refused.length, 5)
  for (const why of ['not a JPEG', 'not an objectId', 'not a file', `over ${MAX_CROP_BYTES} bytes`, 'sent twice']) {
    assert(refused.some((line) => line.includes(why)), `${why} is said`)
  }
})

test('glbWithCropsAt points each reference at the stored scan\'s crops, takes out one with no crop, and keeps every other byte', () => {
  const bin = Uint8Array.from({ length: 40 }, (_, i) => i * 3)
  const sent = glbOf([
    { name: 'chair_001', extras: { label: 'chair', thumbnailUrl: 'room-scan-2026.crops/chair_001.jpg' } },
    { name: 'lamp_002', extras: { label: 'lamp', thumbnailUrl: 'room-scan-2026.crops/lamp_002.jpg' } },
    { name: 'old', extras: { label: 'mug', thumbnailDataUrl: 'data:image/jpeg;base64,AA' } },
    { name: 'room' },
  ], bin)
  const stored = glbWithCropsAt(sent, '1796780829321_room-scan-2026-1a2b3c4d.glb', new Set(['chair_001']))
  const nodes = nodesOf(stored)
  assertEquals(nodes[0]!.extras, { label: 'chair', thumbnailUrl: '1796780829321_room-scan-2026-1a2b3c4d.crops/chair_001.jpg' })
  assertEquals(nodes[1]!.extras, { label: 'lamp' }, 'a crop that did not arrive is not referenced')
  assertEquals(nodes[2]!.extras, { label: 'mug', thumbnailDataUrl: 'data:image/jpeg;base64,AA' }, 'an old data URL is left alone')
  assertEquals([...binOf(stored)], [...bin])

  // Nothing to change: the same bytes, not a copy.
  const plain = glbOf([{ name: 'room' }])
  assert(glbWithCropsAt(plain, 'x.glb', new Set(['chair_001'])) === plain)
  const already = glbWithCropsAt(stored, '1796780829321_room-scan-2026-1a2b3c4d.glb', new Set(['chair_001']))
  assert(already === stored, 'a reference already at the stored name is kept as it is')
  const notGlb = new Uint8Array(600).fill(7)
  assert(glbWithCropsAt(notGlb, 'x.glb', new Set(['chair_001'])) === notGlb)
})

/** What `run` returns, and how many times JSON.parse was called while it ran. */
function parsesDuring<T>(run: () => T): { value: T; parses: number } {
  const parse = JSON.parse
  let parses = 0
  JSON.parse = ((text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) => {
    parses++
    return parse(text, reviver)
  }) as typeof JSON.parse
  try {
    return { value: run(), parses }
  } finally {
    JSON.parse = parse
  }
}

test('glbWithCropsAt does not parse a JSON chunk longer than the upload metadata bound: the GLB is kept as sent, and a chunk at the bound is read', () => {
  const nodes = (pad: number) => [
    { name: 'chair_001', extras: { label: 'chair', thumbnailUrl: 'room-scan.crops/chair_001.jpg' } },
    { name: 'pad', extras: { pad: 'x'.repeat(pad) } },
  ]
  // The JSON glbOf writes with an empty pad, so a pad of n makes the chunk this plus n bytes, before its 4-byte padding.
  const empty = JSON.stringify({ asset: { version: '2.0' }, nodes: nodes(0), buffers: [{ byteLength: 8 }] }).length
  const chunkLength = (glb: Uint8Array) => new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true)

  const over = glbOf(nodes(MAX_CHECKED_METADATA_CHARS - empty + 1))
  assert(chunkLength(over) > MAX_CHECKED_METADATA_CHARS)
  const kept = parsesDuring(() => glbWithCropsAt(over, 'stored.glb', new Set()))
  assertEquals(kept.parses, 0, 'a chunk over the bound is not parsed')
  assert(kept.value === over, 'the same bytes come back')

  const at = glbOf(nodes(MAX_CHECKED_METADATA_CHARS - empty))
  assertEquals(chunkLength(at), MAX_CHECKED_METADATA_CHARS)
  const read = parsesDuring(() => glbWithCropsAt(at, 'stored.glb', new Set(['chair_001'])))
  assertEquals(read.parses, 1)
  assertEquals(nodesOf(read.value)[0]!.extras!['thumbnailUrl'], 'stored.crops/chair_001.jpg', 'a chunk at the bound is read and rewritten')
})

test('storeUploadedScan writes the crops beside the scan before it appears, and takes them back if the scan never does', async () => {
  const dir = await makeTempDir({ prefix: 'scan-crops-' })
  try {
    const crops = new Map([['chair_001', jpeg(5)]])
    let named = ''
    const filename = await storeUploadedScan({
      dir, ts: 77, safeName: 'room.glb', sidecar: null, crops,
      bytes: (stored) => { named = stored; return glbOf([]) },
      observe: async (step) => {
        if (step !== 'sidecar-written') return
        // The crops are there while the scan is still a .part: a reader that finds the .glb finds its crops too.
        assertEquals(await fs.readdir(`${dir}/77_room.crops`), ['chair_001.jpg'])
        assertEquals((await fs.readdir(dir)).includes('77_room.glb'), false)
      },
    })
    assertEquals(filename, '77_room.glb')
    assertEquals(named, '77_room.glb', 'the bytes are made for the name the scan is stored under')
    assertEquals([...await fs.readFile(`${dir}/77_room.crops/chair_001.jpg`)], [...jpeg(5)])

    await storeUploadedScan({
      dir, ts: 78, safeName: 'cut.glb', sidecar: '{}', crops, bytes: glbOf([]),
      observe: (step) => { if (step === 'sidecar-written') throw new Error('cut short') },
    }).then(() => { throw new Error('the store should have failed') }, (error: Error) => assertEquals(error.message, 'cut short'))
    assertEquals((await fs.readdir(dir)).filter((name) => name.startsWith('78_')), [], 'nothing of the failed upload is left, crops neither')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

async function untilJobsSettle(server: RunningServer): Promise<void> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
    if (jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`the jobs did not settle\n${server.log()}`)
}

test('/upload-scan stores the crops it is sent, the GLB names them, GET serves them, and deleting the scan (or every scan) takes them', async () => {
  const server = await startServer()
  try {
    const form = new FormData()
    const sent = glbOf([
      { name: 'chair_001', extras: { label: 'chair', thumbnailUrl: 'room-scan.crops/chair_001.jpg' } },
      { name: 'lamp_002', extras: { label: 'lamp', thumbnailUrl: 'room-scan.crops/lamp_002.jpg' } },
    ])
    form.append('file', new Blob([sent as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), 'room-scan.glb')
    form.append('metadata', JSON.stringify({ sessionId: null, detections: [] }))
    form.append('crop:chair_001', new Blob([jpeg(6)], { type: 'image/jpeg' }), 'chair_001.jpg')
    form.append('crop:lamp_002', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), 'lamp_002.jpg')
    const reply = await server.request('POST', '/upload-scan', { body: form })
    assertEquals(reply.status, 200, reply.text)
    const filename = reply.json<{ filename: string }>().filename
    const stem = filename.replace(/\.glb$/, '')

    const stored = new Uint8Array(await fs.readFile(`${server.scansDir}/${filename}`))
    const [chair, lamp] = nodesOf(stored)
    assertEquals(chair!.extras!['thumbnailUrl'], `${stem}.crops/chair_001.jpg`)
    assertEquals(lamp!.extras!['thumbnailUrl'], undefined, 'the lamp\'s crop was not a JPEG, so nothing names it')
    assertEquals(await fs.readdir(`${server.scansDir}/${stem}.crops`), ['chair_001.jpg'])

    const crop = await server.get(`/scans/${stem}.crops/chair_001.jpg`)
    assertEquals(crop.status, 200)
    assertEquals(crop.headers.get('content-type'), 'image/jpeg')
    assertEquals([...crop.body], [...jpeg(6)])
    assertEquals((await server.get(`/scans/${stem}.crops/lamp_002.jpg`)).status, 404)
    assertEquals((await server.get(`/scans/${stem}.crops/chair_001.png`)).status, 400)
    assertEquals((await server.get(`/scans/${stem}.crops/..%2F${filename}`)).status, 400)
    // GET /scans lists the scan, not its crops folder.
    assertEquals((await server.get('/scans')).json<Array<{ filename: string }>>().map((entry) => entry.filename), [filename])

    await untilJobsSettle(server)
    const deleted = await server.request('DELETE', `/scans/${encodeURIComponent(filename)}`)
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)
    assertEquals((await fs.readdir(server.scansDir)).filter((name) => name.startsWith(stem)), [], 'the crops went with the scan')

    // Deleting every scan takes every crops folder too: they are cut from the camera frames.
    const again = new FormData()
    again.append('file', new Blob([sent as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), 'room-scan.glb')
    again.append('crop:chair_001', new Blob([jpeg(7)], { type: 'image/jpeg' }), 'chair_001.jpg')
    assertEquals((await server.request('POST', '/upload-scan', { body: again })).status, 200)
    assert((await fs.readdir(server.scansDir)).some((name) => name.endsWith('.crops')))
    await untilJobsSettle(server)
    const all = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(all.status, 200, `${all.text}\n${server.log()}`)
    assertEquals((await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.crops')), [])
  } finally {
    await server.stop()
  }
})
