/**
 * Depth in streamed keyframes, the server's half (server/keyframe_depth.ts and server/wp-a-keyframes.ts), against real
 * temporary directories: what a depth part must be to be kept, that one that is not is dropped with its reason and the
 * colour keyframe kept, that inflating cannot run past the grid, that depth counts against the session's byte budget,
 * and that every removal of a session removes its depth files.
 *
 * tests/unit/server/keyframe_routes.test.ts sends a depth part through the real server's route. The phone's half is
 * tests/unit/node/wp-keyframe-depth.test.ts.
 */
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import { checkKeyframeDepth, inflateDepth, type DepthDropReason, type DepthUpload } from '../../../server/keyframe_depth.ts'
import { countKeyframeLines, KEYFRAME_FILE_RE, writeKeyframe } from '../../../server/wp-a-keyframes.ts'
import { deleteScanSessions, deleteSessionDirectories, deleteStreamedSession, directoryBytes } from '../../../server/session_deletion.ts'
import { purgeExpiredKeyframeSessions } from '../../../server/keyframe_retention.ts'
import { KEYFRAME_DEPTH_MAX_PIXELS } from '../../../src/shared/keyframe-depth.ts'
import * as fs from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { makeTempDir, readBytes } from '../../../server/fs_util.ts'
import { test } from 'node:test'

const WIDTH = 12
const HEIGHT = 16
const GRID_BYTES = WIDTH * HEIGHT * 2
const SESSION = 'sess-11111111-1111-4111-8111-111111111111'

/** The samples of a grid, 1000 mm and up, little-endian. */
function samples(bytes = GRID_BYTES): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes)
  const view = new DataView(out.buffer)
  for (let i = 0; i < bytes / 2; i++) view.setUint16(i * 2, 1000 + (i % 7), true)
  return out
}

const deflated = (raw: Uint8Array) => new Uint8Array(deflateSync(raw))

const INTRINSICS = { fx: 1000, fy: 1000, cx: 480, cy: 640, width: 960, height: 1280 }

/** `depthMeta` as the phone writes it, with `change` applied. */
function depthMeta(change: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 1,
    width: WIDTH,
    height: HEIGHT,
    unit: 'millimetre',
    type: 'uint16le',
    encoding: 'deflate',
    invalid: 0,
    intrinsics: INTRINSICS,
    registration: 'color-frame',
    source: 'arkit',
    ...change,
  })
}

function upload(change: Record<string, unknown> = {}, bytes: Uint8Array = deflated(samples())): DepthUpload {
  return { part: new Blob([new Uint8Array(bytes)]), meta: depthMeta(change) }
}

async function reasonFor(depth: DepthUpload): Promise<DepthDropReason | 'kept' | 'none'> {
  const checked = await checkKeyframeDepth(depth)
  return checked === null ? 'none' : checked.ok ? 'kept' : checked.reason
}

// ── What a depth part must be ───────────────────────────────────────────────────

test('a deflated part and a raw part of the grid are kept, and read back sample for sample', async () => {
  for (const [encoding, bytes] of [['deflate', deflated(samples())], ['raw', samples()]] as const) {
    const checked = await checkKeyframeDepth(upload({ encoding }, bytes))
    assert(checked?.ok)
    assertEquals(checked.meta.encoding, encoding)
    assertEquals(checked.meta.intrinsics, INTRINSICS)
    assertEquals(new Uint8Array(await inflateDepth(checked.bytes, encoding, GRID_BYTES)), samples())
  }
})

test('an upload with neither depth field has no depth; one field without the other says which is missing', async () => {
  assertEquals(await checkKeyframeDepth(undefined), null)
  assertEquals(await reasonFor({ part: null, meta: null }), 'none')
  assertEquals(await reasonFor({ part: null, meta: depthMeta() }), 'missing-part')
  assertEquals(await reasonFor({ part: new Blob([deflated(samples())]), meta: null }), 'missing-metadata')
  assertEquals(await reasonFor({ part: 'text where a file belongs', meta: depthMeta() }), 'missing-part')
})

