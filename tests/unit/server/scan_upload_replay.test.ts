/**
 * Repeated scan uploads (server/scan_upload_replay.ts): a retry of one stored upload gets the first reply and stores
 * nothing. The route itself is driven in scan_contract.test.ts.
 */
import { assert, assertEquals, assertRejects } from './assert.ts'
import {
  type ScanUploadReply,
  ScanUploadReplays,
  UPLOAD_KEY_MAX_CHARS,
  REPLAY_HASH_SLICE,
  UPLOAD_REPLAY_MAX_KEYS,
  UPLOAD_REPLAY_WINDOW_MS,
  uploadReplayKey,
  uploadReplayKeyInSlices,
} from '../../../server/scan_upload_replay.ts'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])

/** A store that counts its runs and answers a new filename each time. */
function counter() {
  let runs = 0
  return {
    get runs() {
      return runs
    },
    store: async (): Promise<ScanUploadReply> => {
      runs++
      return { filename: `${runs}_scan.glb`, size: GLB.byteLength, job: `job-${runs}` }
    },
  }
}

const always = async () => true

/** Stores through a claim as POST /upload-scan does: the reply is recorded, and the key released however it ends. */
async function run(
  replays: ScanUploadReplays,
  key: string | null,
  store: () => Promise<ScanUploadReply>,
  stillStored: (reply: ScanUploadReply) => Promise<boolean> = always,
  withoutCrops: string | null = null,
): Promise<{ reply: ScanUploadReply; replayed: boolean }> {
  const upload = await replays.claim(key, stillStored, withoutCrops)
  try {
    if (upload.replay) return { reply: upload.replay, replayed: true }
    const reply = await store()
    upload.stored(reply)
    return { reply, replayed: false }
  } finally {
    upload.release()
  }
}

test('a key is the header with a hash of the bytes: the same bytes give the same key, other bytes another', () => {
  const key = uploadReplayKey('sess-1:abc', GLB, '{"scanName":"a"}')
  assert(key)
  assertEquals(uploadReplayKey(' sess-1:abc ', GLB, '{"scanName":"a"}'), key, 'spaces around the header are not part of it')
  assert(uploadReplayKey('sess-1:abc', GLB, '{"scanName":"b"}') !== key, 'other metadata is another upload')
  assert(uploadReplayKey('sess-1:abc', GLB, null) !== key, 'no metadata is another upload')
  assert(uploadReplayKey('sess-1:abc', new Uint8Array([1, 2, 3]), '{"scanName":"a"}') !== key, 'another GLB is another upload')
  assert(uploadReplayKey('sess-2:abc', GLB, '{"scanName":"a"}') !== key)
})

test('a missing, empty, too long or unprintable key names nothing', () => {
  for (const header of [null, undefined, '', '   ', 'a b', 'tab\there', 'é', 'x'.repeat(UPLOAD_KEY_MAX_CHARS + 1)]) {
    assertEquals(uploadReplayKey(header, GLB, null), null, JSON.stringify(header))
  }
  assert(uploadReplayKey('x'.repeat(UPLOAD_KEY_MAX_CHARS), GLB, null))
})

test('hashed in slices, a key is the one hashed whole: a string is never cut inside a surrogate pair', async () => {
  const file = new Uint8Array(randomBytes(1000))
  const crops = new Map([['b', new Uint8Array([1, 2, 3])], ['a', new Uint8Array(300).fill(7)]])
  // A pair cut in two would hash as two U+FFFD. A lone half is U+FFFD wherever the cut falls.
  const texts = ['', '{"scanName":"a"}', '😀😀a😀', '\uD800x\uD83D\uDE00\uDC00\uD83D', 'é€😀'.repeat(50)]
  for (const metadata of [null, ...texts]) {
    for (const room of [null, texts[2]!, texts[3]!]) {
      const whole = uploadReplayKey('sess-1:abc', file, metadata, room, 'owner', crops, true)
      assert(whole)
      for (const size of [1, 2, 3, 5, 64, REPLAY_HASH_SLICE]) {
        assertEquals(await uploadReplayKeyInSlices('sess-1:abc', file, metadata, room, 'owner', crops, true, size), whole, `${JSON.stringify([metadata, room])} in slices of ${size}`)
      }
    }
  }
  assertEquals(await uploadReplayKeyInSlices('a b', file, null), null, 'a header that names no key names none in slices either')
})

