/**
 * POST /ingest-video and /ingest-photos on the real server (server_core_harness.ts), S-08 of the 2026-12-02 iOS review:
 * each upload is written to disk as it arrives (server/multipart_stream.ts, whose own tests are multipart_stream.test.ts),
 * what is kept is byte for byte what was sent, a refused upload (over a byte, count or part cap) leaves nothing in the
 * scans folder's tmp, one whose frames or photos cannot be used leaves no session, and an upload past
 * INGEST_MAX_CONCURRENT is answered 503 with Retry-After (server/ingest_slots.ts). What a stop of the server cut short
 * is removed at the next start and by delete-all (server/scan_deletion.ts).
 *
 * A person clip of random bytes is a clip ffmpeg cannot read, and person mode keeps such a clip anyway, as it keeps any
 * clip whose thumbnails fail. That is what lets these tests send one without a real video. The same clip then shows the
 * URL the 4D callback gives the 4d-capture subsystem (FDANYONE_CALLBACK_BASE, docs/pipelines/4d-person.md): a stand-in
 * subsystem records the take it is sent and refuses it.
 *
 *   node --test tests/unit/server/ingest_stream_server.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'
import { defaultWorldTokens, type RunningServer, startServer, waitForJob } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { runCommand } from '../../../server/subprocess.ts'
import sharp from 'sharp'
import * as fs from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import { type ClientRequest, createServer, type IncomingMessage, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

interface SubmittedTake {
  clips: Array<{ url: string; poseTrackUrl: string | null }>
}

/** A stand-in 4d-capture subsystem: it keeps each take POSTed to /takes and answers 500. */
async function standInSubsystem(): Promise<{ url: string; takes: SubmittedTake[]; close(): Promise<void> }> {
  const takes: SubmittedTake[] = []
  const server = createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => (text += chunk))
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/takes') takes.push(JSON.parse(text) as SubmittedTake)
      res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"a stand-in"}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    takes,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** A person clip: `clip` as the video, and a pose track. */
function personClip(clip: Uint8Array<ArrayBuffer>, poseTrack: string): FormData {
  const form = new FormData()
  form.set('mode', 'person')
  form.set('name', 'Streamed clip')
  form.set('video', new Blob([clip], { type: 'video/mp4' }), 'clip.mp4')
  form.set('poseTrack', new Blob([poseTrack], { type: 'application/json' }), 'pose-track.json')
  return form
}

/** Everything left in the scans folder's tmp, where both routes write their uploads. */
async function leftInTmp(server: RunningServer): Promise<string[]> {
  return await fs.readdir(`${server.scansDir}/tmp`).catch(() => [])
}

/** The sessions the server holds. */
async function sessionsLeft(server: RunningServer): Promise<string[]> {
  return await fs.readdir(server.sessionsDir).catch(() => [])
}

/** Ingests a small person clip, queues its 4D job, and returns the clip URL the subsystem was given. */
async function callbackClipUrl(env: Record<string, string>): Promise<{ url: string; sessionId: string }> {
  const subsystem = await standInSubsystem()
  const server = await startServer({ FDANYONE_HOST: subsystem.url, ...env })
  try {
    const ingested = await server.request('POST', '/ingest-video', { body: personClip(new Uint8Array(randomBytes(1024)), '{"poses":[]}') })
    assertEquals(ingested.status, 202, ingested.text)
    const { sessionId, scanId } = ingested.json<{ sessionId: string; scanId: string }>()
    const { editor } = await defaultWorldTokens(server)
    const queued = await server.post('/worlds/default/jobs', { type: 'person-4d-reconstruct', scanId }, { token: editor })
    assertEquals(queued.status, 202, queued.text)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { token: editor })
    assertEquals(job.status, 'failed', JSON.stringify(job))
    assertStringIncludes(job.error ?? '', 'subsystem rejected the take (HTTP 500)')
    assertEquals(subsystem.takes.length, 1, server.log())
    const clip = subsystem.takes[0]?.clips[0]
    assert(clip, 'the take carried no clip')
    return { url: clip.url, sessionId }
  } finally {
    await server.stop()
    await subsystem.close()
  }
}