test('metadata that is not this format is refused with what is wrong with it', async () => {
  const cases: Array<[Record<string, unknown>, DepthDropReason]> = [
    [{ schema: 2 }, 'unsupported-schema'],
    [{ unit: 'metre' }, 'unsupported-format'],
    [{ type: 'float32le' }, 'unsupported-format'],
    [{ encoding: 'gzip' }, 'unsupported-format'],
    [{ invalid: 65535 }, 'unsupported-format'],
    [{ width: 0 }, 'bad-dimensions'],
    [{ width: 1.5 }, 'bad-dimensions'],
    [{ height: '16' }, 'bad-dimensions'],
    [{ width: 4097, height: 1 }, 'bad-dimensions'],
    [{ width: 2048, height: 2048 }, 'bad-dimensions'],
    [{ intrinsics: null }, 'bad-intrinsics'],
    [{ intrinsics: { ...INTRINSICS, fx: 0 } }, 'bad-intrinsics'],
    [{ intrinsics: { ...INTRINSICS, cx: null } }, 'bad-intrinsics'],
    [{ intrinsics: { ...INTRINSICS, width: -1 } }, 'bad-intrinsics'],
    [{ registration: 'certain' }, 'bad-metadata'],
  ]
  for (const [change, reason] of cases) assertEquals(await reasonFor(upload(change)), reason, JSON.stringify(change))
  for (const meta of ['{', '[]', 'null', JSON.stringify({ note: 'x'.repeat(5000) })]) {
    assertEquals(await reasonFor({ part: new Blob([samples()]), meta }), 'bad-metadata', meta.slice(0, 20))
  }
})

test('only the format\'s own fields are kept from the metadata, so a client cannot name a file', async () => {
  const checked = await checkKeyframeDepth(upload({ file: '../../../etc/passwd', bytes: 1, source: 'lidar-9000', extra: true }))
  assert(checked?.ok)
  assertEquals(
    Object.keys(checked.meta).sort(),
    ['encoding', 'height', 'intrinsics', 'invalid', 'registration', 'schema', 'type', 'unit', 'width'],
  )
})

test('the decompressed size must be the grid\'s: a short, long, truncated or foreign part is refused', async () => {
  assertEquals(await reasonFor(upload({}, deflated(samples(GRID_BYTES - 2)))), 'size-mismatch')
  assertEquals(await reasonFor(upload({}, deflated(samples(GRID_BYTES + 2)))), 'size-mismatch')
  assertEquals(await reasonFor(upload({ encoding: 'raw' }, samples(GRID_BYTES - 2))), 'size-mismatch')
  assertEquals(await reasonFor(upload({ encoding: 'raw' }, samples(GRID_BYTES + 2))), 'size-mismatch')
  assertEquals(await reasonFor(upload({}, new Uint8Array(0))), 'size-mismatch')
  assertEquals(await reasonFor(upload({}, new Uint8Array(GRID_BYTES + 2000))), 'size-mismatch', 'refused by its size alone')
  assertEquals(await reasonFor(upload({}, deflated(samples()).slice(0, 8))), 'bad-compression')
  assertEquals(await reasonFor(upload({}, samples(64))), 'bad-compression')
})

test('a decompression bomb stops at the grid\'s size and is refused', async () => {
  // 64 MiB of zeros in under 100 kB, claimed to be the largest map the format carries: small enough on the wire to pass
  // that grid's stored-size bound, and far past its 2 MiB once inflated. Claimed to be a small map, its size alone refuses it.
  const bomb = deflated(new Uint8Array(64 * 1024 * 1024))
  const side = Math.floor(Math.sqrt(KEYFRAME_DEPTH_MAX_PIXELS))
  assert(bomb.byteLength < side * side * 2, 'the stored bytes are no larger than a real map of the largest grid')
  assertEquals(await reasonFor(upload({ width: side, height: side }, bomb)), 'size-mismatch')
  assertEquals(await reasonFor(upload({}, bomb)), 'size-mismatch')
  await assertRejects(() => inflateDepth(bomb, 'deflate', GRID_BYTES), RangeError)
})

// ── Writing a session ───────────────────────────────────────────────────────────

interface Tree {
  scans: string
  sessions: string
  dir: string
}

async function withSession(run: (tree: Tree) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'keyframe-depth-' })
  const scans = `${root}/scans`
  const sessions = `${scans}/sessions`
  const dir = `${sessions}/${SESSION}`
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(`${dir}/session.json`, JSON.stringify({ sessionId: SESSION, startedAt: '2026-11-01T10:00:00.000Z' }))
  try {
    await run({ scans, sessions, dir })
  } finally {
    await fs.rm(root, { recursive: true }).catch(() => undefined)
  }
}

