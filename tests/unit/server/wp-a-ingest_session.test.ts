/**
 * scripts/ingest-video.mjs session ids. The script's default id carries a random tail, so two
 * uploads in the same second get different ids, and it refuses a session directory that already
 * exists rather than overwriting it. Needs ffmpeg and node on PATH; skipped where ffmpeg is missing.
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { runCommand } from '../../../server/subprocess.ts'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'

const SCRIPT = fileURLToPath(new URL('../../../scripts/ingest-video.mjs', import.meta.url))

async function hasCommand(bin: string, args: string[]): Promise<boolean> {
  try {
    const out = await runCommand(bin, { args, stdout: 'null', stderr: 'null' })
    return out.success
  } catch {
    return false
  }
}

const ffmpegReady = await hasCommand('ffmpeg', ['-version']) && await hasCommand('node', ['--version'])

async function makeClip(dir: string): Promise<string> {
  const out = `${dir}/clip.mp4`
  const made = await runCommand('ffmpeg', {
    args: [
      '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10',
      '-pix_fmt', 'yuv420p', out,
    ],
    stdout: 'null',
    stderr: 'piped',
  })
  assert(made.success, new TextDecoder().decode(made.stderr))
  return out
}

async function runIngest(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out = await runCommand('node', { args: [SCRIPT, ...args], stdout: 'piped', stderr: 'piped' })
  return {
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
  }
}

async function listDir(dir: string): Promise<string[]> {
  const names: string[] = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) names.push(entry.name)
  return names.sort()
}

test('a --session-id that already has a directory is refused, and the first run is left alone', { skip: !ffmpegReady }, async () => {
    const work = await makeTempDir({ prefix: 'wp-a-ingest-' })
    try {
      const clip = await makeClip(work)
      const sessionsDir = `${work}/sessions`
      const id = 'sess-video-test-000001'
      const args = [clip, '--session-id', id, '--sessions-dir', sessionsDir, '--scans-dir', work, '--fps', '2']

      const first = await runIngest(args)
      assertEquals(first.code, 0, first.stderr)
      const before = await listDir(`${sessionsDir}/${id}`)
      assert(before.some(name => /^kf-\d{5}\.jpg$/.test(name)), 'the first run wrote keyframes')

      const second = await runIngest(args)
      assertEquals(second.code, 2, 'a reused session directory is refused')
      assert(second.stderr.includes('already exists'), second.stderr)
      assertEquals(await listDir(`${sessionsDir}/${id}`), before, 'nothing from the first run was touched')
    } finally {
      await fs.rm(work, { recursive: true })
    }
  })

test('without --session-id, two runs on the same clip in the same second get different sessions', { skip: !ffmpegReady }, async () => {
    const work = await makeTempDir({ prefix: 'wp-a-ingest-' })
    try {
      const clip = await makeClip(work)
      const sessionsDir = `${work}/sessions`
      const args = [clip, '--sessions-dir', sessionsDir, '--scans-dir', work, '--fps', '2']

      const first = await runIngest(args)
      const second = await runIngest(args)
      assertEquals(first.code, 0, first.stderr)
      assertEquals(second.code, 0, second.stderr)

      const ids = [first, second].map(run => JSON.parse(run.stdout.trim().split('\n').at(-1)!).sessionId as string)
      for (const id of ids) assertMatch(id, /^sess-video-\d{8}-\d{6}-[0-9a-f]{8}$/)
      assert(ids[0] !== ids[1], `both runs got ${ids[0]}`)
    } finally {
      await fs.rm(work, { recursive: true })
    }
  })

/** Ten seconds of test picture at ten frames a second, encoded by `encode` into `name`, or to a pipe, as a recorder writes. */
async function makeLongClip(dir: string, name: string, encode: string[], piped = false): Promise<string> {
  const out = `${dir}/${name}`
  const made = await runCommand('ffmpeg', {
    args: ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', ...encode, piped ? 'pipe:1' : out],
    stdout: 'piped',
    stderr: 'piped',
  })
  assert(made.success, new TextDecoder().decode(made.stderr))
  if (piped) await fs.writeFile(out, made.stdout)
  return out
}