test('a person clip is written as it arrives: the session keeps exactly the bytes sent and the pose track, and tmp is left empty', async () => {
  const server = await startServer()
  try {
    const clip = new Uint8Array(randomBytes(3_000_000))
    const poseTrack = JSON.stringify({ poses: [{ t: 0, matrix: [1, 0, 0, 0] }] })
    const reply = await server.request('POST', '/ingest-video', { body: personClip(clip, poseTrack) })
    assertEquals(reply.status, 202, reply.text)
    const { sessionId } = reply.json<{ sessionId: string }>()
    const session = `${server.sessionsDir}/${sessionId}`
    assertEquals(new Uint8Array(await fs.readFile(`${session}/clip.mp4`)), clip)
    assertEquals(await fs.readFile(`${session}/pose-track.json`, 'utf8'), poseTrack)
    const record = JSON.parse(await fs.readFile(`${session}/session.json`, 'utf8')) as Record<string, unknown>
    assertEquals([record['clipBytes'], record['poseTrackFile']], [clip.length, 'pose-track.json'])
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('the 4D callback gives the subsystem the HTTPS page origin by default, which ALLOWED_ORIGIN_PREFIX and VITE_PORT move', async () => {
  const plain = await callbackClipUrl({})
  assertEquals(plain.url, `https://scan.test:5173/sessions/${plain.sessionId}/clip/clip.mp4`)
  const moved = await callbackClipUrl({ ALLOWED_ORIGIN_PREFIX: 'https://scan.example.com', VITE_PORT: '5443' })
  assertEquals(moved.url, `https://scan.example.com:5443/sessions/${moved.sessionId}/clip/clip.mp4`)
})

test('FDANYONE_CALLBACK_BASE replaces the default, less any trailing slash', async () => {
  const set = await callbackClipUrl({ FDANYONE_CALLBACK_BASE: 'http://box.example:8000/' })
  assertEquals(set.url, `http://box.example:8000/sessions/${set.sessionId}/clip/clip.mp4`)
})

test('a photo upload over the count or the size of a photo is refused 413, and the photos written for it are removed', async () => {
  const server = await startServer({ INGEST_MAX_PHOTOS_COUNT: '2', UPLOAD_MAX_FRAME_BYTES: '1000' })
  try {
    const tooMany = new FormData()
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) tooMany.append('files', new Blob([new Uint8Array(100)], { type: 'image/jpeg' }), name)
    const counted = await server.request('POST', '/ingest-photos', { body: tooMany })
    assertEquals(counted.status, 413, counted.text)
    assertStringIncludes(counted.json<{ error: string }>().error, 'too many photos: 3 sent, at most 2 per upload')
    assertEquals(await leftInTmp(server), [])

    const tooLarge = new FormData()
    tooLarge.append('files', new Blob([new Uint8Array(100)], { type: 'image/jpeg' }), 'small.jpg')
    tooLarge.append('files', new Blob([new Uint8Array(2000)], { type: 'image/jpeg' }), 'large.jpg')
    const sized = await server.request('POST', '/ingest-photos', { body: tooLarge })
    assertEquals(sized.status, 413, sized.text)
    assertStringIncludes(sized.json<{ error: string }>().error, 'a photo is 2000 bytes; the limit is 1000 bytes per photo')
    assertEquals(await leftInTmp(server), [])

    const longName = new FormData()
    longName.append('files', new Blob([new Uint8Array(2000)], { type: 'image/jpeg' }), `${'x'.repeat(251)}.jpg`)
    const named = await server.request('POST', '/ingest-photos', { body: longName })
    assertEquals(named.status, 413, `a very long name is written like any other: ${named.text}`)

    const notAForm = await server.request('POST', '/ingest-photos', { body: 'not multipart', headers: { 'Content-Type': 'text/plain' } })
    assertEquals([notAForm.status, notAForm.json<{ code: string }>().code], [400, 'bad-request'])
  } finally {
    await server.stop()
  }
})

test('a tripod set refused once its blurred photos were left out leaves none of its photos', async () => {
  const photo = async (sigma: number) =>
    new Blob([new Uint8Array(await sharp({ create: { width: 160, height: 120, channels: 3, background: 'grey', noise: { type: 'gaussian', mean: 128, sigma } } }).jpeg().toBuffer())])
  const server = await startServer()
  try {
    const form = new FormData()
    for (const sigma of [60, 60, 0, 0]) form.append('files', await photo(sigma), 'photo.jpg')
    form.set('stations', '[0,0,1,1]')
    const refused = await server.request('POST', '/ingest-photos', { body: form })
    assertEquals([refused.status, refused.json<{ verdict: string }>().verdict], [422, 'single-station'], refused.text)
    assertStringIncludes(server.log(), 'after ingest: single-station', 'the photos were stored before the refusal')
    assertEquals([await sessionsLeft(server), await leftInTmp(server)], [[], []])
  } finally {
    await server.stop()
  }
})

test('a video whose frames could not all be taken out leaves none: a walkthrough leaves nothing, a person clip the clip', {
  skip: process.platform === 'win32' && 'needs a shell script as ffmpeg',
}, async () => {
  // Stands in for ffmpeg: it writes two frames, then fails, as on a disk that is full.
  const tools = await makeTempDir({ prefix: 'failing-ffmpeg-' })
  await fs.writeFile(`${tools}/ffmpeg`, `#!/bin/sh
[ "$1" = -version ] && exit 0
for frames; do :; done
echo one > "$(dirname "$frames")/kf-00000.jpg"
echo two > "$(dirname "$frames")/kf-00001.jpg"
exit 1
`, { mode: 0o755 })
  const server = await startServer({ PATH: `${tools}:${process.env['PATH']}` })
  try {
    const walk = new FormData()
    walk.set('video', new Blob([new Uint8Array(randomBytes(1024))], { type: 'video/mp4' }), 'walk.mp4')
    const failed = await server.request('POST', '/ingest-video', { body: walk })
    assertEquals(failed.status, 500, failed.text)
    assertEquals([await sessionsLeft(server), await leftInTmp(server)], [[], []])
    const kept = await server.request('POST', '/ingest-video', { body: personClip(new Uint8Array(randomBytes(1024)), '{"poses":[]}') })
    assertEquals(kept.status, 202, kept.text)
    const { sessionId } = kept.json<{ sessionId: string }>()
    assertEquals(await sessionsLeft(server), [sessionId])
    assertEquals((await fs.readdir(`${server.sessionsDir}/${sessionId}`)).sort(), ['clip.mp4', 'pose-track.json', 'session.json'])
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true })
  }
})

