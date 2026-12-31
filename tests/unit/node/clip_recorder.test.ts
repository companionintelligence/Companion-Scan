/**
 * A recording that ends without stop() (src/capture/clip-recorder.ts): the phone takes the camera from an app that has
 * been away for a while, or the recorder fails. The recorder then goes inactive, hands over what it has and says stop,
 * as the MediaRecorder standard has it, and that is still a clip. Film now and the person clip both record with it.
 */
import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ClipRecorder, type ClipRecorderStatus } from '../../../src/capture/clip-recorder.ts'
import { filmCamera } from '../../../src/capture/film-camera.ts'

/** The camera's track. Once it has ended it tells no size, as Chrome's doesn't. */
class FakeTrack extends EventTarget {
  live = true
  stopped = 0
  get readyState(): string { return this.live ? 'live' : 'ended' }
  stop(): void { this.stopped += 1 }
  getSettings(): MediaTrackSettings { return this.live ? { width: 1080, height: 1920, frameRate: 30 } : {} }
  end(): void {
    this.live = false
    this.dispatchEvent(new Event('ended'))
  }
}

class FakeRecorder extends EventTarget {
  static isTypeSupported(): boolean { return true }
  state: 'inactive' | 'recording' = 'inactive'
  readonly mimeType = 'video/webm'
  /** What it hands over when it ends. */
  bytes = 4000
  constructor() {
    super()
    recorder = this
  }
  start(): void { this.state = 'recording' }
  stop(): void {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    setImmediate(() => this.handOver())
  }
  /** Ends by itself, with an `error` first when it failed. */
  endByItself(failed = false): void {
    this.state = 'inactive'
    if (failed) this.dispatchEvent(new Event('error'))
    this.handOver()
  }
  handOver(): void {
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([new Uint8Array(this.bytes)]) }))
    this.dispatchEvent(new Event('stop'))
  }
}

let track: FakeTrack
let recorder: FakeRecorder

beforeEach(() => {
  track = new FakeTrack()
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia: async () => stream } }, configurable: true, writable: true })
  ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder
})

const recorders: ClipRecorder[] = []
afterEach(() => {
  for (const clip of recorders.splice(0)) clip.dispose()
})

/** A recorder that has started, with what it said and how often it said that the recording ended by itself. */
async function recording(): Promise<{ clip: ClipRecorder, said: ClipRecorderStatus[], ended: () => number }> {
  const clip = new ClipRecorder(null)
  recorders.push(clip)
  const said: ClipRecorderStatus[] = []
  let ended = 0
  clip.onStatus = (status) => said.push(status)
  clip.onEnded = () => { ended += 1 }
  assert.equal(await clip.start(), true)
  return { clip, said, ended: () => ended }
}

test('a recording the phone ended by itself is still a clip, as long as it ran', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 })
  const { clip, ended } = await recording()
  t.mock.timers.tick(5000)
  track.end()
  recorder.endByItself()
  t.mock.timers.tick(60_000)
  const made = await clip.stop()
  assert.equal(made?.blob.size, 4000, 'what was filmed until then')
  assert.equal(made?.durationMs, 5000, 'not until Stop was pressed')
  assert.deepEqual([made?.width, made?.height], [1080, 1920], 'as the camera said while it was there')
  assert.equal(ended(), 1, 'and it was said when it happened')
  assert.equal(track.stopped, 1, 'the camera is let go')
})

test('a recorder that fails hands over what it had, and one whose camera ends without it is stopped', async () => {
  const failed = await recording()
  recorder.endByItself(true)
  assert.equal(failed.ended(), 1)
  assert.equal((await failed.clip.stop())?.blob.size, 4000)

  const blind = await recording()
  track.end()
  assert.equal(recorder.state, 'inactive')
  assert.equal((await blind.clip.stop())?.blob.size, 4000)
})

test('stop() between the end and what the recorder hands over waits for it', async () => {
  const { clip } = await recording()
  recorder.stop()
  assert.equal(recorder.state, 'inactive')
  assert.equal((await clip.stop())?.blob.size, 4000)
})

test('a recording that stop() ends says nothing of its own, and one with nothing in it is none', async () => {
  const { clip, said, ended } = await recording()
  assert.equal((await clip.stop())?.blob.size, 4000)
  assert.equal(ended(), 0)
  assert.equal(said.at(-1)?.message, 'Recording finished')

  const empty = await recording()
  recorder.bytes = 0
  recorder.endByItself()
  assert.equal(await empty.clip.stop(), null)
  assert.equal(empty.said.at(-1)?.message, 'That recording came out empty.')
})

test('a recorder that is let go says no end', async () => {
  const { clip, ended } = await recording()
  clip.dispose()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ended(), 0)
  assert.equal(await clip.stop(), null)
})

test('a camera the phone took away before Record is opened again, on the same picture, and one that cannot start says so', async (t) => {
  const opened: FakeTrack[] = []
  const getUserMedia = async () => {
    const one = new FakeTrack()
    opened.push(one)
    return { getTracks: () => [one], getVideoTracks: () => [one] }
  }
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia } }, configurable: true, writable: true })
  const picture = { srcObject: null as { getVideoTracks(): FakeTrack[] } | null, muted: false, play: async () => {} }
  const film = filmCamera()
  t.after(() => film.release())
  assert.equal(await film.open(picture as unknown as HTMLVideoElement), null)
  opened[0]!.end()
  assert.equal(await film.record(() => {}), null)
  assert.equal(opened.length, 2)
  assert.equal(picture.srcObject?.getVideoTracks()[0], opened[1])
  assert.equal(recorder.state, 'recording')
  film.release()

  assert.equal(await film.open(picture as unknown as HTMLVideoElement), null)
  const start = FakeRecorder.prototype.start
  FakeRecorder.prototype.start = () => { throw new Error('no tracks') }
  try {
    assert.equal(await film.record(() => {}), 'Could not start recording: no tracks')
  } finally {
    FakeRecorder.prototype.start = start
  }
  assert.equal(opened.at(-1)?.stopped, 1, 'the camera is let go')
})
