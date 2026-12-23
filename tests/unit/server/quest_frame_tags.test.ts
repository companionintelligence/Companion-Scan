import { test } from 'node:test'
import { deepStrictEqual as equal } from 'node:assert/strict'
import { mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { QUEST_RESULTS, frameDetections, questFrameDigests, questFrameSnapshot, savedFrameTags } from '../../../server/quest_frame_tags.ts'
import { queueKeyframeWrite } from '../../../server/wp-a-keyframes.ts'

const chair = { label: 'chair', confidence: 0.6, bbox: [0, 0.1, 0.5, 1] }

test('Quest accepts only normalized boxes and known object classes with no extra properties', () => {
  for (const label of ['person', 'people', 'face', 'Ada', 'ada@example.org', '/Users/Ada', 'chair\u0000', 42]) {
    equal(frameDetections([{ ...chair, label }]), [])
  }
  for (const confidence of [null, true, '0.5', -1, 1.2, Infinity, NaN]) {
    equal(frameDetections([{ ...chair, confidence }]), [])
  }
  for (const bbox of [[0, 0, 1], [0, 0, 1, 1, 1], [0, 0, -1, 1], [0, 0, 1, 2],
    [0.5, 0, 0.5, 1], [0, 0.8, 1, 0.2], [0, '0', 1, 1], [NaN, 0, 1, 1]]) {
    equal(frameDetections([{ ...chair, bbox }]), [])
  }
  equal(frameDetections([null, { ...chair, label: 'CHAIR', path: 'file.jpg' }]), [chair])
  equal(frameDetections(Array(1000).fill(chair)).length, 8)
  equal(savedFrameTags([{ index: 1, detections: [chair] }, { index: 1, detections: [chair] },
    { index: -1, detections: [chair] }, { index: 20, detections: [chair] }], 20),
  [{ index: 1, detections: [chair] }])
})

test('Quest snapshot waits behind a frame write, skips bad records and keeps gaps and order', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quest-tags-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const line = (index: number, file: string, extra = '') => JSON.stringify({ index, file, extra, frameTags: [chair] })
  const data = [line(8, 'kf-00008.jpg'), '{broken', 'null', line(1, 'kf-00003.jpg'), line(3, '../other.jpg'),
    line(2, 'kf-00002.jpg', 'x'.repeat(50_000)), line(4, 'kf-00004.jpg'), line(12, 'kf-00012.jpg')]
  const write = queueKeyframeWrite(dir, () => writeFile(join(dir, 'keyframes.jsonl'), data.join('\n')))
  const read = questFrameSnapshot(dir, 10)
  await write
  equal(await read, {
    keyframeCount: data.length, // Same non-empty-line count as existing finalize.
    frameTags: [{ index: 4, detections: [chair] }, { index: 8, detections: [chair] }],
  })
})

test('Quest snapshot declines missing, symlinked and oversized logs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quest-bounds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'keyframes.jsonl')
  equal(await questFrameDigests(dir, 2000), null)
  equal(await questFrameSnapshot(dir, 2000), null)
  const handle = await open(path, 'w')
  try { await handle.truncate(17 * 1024 * 1024) } finally { await handle.close() }
  equal(await questFrameDigests(dir, 2000), null)
  equal(await questFrameSnapshot(dir, 2000), null)
  if (process.platform !== 'win32') {
    await rm(path)
    const privateFile = join(dir, 'private.json')
    await writeFile(privateFile, '{}')
    await symlink(privateFile, path)
    equal(await questFrameDigests(dir, 2000), null)
    equal(await questFrameSnapshot(dir, 2000), null)
  }
})

test('digest-only checks wait for replacements and match complete evidence identities', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quest-digests-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const digest of ['a'.repeat(64), 'b'.repeat(64)]) {
    const key = { index: 1, file: 'kf-00001.jpg', questSha256: digest, frameTags: [chair] }
    const rows = [key, { ...key, index: 5, file: 'kf-00005.jpg' }, { ...key, index: 0 },
      { ...key, index: 0, file: 'kf-00000.jpg', questSha256: 'invalid' }]
    const write = queueKeyframeWrite(dir, () => writeFile(join(dir, 'keyframes.jsonl'),
      rows.map(row => JSON.stringify(row)).join('\n') + '\n{broken'))
    const read = questFrameDigests(dir, 5)
    await write
    const complete = new Map<number, string>()
    await questFrameSnapshot(dir, 5, false, complete)
    equal(await read, complete)
    equal(complete, new Map([[1, digest]]))
  }
})

test('a Hub table overlapping a native dining table keeps the original observation only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quest-tags-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const digest = 'a'.repeat(64)
  const table = { ...chair, label: 'dining table' }
  await writeFile(join(dir, 'keyframes.jsonl'), JSON.stringify({
    index: 0, file: 'kf-00000.jpg', questSha256: digest, frameTags: [table],
  }))
  await writeFile(join(dir, QUEST_RESULTS), JSON.stringify({
    sessionId: basename(dir), ownerSub: null, pending: false,
    results: { [digest]: [{ label: 'table', bbox: [0, 0.1, 0.8, 1], confidence: 0.9 }] },
  }))
  equal((await questFrameSnapshot(dir, 1))?.frameTags, [{ index: 0, detections: [table] }])
})