test('hashed in slices, other requests are let in between the slices', async () => {
  const file = new Uint8Array(4 * REPLAY_HASH_SLICE)
  let hashing = true
  let turns = 0
  const turn = () => {
    if (!hashing) return
    turns++
    setImmediate(turn)
  }
  setImmediate(turn)
  const key = await uploadReplayKeyInSlices('sess-1:abc', file, null)
  hashing = false
  assertEquals(key, uploadReplayKey('sess-1:abc', file, null))
  assert(turns >= 3, `other work ran ${turns} times while four slices were hashed`)
})

test('a repeat of a stored upload gets its reply, and the upload is stored once', async () => {
  const replays = new ScanUploadReplays()
  const uploads = counter()
  const key = uploadReplayKey('sess-1:abc', GLB, null)
  const first = await run(replays, key, uploads.store)
  const again = await run(replays, key, uploads.store)
  assertEquals(first, { reply: { filename: '1_scan.glb', size: GLB.byteLength, job: 'job-1' }, replayed: false })
  assertEquals(again, { reply: first.reply, replayed: true })
  assertEquals(uploads.runs, 1)
})

test('without a key every upload is stored', async () => {
  const replays = new ScanUploadReplays()
  const uploads = counter()
  await run(replays, null, uploads.store)
  const second = await run(replays, null, uploads.store)
  assertEquals([second.replayed, uploads.runs, replays.size], [false, 2, 0])
})

test('a repeat that comes while the first is being stored waits for it, and gets its reply', async () => {
  const replays = new ScanUploadReplays()
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let runs = 0
  const slow = async (): Promise<ScanUploadReply> => {
    runs++
    await held
    return { filename: '1_scan.glb', size: 8, job: 'job-1' }
  }
  const key = 'sess-1:abc\nhash'
  const first = run(replays, key, slow)
  const second = run(replays, key, slow)
  release()
  const [a, b] = await Promise.all([first, second])
  assertEquals([a.replayed, b.replayed, b.reply.filename, runs], [false, true, '1_scan.glb', 1])
})

test('a failed upload is forgotten, so its retry is stored', async () => {
  const replays = new ScanUploadReplays()
  const key = 'sess-1:abc\nhash'
  await assertRejects(() => run(replays, key, () => Promise.reject(new Error('disk full'))))
  assertEquals(replays.size, 0)
  const uploads = counter()
  assertEquals((await run(replays, key, uploads.store)).replayed, false)
  assertEquals(uploads.runs, 1)
})

test('a repeat that waited on an upload that then failed stores it itself', async () => {
  const replays = new ScanUploadReplays()
  let fail!: () => void
  const failing = new Promise<never>((_, reject) => { fail = () => reject(new Error('disk full')) })
  const key = 'sess-1:abc\nhash'
  const first = run(replays, key, () => failing)
  const uploads = counter()
  const second = run(replays, key, uploads.store)
  fail()
  await assertRejects(() => first)
  assertEquals((await second).replayed, false)
  assertEquals(uploads.runs, 1)
})