const MAX = 1_000_000

function write(dir: string, index: number, options: { depth?: DepthUpload; maxBytes?: number; jpeg?: number; meta?: Record<string, unknown> } = {}) {
  return writeKeyframe(dir, {
    name: `kf-${String(index).padStart(5, '0')}.jpg`,
    bytes: new Uint8Array(options.jpeg ?? 100).fill(index),
    meta: options.meta ?? { index },
    maxBytes: options.maxBytes ?? MAX,
    fileName: KEYFRAME_FILE_RE,
    ...(options.depth ? { depth: options.depth } : {}),
  })
}

async function records(dir: string): Promise<Array<Record<string, unknown>>> {
  return (await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
}

const names = async (dir: string) => (await fs.readdir(dir)).sort()

test('a depth part is written beside its JPEG and recorded on the frame\'s line', async () => {
  await withSession(async ({ dir }) => {
    const bytes = deflated(samples())
    assertEquals(await write(dir, 3, { depth: upload({}, bytes), meta: { index: 3, timestamp: 9 } }), 'written')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00003.depth', 'kf-00003.jpg', 'session.json'])
    assertEquals(await readBytes(`${dir}/kf-00003.depth`), bytes)
    const [line] = await records(dir)
    assertEquals(line!['depth'], { ...JSON.parse(depthMeta()), file: 'kf-00003.depth', bytes: bytes.byteLength })
    assertEquals([line!['index'], line!['timestamp'], line!['file'], line!['bytes']], [3, 9, 'kf-00003.jpg', 100])
    assertFalse('depthDropped' in line!)
  })
})

test('a frame with no depth is recorded as it always was, with no depth field and no depth file', async () => {
  await withSession(async ({ dir }) => {
    await write(dir, 0)
    await write(dir, 1, { depth: { part: null, meta: null } })
    for (const line of await records(dir)) assertEquals(Object.keys(line), ['index', 'file', 'bytes', 'receivedAt'])
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.jpg', 'kf-00001.jpg', 'session.json'])
  })
})

test('a bad depth part never loses the colour keyframe: the line says why it was dropped', async () => {
  await withSession(async ({ dir }) => {
    assertEquals(await write(dir, 0, { depth: upload({}, samples(64)) }), 'written')
    assertEquals(await write(dir, 1, { depth: upload({ schema: 99 }) }), 'written')
    // A client's own depth fields in `meta` are not the server's, and are not recorded.
    assertEquals(await write(dir, 2, { meta: { index: 2, depth: { file: '../x' }, depthDropped: 'no' } }), 'written')
    const lines = await records(dir)
    assertEquals(lines.map((line) => line['depthDropped']), ['bad-compression', 'unsupported-schema', undefined])
    for (const line of lines) assertFalse('depth' in line)
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.jpg', 'kf-00001.jpg', 'kf-00002.jpg', 'session.json'])
    assertEquals(await countKeyframeLines(dir), 3)
  })
})

// ── The budget ──────────────────────────────────────────────────────────────────

/** What the budget counts in a session: every file in it but session.json (its frames, depth files and keyframes.jsonl). */
async function counted(dir: string): Promise<number> {
  return await directoryBytes(dir) - (await fs.stat(`${dir}/session.json`)).size
}

/** The bytes a frame's meta adds to the budget as it is written. */
const metaBytes = (meta: Record<string, unknown>) => Buffer.byteLength(JSON.stringify(meta))

test('depth bytes count in the session budget: depth that does not fit is dropped, then the frame that does not is refused', async () => {
  await withSession(async ({ dir }) => {
    const raw = upload({ encoding: 'raw' }, samples())
    assertEquals(await write(dir, 0, { depth: raw }), 'written')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.depth', 'kf-00000.jpg', 'session.json'])
    // Room for frame 0 with its depth and its line plus one frame more without depth (100 bytes and its meta), with 50 to spare.
    const maxBytes = await counted(dir) + 100 + metaBytes({ index: 1 }) + 50
    assertEquals(await write(dir, 1, { depth: raw, maxBytes }), 'written')
    assertEquals((await records(dir))[1]!['depthDropped'], 'over-session-budget')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.depth', 'kf-00000.jpg', 'kf-00001.jpg', 'session.json'])
    // A third frame is over only because the depth already on disk counts: without its 384 bytes, it would fit.
    assert(await counted(dir) - GRID_BYTES + 100 + metaBytes({ index: 2 }) <= maxBytes)
    assertEquals(await write(dir, 2, { maxBytes }), 'over-budget')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.depth', 'kf-00000.jpg', 'kf-00001.jpg', 'session.json'])
  })
})

test('a retry of an index counts its depth once, and the line and the files follow the last write', async () => {
  await withSession(async ({ dir }) => {
    const raw = upload({ encoding: 'raw' }, samples())
    // Exactly one frame with its depth and its meta.
    const maxBytes = 100 + GRID_BYTES + metaBytes({ index: 0 })
    assertEquals(await write(dir, 0, { depth: raw, maxBytes }), 'written')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.depth', 'kf-00000.jpg', 'session.json'], 'the depth fits')
    assertEquals(await write(dir, 0, { depth: raw, maxBytes }), 'written', 'the same bytes replace themselves')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.depth', 'kf-00000.jpg', 'session.json'], 'its earlier line does not count, so the depth fits again')
    const first = await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8')
    assertEquals((await records(dir)).length, 1)
    // The same index without depth: the file goes, and so does what the line said of it.
    assertEquals(await write(dir, 0, { maxBytes }), 'written')
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.jpg', 'session.json'])
    assertEquals((await records(dir)).length, 1)
    assertFalse('depth' in (await records(dir))[0]!)
    // And with depth again, the line says so again.
    await write(dir, 0, { depth: raw, maxBytes })
    assertEquals(await countKeyframeLines(dir), 1)
    assertEquals((await records(dir))[0]!['depth'], JSON.parse(first)['depth'])
    // A retry whose depth is bad leaves no depth file behind to be taken for this frame's.
    await write(dir, 0, { depth: upload({ schema: 99 }), maxBytes })
    assertEquals(await names(dir), ['keyframes.jsonl', 'kf-00000.jpg', 'session.json'])
    assertEquals((await records(dir))[0]!['depthDropped'], 'unsupported-schema')
  })
})

// ── Withdrawal and deletion ─────────────────────────────────────────────────────

async function sessionWithDepth(dir: string): Promise<void> {
  await write(dir, 0, { depth: upload() })
  await write(dir, 1, { depth: upload() })
  assert((await names(dir)).includes('kf-00001.depth'))
}

async function gone(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return false
  } catch {
    return true
  }
}

