/**
 * A keyframe's meta, against real temporary directories (server/wp-a-keyframes.ts). One over KEYFRAME_META_MAX_BYTES is
 * refused and nothing of its frame is written. The metas the clients send are kept. The meta counts against the session's
 * byte budget as it is written and once it is on disk in keyframes.jsonl, but a retry's earlier line does not.
 *
 * tests/unit/server/keyframe_routes.test.ts holds what POST /sessions/:id/keyframes answers for a meta over the cap.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { KEYFRAME_FILE_RE, KEYFRAME_META_MAX_BYTES, writeKeyframe } from '../../../server/wp-a-keyframes.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { depthDescriptor, png16 } from './png16.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const FRAME_BYTES = 100

async function withSessionDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'keyframe-meta-' })
  try {
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function write(dir: string, index: number, meta: Record<string, unknown>, maxBytes = 1 << 30) {
  return writeKeyframe(dir, {
    name: `kf-${String(index).padStart(5, '0')}.jpg`,
    bytes: new Uint8Array(FRAME_BYTES).fill(index + 1),
    meta,
    maxBytes,
    fileName: KEYFRAME_FILE_RE,
  })
}

const bytesOf = (meta: Record<string, unknown>) => Buffer.byteLength(JSON.stringify(meta))

/** `{ index, note }` with a `note` that brings its JSON to exactly `bytes` bytes. */
function metaOf(index: number, bytes: number): Record<string, unknown> {
  const meta = { index, note: '' }
  meta.note = 'x'.repeat(bytes - bytesOf(meta))
  assertEquals(bytesOf(meta), bytes)
  return meta
}

const lines = async (dir: string) => (await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8'))
  .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)

/** What the budget counts on disk: every file in the session folder (its frames and keyframes.jsonl here). */
async function held(dir: string): Promise<number> {
  let total = 0
  for (const name of await fs.readdir(dir)) total += (await fs.stat(`${dir}/${name}`)).size
  return total
}

// ── The cap ─────────────────────────────────────────────────────────────────────

test('the cap is 16 KiB', () => {
  assertEquals(KEYFRAME_META_MAX_BYTES, 16 * 1024)
})

test('a meta one byte over the cap is refused and nothing of its frame is written', async () => {
  await withSessionDir(async (dir) => {
    assertEquals(await write(dir, 0, metaOf(0, KEYFRAME_META_MAX_BYTES + 1)), 'meta-too-large')
    assertEquals(await fs.readdir(dir), [], 'no frame and no keyframes.jsonl line')
  })
})

test('a meta far over the cap is refused before the budget is looked at', async () => {
  await withSessionDir(async (dir) => {
    // The size that used to reach the line: most of a 12 MB upload.
    assertEquals(await write(dir, 0, metaOf(0, 11_000_000), 1 << 30), 'meta-too-large')
    assertEquals(await write(dir, 0, metaOf(0, 11_000_000), 1), 'meta-too-large', 'not over-budget: the meta is refused first')
    assertEquals(await fs.readdir(dir), [])
  })
})

test('a meta at the cap is written and kept on its line', async () => {
  await withSessionDir(async (dir) => {
    const meta = metaOf(0, KEYFRAME_META_MAX_BYTES)
    assertEquals(await write(dir, 0, meta), 'written')
    const [line] = await lines(dir)
    assertEquals([line!['index'], line!['note'], line!['file']], [0, meta['note'], 'kf-00000.jpg'])
  })
})

test('the metas the clients send are written whole', async () => {
  // As the Quest app sends one (tests/fixtures/quest-room.json, emitted by the native Kotlin uploader).
  const quest = JSON.parse(await fs.readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))['meta'] as Record<string, unknown>
  // The largest a client sends: the Quest app's with its eight frame tags and lens distortion, every number at full
  // precision. It also carries the image digest the server adds for Quest enrichment.
  const long = -3878.509767361281
  const largest = {
    ...quest,
    index: 1,
    timestamp: long,
    pose: { position: { x: long, y: long, z: long }, rotation: { x: long, y: long, z: long, w: long } },
    frameTags: Array.from({ length: 8 }, () => ({ label: 'refrigerator', confidence: 0.12345678901234567, bbox: [0.12345678901234567, 0.12345678901234567, 0.92345678901234567, 0.92345678901234567] })),
    intrinsics: { ...(quest['intrinsics'] as object), fovYDeg: long, aspect: long, fx: long, fy: long, cx: long, cy: long, distortion: Array.from({ length: 8 }, () => long) },
    questSha256: 'a'.repeat(64),
  }
  assert(bytesOf(largest) < KEYFRAME_META_MAX_BYTES / 8, `the largest meta a client sends (${bytesOf(largest)} bytes) is under an eighth of the cap`)
  await withSessionDir(async (dir) => {
    assertEquals(await write(dir, 0, quest), 'written')
    assertEquals(await write(dir, 1, largest), 'written')
    const [first, second] = await lines(dir)
    const { file: _f, bytes: _b, receivedAt: _r, ...kept } = first!
    assertEquals(kept, quest)
    assertEquals(second!['frameTags'], largest.frameTags)
    assertEquals(second!['intrinsics'], largest.intrinsics)
  })
})