test('a repeat without the photos is the upload that came with them, being stored or stored; one with other photos is not', async () => {
  const replays = new ScanUploadReplays()
  const uploads = counter()
  const photos = (byte: number) => new Map([['obj-1', new Uint8Array([byte])]])
  const keyWith = (crops: Map<string, Uint8Array>) => uploadReplayKey('sess-1:abc', GLB, '{"scanName":"a"}', null, null, crops)
  const bare = keyWith(new Map())
  const [first, during] = await Promise.all([
    run(replays, keyWith(photos(1)), uploads.store, always, bare),
    run(replays, bare, uploads.store),
  ])
  assertEquals([first.replayed, during.replayed, during.reply.filename, uploads.runs], [false, true, '1_scan.glb', 1])
  assertEquals((await run(replays, bare, uploads.store)).reply.filename, '1_scan.glb')
  assertEquals((await run(replays, keyWith(photos(2)), uploads.store, always, bare)).reply.filename, '2_scan.glb', 'other photos: a new upload')
  assertEquals((await run(replays, bare, uploads.store)).reply.filename, '1_scan.glb', 'still the first\'s')
  await replays.forget('1_scan.glb')
  assertEquals((await run(replays, bare, uploads.store)).replayed, false, 'a deleted scan is forgotten under both')
})

test('an upload with photos that failed is forgotten under both its keys', async () => {
  const replays = new ScanUploadReplays()
  await assertRejects(() => run(replays, 'with', () => Promise.reject(new Error('disk full')), always, 'without'))
  assertEquals(replays.size, 0)
})

test('an upload whose scan was deleted since is stored again', async () => {
  const replays = new ScanUploadReplays()
  const uploads = counter()
  const key = 'sess-1:abc\nhash'
  await run(replays, key, uploads.store)
  const again = await run(replays, key, uploads.store, async (reply) => reply.filename !== '1_scan.glb')
  assertEquals([again.replayed, again.reply.filename, uploads.runs], [false, '2_scan.glb', 2])
})

test('a reply answers repeats for the window, and not after it', async () => {
  let now = 1_000_000
  const replays = new ScanUploadReplays({ now: () => now })
  const uploads = counter()
  const key = 'sess-1:abc\nhash'
  await run(replays, key, uploads.store)
  now += UPLOAD_REPLAY_WINDOW_MS
  assertEquals((await run(replays, key, uploads.store)).replayed, true, 'at the end of the window')
  now += 1
  assertEquals((await run(replays, key, uploads.store)).replayed, false, 'after it')
  assertEquals(uploads.runs, 2)
})

test('past maxKeys the oldest reply is forgotten first', async () => {
  let now = 0
  const replays = new ScanUploadReplays({ maxKeys: 2, now: () => ++now })
  const uploads = counter()
  for (const key of ['a', 'b', 'c']) await run(replays, key, uploads.store)
  assertEquals(replays.size, 2)
  assertEquals((await run(replays, 'c', uploads.store)).replayed, true)
  assertEquals((await run(replays, 'a', uploads.store)).replayed, false, 'the oldest went')
})

test('a claim holds its key until it is stored or released, and a release after stored changes nothing', async () => {
  const replays = new ScanUploadReplays()
  const key = 'sess-1:abc\nhash'
  const first = await replays.claim(key, always)
  assertEquals([first.replay, replays.size], [null, 1])
  first.release()
  assertEquals(replays.size, 0, 'released before its reply: forgotten')
  const second = await replays.claim(key, always)
  second.stored({ filename: '1_scan.glb', size: 8, job: 'job-1' })
  second.release()
  assertEquals((await replays.claim(key, always)).replay?.filename, '1_scan.glb')
  const unnamed = await replays.claim(null, always)
  assertEquals([unnamed.replay, replays.size], [null, 1], 'no key holds nothing')
})

test('the README says the keys are kept across a restart, where the server keeps them', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  const row = readme.split('\n').find((line) => line.startsWith('| `POST` | `/upload-scan` |'))
  assert(row, 'the README no longer has the /upload-scan row in the shape this test reads')
  assert(!/restart forgets/i.test(row), 'a repeat after a restart gets the first reply: the keys are kept in scans/.upload-replays')
  assert(row.includes('`scans/.upload-replays`'), 'the row names the file the keys are kept in')
  assert(row.includes(String(UPLOAD_REPLAY_MAX_KEYS)), 'the row gives the number of keys kept')
})