/** Runs the script at two frames a second with room for `maxFrames`, and reads back what it says and what it wrote. */
async function ingestCapped(work: string, clip: string, maxFrames: number, id: string) {
  const run = await runIngest([clip, '--session-id', id, '--sessions-dir', `${work}/sessions`, '--scans-dir', work,
    '--fps', '2', '--max-frames', String(maxFrames), '--min-sharpness', '0'])
  assertEquals(run.code, 0, run.stderr)
  const read = async (name: string) => await fs.readFile(`${work}/sessions/${id}/${name}`, 'utf8')
  return {
    summary: JSON.parse(run.stdout.trim().split('\n').at(-1)!) as { frameCount: number; fps: number; coveredSeconds: number; truncated: boolean },
    record: JSON.parse(await read('session.json')) as { durationSeconds: number | null; coveredSeconds: number; truncated: boolean },
    timestamps: (await read('keyframes.jsonl')).trim().split('\n').map((line) => (JSON.parse(line) as { timestamp: number }).timestamp),
    stderr: run.stderr,
  }
}

test('a clip with more frames than the budget is sampled across all of it, and says how much was covered', { skip: !ffmpegReady }, async () => {
  const work = await makeTempDir({ prefix: 'wp-a-ingest-' })
  try {
    const clips: Array<[string, string]> = [
      ['sess-video-test-mp4', await makeLongClip(work, 'clip.mp4', ['-pix_fmt', 'yuv420p'])],
      // As a browser records it: a WebM written to a pipe has no duration in its header.
      ['sess-video-test-webm', await makeLongClip(work, 'recording.webm', ['-pix_fmt', 'yuv420p', '-c:v', 'libvpx', '-f', 'webm'], true)],
    ]
    for (const [id, clip] of clips) {
      const { summary, record, timestamps, stderr } = await ingestCapped(work, clip, 5, id)
      assertEquals([summary.frameCount, summary.truncated], [5, false], id)
      assert(Math.abs(summary.fps - 0.5) < 0.01, `${id}: sampled at ${summary.fps}fps`)
      assert(timestamps.at(-1)! > 7.5, `${id}: the last keyframe is at ${timestamps.at(-1)}s of ten`)
      assert(record.durationSeconds !== null && Math.abs(record.durationSeconds - 10) < 0.2, `${id}: ${record.durationSeconds}s`)
      assert(Math.abs(record.coveredSeconds - record.durationSeconds) < 0.2, `${id}: covered ${record.coveredSeconds}s`)
      assertEquals([record.truncated, record.coveredSeconds], [false, summary.coveredSeconds], id)
      assert(stderr.includes('so the whole clip is covered'), stderr)
    }
  } finally {
    await fs.rm(work, { recursive: true })
  }
})

test('a clip whose length cannot be read is cut at the budget and says so', { skip: !ffmpegReady }, async () => {
  const work = await makeTempDir({ prefix: 'wp-a-ingest-' })
  try {
    // A raw H.264 stream: no duration, and no times on its packets.
    const clip = await makeLongClip(work, 'stream.h264', ['-pix_fmt', 'yuv420p', '-f', 'h264'])
    const cut = await ingestCapped(work, clip, 5, 'sess-video-test-cut')
    assertEquals([cut.summary.frameCount, cut.summary.truncated, cut.record.durationSeconds], [5, true, null])
    assertEquals(cut.record.coveredSeconds, 2.5)
    assert(cut.stderr.includes('were sampled'), cut.stderr)

    const whole = await ingestCapped(work, clip, 300, 'sess-video-test-whole')
    assertEquals([whole.summary.truncated, whole.record.truncated], [false, false])
  } finally {
    await fs.rm(work, { recursive: true })
  }
})