test('an upload with more parts than its route takes is refused 413, and what it wrote is removed', async () => {
  // Photos take INGEST_MAX_PHOTOS_COUNT parts and 32 more for fields; a video takes 32 parts in all.
  const server = await startServer({ INGEST_MAX_PHOTOS_COUNT: '2' })
  try {
    const flood = new FormData()
    for (let n = 0; n < 40; n++) flood.append('files', new Blob([new Uint8Array(10)], { type: 'image/jpeg' }), `${n}.jpg`)
    const photos = await server.request('POST', '/ingest-photos', { body: flood })
    assertEquals(photos.status, 413, photos.text)
    assertEquals(photos.json<{ error: string }>().error, 'the body has more than 34 parts')
    assertEquals(await leftInTmp(server), [])

    const padded = personClip(new Uint8Array(100), '{}')
    for (let n = 0; n < 40; n++) padded.append('name', `repeat ${n}`)
    const video = await server.request('POST', '/ingest-video', { body: padded })
    assertEquals(video.status, 413, video.text)
    assertEquals(video.json<{ error: string }>().error, 'the body has more than 32 parts')
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('a video over INGEST_MAX_VIDEO_BYTES is refused 413 before it is written', async () => {
  const server = await startServer({ INGEST_MAX_VIDEO_BYTES: '5000' })
  try {
    const reply = await server.request('POST', '/ingest-video', { body: personClip(new Uint8Array(6000), '{}') })
    assertEquals(reply.status, 413, reply.text)
    assertEquals(reply.json<{ maxBytes: number }>().maxBytes, 5000)
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

/** Starts a video upload with no length and sends its first part, then holds it open. Resolves once the server has it. */
async function heldUpload(server: RunningServer): Promise<ClientRequest> {
  const req = request({
    host: '127.0.0.1',
    port: server.port,
    method: 'POST',
    path: '/ingest-video',
    headers: { 'Content-Type': 'multipart/form-data; boundary=XyZ', 'Transfer-Encoding': 'chunked' },
  })
  req.on('error', () => {})
  req.write('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n')
  req.write(randomBytes(64 * 1024))
  for (let n = 0; n < 200 && (await leftInTmp(server)).length === 0; n++) await new Promise((resolve) => setTimeout(resolve, 25))
  return req
}

test('an upload past INGEST_MAX_CONCURRENT is answered 503 with Retry-After, and the slot frees when the held one goes away', async () => {
  const server = await startServer({ INGEST_MAX_CONCURRENT: '1' })
  try {
    const held = await heldUpload(server)
    assertEquals((await leftInTmp(server)).length, 1, 'the held upload is being written')
    const busy = await server.request('POST', '/ingest-photos', { body: new FormData() })
    assertEquals(busy.status, 503, busy.text)
    assertEquals(busy.headers.get('retry-after'), '30')
    assertEquals(busy.json<{ code: string }>().code, 'busy')

    // The phone goes away mid-upload: the server stops reading, removes what it wrote and gives the slot back.
    held.destroy()
    let next = busy
    for (let n = 0; n < 200 && next.status === 503; n++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      next = await server.request('POST', '/ingest-photos', { body: 'not multipart', headers: { 'Content-Type': 'text/plain' } })
    }
    assertEquals(next.status, 400, 'the next upload is let in')
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

const ffmpegReady = await runCommand('ffmpeg', { args: ['-version'], stdout: 'null', stderr: 'null' }).then((out) => out.success, () => false)

test('a walkthrough upload is answered with how long the clip is and how much of it was sampled', { skip: !ffmpegReady }, async () => {
  const server = await startServer()
  try {
    const path = `${server.scansDir}/../walk.mp4`
    const made = await runCommand('ffmpeg', {
      args: ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10', '-pix_fmt', 'yuv420p', path],
      stdout: 'null',
      stderr: 'piped',
    })
    assert(made.success, new TextDecoder().decode(made.stderr))
    const form = new FormData()
    form.set('video', new Blob([await fs.readFile(path)], { type: 'video/mp4' }), 'walk.mp4')
    const reply = await server.request('POST', '/ingest-video', { body: form })
    assertEquals(reply.status, 202, reply.text)
    const { durationSeconds, coveredSeconds, truncated } = reply.json<{ durationSeconds: number; coveredSeconds: number; truncated: boolean }>()
    assertEquals([Math.round(durationSeconds), Math.round(coveredSeconds), truncated], [3, 3, false])
    const records = async (sessionId: string) =>
      (await fs.readFile(`${server.sessionsDir}/${sessionId}/keyframes.jsonl`, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert((await records(reply.json<{sessionId:string}>().sessionId)).every(r => !r.intrinsics))
    for (const invalid of ['20', '140', 'NaN', '']) {
      form.set('fovYDeg', invalid)
      const rejected = await server.request('POST', '/ingest-video', { body: form })
      assertEquals(rejected.status, 400, rejected.text)
    }
    form.set('fovYDeg', '60')
    const calibrated = await server.request('POST', '/ingest-video', { body: form })
    assertEquals(calibrated.status, 202, calibrated.text)
    const frames = await records(calibrated.json<{sessionId:string}>().sessionId)
    assert(frames.length > 0)
    for (const { intrinsics: lens, pose } of frames) {
      assertEquals([lens.width, lens.height, lens.cx, lens.cy, lens.fovYDeg], [320, 240, 160, 120, 60])
      assert(Math.abs(lens.fx - 120 * Math.sqrt(3)) < 1e-6 && lens.fx === lens.fy)
      assertEquals(pose, undefined)
    }
  } finally {
    await server.stop()
  }
})

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

async function exists(file: string): Promise<boolean> {
  return await fs.stat(file).then(() => true, () => false)
}

/** A file, or for a name ending `/` a folder, last written `age` hours ago. */
async function leave(file: string, age = 0): Promise<void> {
  if (file.endsWith('/')) await fs.mkdir(file, { recursive: true })
  else {
    await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true })
    await fs.writeFile(file, 'left behind')
  }
  await fs.utimes(file, hoursAgo(age), hoursAgo(age))
}

test('what an interrupted upload or write left is removed at the next start, and a scan still arriving is not', async () => {
  const cut = '1700000000000_cut', arriving = '1700000000001_arriving', done = '1700000000002_done'
  const server = await startServer({}, async ({ scansDir, worldsDir }) => {
    await leave(`${scansDir}/tmp/ingest-1-deadbeef.mp4`)
    await leave(`${scansDir}/tmp/ingest-photos-1-cafebabe/00000-a.jpg`)
    for (const [base, age] of [[cut, 2], [arriving, 0]] as const) {
      for (const name of [`${base}.json`, `${base}.roomplan.json`, `${base}.crops/`]) await leave(`${scansDir}/${name}`)
      await leave(`${scansDir}/${base}.glb.part`, age)
    }
    // A `.part` whose claim lost to an upload that had just finished: the files beside it are that scan's.
    for (const name of [`${done}.glb`, `${done}.json`]) await leave(`${scansDir}/${name}`)
    await leave(`${scansDir}/${done}.glb.part`, 2)
    await leave(`${scansDir}/${done}.json.${randomUUID()}.tmp`)
    await leave(`${worldsDir}/default.json.${randomUUID()}.tmp`)
  })
  try {
    assertEquals(await leftInTmp(server), [], server.log())
    const scans = (await fs.readdir(server.scansDir)).filter((name) => name.startsWith('17')).sort()
    assertEquals(scans, [`${arriving}.crops`, `${arriving}.glb.part`, `${arriving}.json`, `${arriving}.roomplan.json`, `${done}.glb`, `${done}.json`])
    assertEquals((await fs.readdir(server.worldsDir)).filter((name) => name.endsWith('.tmp')), [])
    assertStringIncludes(server.log(), 'left by interrupted uploads and writes')
  } finally {
    await server.stop()
  }
})

// Root reads anywhere, so there it is skipped, not passed.
test('delete-all is not answered as done while the folder of interrupted uploads cannot be read', { skip: !(await cannotRemoveFromReadOnlyFolder()) }, async () => {
  const server = await startServer()
  try {
    await leave(`${server.scansDir}/tmp/ingest-1-deadbeef.mp4`)
    await fs.chmod(`${server.scansDir}/tmp`, 0o000)
    try {
      const refused = await server.request('DELETE', '/scans?confirm=delete-all')
      assertEquals(refused.status, 503, refused.text)
      assert(typeof refused.json<{ error?: unknown }>().error === 'string', refused.text)
      assertStringIncludes(server.log(), 'could not look for files left in a folder (EACCES)')
    } finally {
      await fs.chmod(`${server.scansDir}/tmp`, 0o755)
    }
    assertEquals(await leftInTmp(server), ['ingest-1-deadbeef.mp4'])
    assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 200)
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('delete-all takes what an interrupted upload or write left, and not an upload still being taken', async () => {
  const server = await startServer()
  try {
    const held = await heldUpload(server)
    const writing = await leftInTmp(server)
    assertEquals(writing.length, 1, 'the held upload is being written')
    await leave(`${server.scansDir}/tmp/ingest-1-deadbeef.mp4`)
    const old = `${server.scansDir}/a.json.${randomUUID()}.tmp`
    const fresh = `${server.scansDir}/b.json.${randomUUID()}.tmp`
    const oldWorld = `${server.worldsDir}/default.json.${randomUUID()}.tmp`
    await leave(old, 2)
    await leave(fresh)
    await leave(oldWorld, 2)

    const cleared = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(cleared.status, 200, cleared.text)
    assertEquals(await leftInTmp(server), writing)
    assertEquals([await exists(old), await exists(oldWorld), await exists(fresh)], [false, false, true])

    const answered = new Promise<IncomingMessage>((resolve) => held.on('response', resolve))
    held.end('\r\n--XyZ\r\nContent-Disposition: form-data; name="mode"\r\n\r\nperson\r\n--XyZ--\r\n')
    const reply = await answered
    assertEquals(reply.statusCode, 202, server.log())
    reply.resume()
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})