test('"Delete frames this phone sent" (DELETE /sessions/:id) removes the depth files with the frames', async () => {
  await withSession(async ({ sessions, dir }) => {
    await sessionWithDepth(dir)
    const held = await directoryBytes(dir)
    const reply = await deleteStreamedSession(sessions, SESSION)
    assertEquals(reply.status, 200)
    assertEquals(reply.body['bytes'], held, 'the depth files are among the bytes removed')
    assert(await gone(`${dir}/kf-00000.depth`))
    assert(await gone(dir))
  })
})

test('deleting the scan, and clearing sessions, remove the depth files', async () => {
  await withSession(async ({ scans, sessions, dir }) => {
    await sessionWithDepth(dir)
    await fs.writeFile(`${scans}/1_room.glb`, new Uint8Array(8))
    await fs.writeFile(`${scans}/1_room.json`, JSON.stringify({ sessionId: SESSION }))
    const deletion = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '1_room.glb' })
    assertEquals(deletion.report.deleted, [SESSION])
    assert(await gone(dir))
  })
  await withSession(async ({ sessions, dir }) => {
    await sessionWithDepth(dir)
    assertEquals((await deleteSessionDirectories(sessions, [SESSION])).deleted, [SESSION])
    assert(await gone(dir))
  })
})

test('the retention purge removes the depth files with an expired session', async () => {
  await withSession(async ({ scans, sessions, dir }) => {
    await sessionWithDepth(dir)
    const report = await purgeExpiredKeyframeSessions({
      sessionsDir: sessions,
      scansDir: scans,
      retentionDays: 1,
      dryRun: false,
      now: Date.now() + 3 * 24 * 60 * 60 * 1000,
    })
    assertEquals(report.deleted, 1)
    assert(await gone(dir))
  })
})