test('the cap measures what the line keeps: the depth fields of a meta are the server\'s and do not count', async () => {
  await withSessionDir(async (dir) => {
    // A meta under the cap but for a `depth` over it, with no depth file: the line keeps none of `depth`.
    const meta = { ...metaOf(0, 1000), depth: { source: 'x'.repeat(KEYFRAME_META_MAX_BYTES) } }
    const outcome = await writeKeyframe(dir, {
      name: 'kf-00000.jpg',
      bytes: new Uint8Array(FRAME_BYTES),
      meta,
      maxBytes: 1 << 30,
      fileName: KEYFRAME_FILE_RE,
      // As the route passes them for an upload with no depth part.
      depth: { part: null, meta: null, descriptor: meta.depth },
    })
    assertEquals(outcome, 'written')
    const [line] = await lines(dir)
    assertEquals(line!['depthDropped'], 'meta.depth came without a depth file')
    assertFalse('depth' in line!)
  })
})

test('a measured depth map refused for its record puts none of the record on the line', async () => {
  await withSessionDir(async (dir) => {
    // `depth` does not count against the cap, so a long string in it must not reach the line through `depthDropped`.
    const long = 'x'.repeat(4 * KEYFRAME_META_MAX_BYTES)
    const meta = { index: 0, depth: depthDescriptor({ width: long }) }
    const outcome = await writeKeyframe(dir, {
      name: 'kf-00000.jpg',
      bytes: new Uint8Array(FRAME_BYTES),
      meta,
      maxBytes: 1 << 30,
      fileName: KEYFRAME_FILE_RE,
      depth: { part: new Blob([png16(4, 3, () => 1000)]), meta: null, descriptor: meta.depth },
    })
    assertEquals(outcome, 'written')
    const text = await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8')
    assert(Buffer.byteLength(text) < 1024, `a short line, not ${Buffer.byteLength(text)} bytes`)
    assertStringIncludes(String((await lines(dir))[0]!['depthDropped']), 'the PNG is 4 by 3')
  })
})

// ── The budget ──────────────────────────────────────────────────────────────────

test('a frame\'s meta counts against the session budget as it is written', async () => {
  await withSessionDir(async (dir) => {
    const meta = metaOf(0, 5000)
    assertEquals(await write(dir, 0, meta, FRAME_BYTES + 5000 - 1), 'over-budget', 'the frame fits, its meta does not')
    assertEquals(await fs.readdir(dir), [])
    assertEquals(await write(dir, 0, meta, FRAME_BYTES + 5000), 'written', 'the frame and its meta fit exactly')
  })
})

test('the meta already on disk in keyframes.jsonl counts against later frames', async () => {
  await withSessionDir(async (dir) => {
    assertEquals(await write(dir, 0, metaOf(0, 8000)), 'written')
    const onDisk = await held(dir)
    assert(onDisk > FRAME_BYTES + 8000, 'the line holds the meta')
    const next = metaOf(1, 100)
    // Room for one frame more and its meta, but for one byte: the first frame's 8 KB line is what takes it over.
    assertEquals(await write(dir, 1, next, onDisk + FRAME_BYTES + 100 - 1), 'over-budget')
    assertEquals((await lines(dir)).length, 1)
    assertEquals(await write(dir, 1, next, onDisk + FRAME_BYTES + 100), 'written')
    assertEquals((await lines(dir)).length, 2)
  })
})

test('a retry does not count its earlier line twice, but a larger meta of its own still has to fit', async () => {
  await withSessionDir(async (dir) => {
    const budget = FRAME_BYTES + 3000
    assertEquals(await write(dir, 0, metaOf(0, 3000), budget), 'written')
    // The same frame and a meta of the same size: the earlier line's bytes are replaced, not added to.
    assertEquals(await write(dir, 0, metaOf(0, 3000), budget), 'written')
    assertEquals((await lines(dir)).length, 1)
    // One byte more of meta does not fit.
    assertEquals(await write(dir, 0, metaOf(0, 3001), budget), 'over-budget')
    assertEquals(String((await lines(dir))[0]!['note']).length, 3000 - bytesOf({ index: 0, note: '' }), 'the refused retry left the line as it was')
  })
})
