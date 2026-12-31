/**
 * Video and Photos (A28, docs/factory/29-footprint-redesign/0014): the words against the design, the page itself over a
 * fake picker, camera and server (nothing chosen, chosen, Saves as, sending with Cancel, offline, too big, no answer,
 * busy, refused, a server that can't build), Film now's stage and the room afterwards: its shape and no size.
 */
import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { IngestAnswer, IngestRequest, SaveTarget } from '../../../src/capture/ingest-send.ts'
import { roomModel, shapeOnly, type InventoryThing, type RoomModel } from '../../../src/project/room-model.ts'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { SERVER_PROBLEM_COPY } from '../../../src/ui/fp/problem-copy.ts'
import type { FilmCamera, FilmedVideo } from '../../../src/ui/fp/film-stage.ts'
import { buildingShape, photoOf, ROOM_COPY, roomMeta, uploadLines } from '../../../src/ui/fp/room-copy.ts'
import { openRoomPage, type RoomPageHandlers, type RoomPageView } from '../../../src/ui/fp/room-page.ts'
import { openUploadPage, UPLOAD_ACCEPT, type UploadHost, type UploadSent } from '../../../src/ui/fp/upload-page.ts'
import {
  buildsLine,
  busyServer,
  cantBuild,
  durationText,
  FILM_COPY,
  filmName,
  noAnswer,
  photosChosen,
  refusedUpload,
  savesAsLine,
  tooBig,
  UPLOAD_COPY,
  UPLOAD_KIND_COPY,
  videoMeta,
  type UploadKind,
} from '../../../src/ui/fp/upload-copy.ts'
import type { Project, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, type FakeElement, FakeEvent, FakeHistory } from '../../support/fake-dom.ts'

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("Video's and Photos' words are the design's (A28, A28b, A28c)", () => {
  assert.equal(UPLOAD_KIND_COPY.video.title, 'Video')
  assert.equal(UPLOAD_KIND_COPY.video.intro, 'Film or choose a video of the floor, walls and ceiling. Show furniture from both sides.')
  assert.equal(UPLOAD_KIND_COPY.video.choose, 'Choose a video')
  assert.equal(UPLOAD_KIND_COPY.video.before, 'Before you send it')
  assert.equal(UPLOAD_KIND_COPY.video.none, 'No video chosen.')
  assert.equal(UPLOAD_KIND_COPY.video.noWalk, "This phone can't scan as you walk, so a video is the most it can give.")
  assert.equal(UPLOAD_KIND_COPY.photos.title, 'Photos')
  assert.equal(UPLOAD_KIND_COPY.photos.intro, 'Choose 20 or more overlapping photos. Include the floor, walls and ceiling, with furniture from multiple angles.')
  assert.equal(UPLOAD_KIND_COPY.photos.choose, 'Choose photos')
  assert.equal(UPLOAD_KIND_COPY.photos.before, 'Before you send them')
  assert.equal(UPLOAD_KIND_COPY.photos.none, 'No photos chosen.')
  assert.equal(UPLOAD_COPY.filmNow, 'Film now')
  assert.equal(UPLOAD_COPY.limit, "Nothing in the room gets named or placed and its size isn't measured.")
  assert.equal(UPLOAD_COPY.walk, 'To get the things in it, scan the room as you walk. Both end up in the same room.')
  assert.equal(UPLOAD_COPY.savesAs, 'Saves as')
  assert.equal(UPLOAD_COPY.waiting, "Waiting for a connection. It sends by itself when you're back online.")
  assert.equal(buildsLine('video', 'beta-red'), "beta-red builds the room's shape from it.")
  assert.equal(buildsLine('photos', 'beta-red'), "beta-red builds the room's shape from them.")
  assert.equal(savesAsLine('Living room', 'Home'), 'Living room in Home')
  assert.equal(savesAsLine('  ', 'Home'), 'Home', 'no room named yet')
  assert.equal(tooBig('video', 'beta-red'), 'This video is bigger than beta-red takes. Choose a shorter one or trim it first.')
  assert.equal(cantBuild('video', 'beta-red'), "beta-red can't build rooms from a video yet.")
  assert.equal(FILM_COPY.hint, 'Walk slowly. Include the floor and ceiling. Pause at corners.')
  assert.equal(FILM_COPY.use, 'Use this video')
  assert.equal(FILM_COPY.again, 'Film again')
})

test("a chosen video's line: its length and its size, or the size alone when the phone can't read the length", () => {
  assert.equal(videoMeta(108_000, 310_000_000), '1 min 48 s. 310 MB.')
  assert.equal(videoMeta(null, 310_000_000), '310 MB.')
  assert.equal(videoMeta(Number.POSITIVE_INFINITY, 310_000_000), '310 MB.')
  assert.equal(durationText(48_200), '48 s')
  assert.equal(durationText(120_000), '2 min')
  assert.equal(durationText(200), '1 s')
  assert.equal(photosChosen(32), '32 photos chosen.')
  assert.equal(photosChosen(1), '1 photo chosen.')
})

test("a filmed video is named after the room, as the phone records it", () => {
  assert.equal(filmName('Living room', 'webm'), 'living-room.webm')
  assert.equal(filmName('', 'mp4'), 'video.mp4')
  assert.equal(filmName("  Gran's Küche! ", 'mp4'), 'gran-s-küche.mp4')
})

// ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────────

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const HOME: Project = { projectId: 'p-home', name: 'Home' } as Project
const WORKSHOP: Project = { projectId: 'p-work', name: 'Workshop' } as Project

interface RigOptions {
  kind?: UploadKind
  canBuild?: boolean | null
  canWalk?: boolean
  film?: boolean
  place?: Project | null
  room?: string
  /** Holds the room being made until the test lets it. */
  holdTarget?: boolean
  noTarget?: boolean
}

interface Rig {
  fakeDoc: FakeDocument
  host: UploadHost
  sends: Array<{ request: IngestRequest, answer(value: IngestAnswer): void, progress(sent: number, total: number): void, cancelled: boolean }>
  sent: UploadSent[]
  targets: Array<{ place: Project | null, name: string }>
  letTarget(): void
  online: { now: boolean, listeners: Array<() => void> }
  camera: string[]
  clip: FilmedVideo | null
  /** The phone ends the recording by itself. */
  endFilm(): void
  pick(files: File[]): void
  closePicker(): void
  picker(): FakeElement | null
}

function rig(options: RigOptions = {}): Rig {
  const fakeDoc = new FakeDocument()
  let release: () => void = () => {}
  const held = options.holdTarget ? new Promise<void>((resolve) => { release = resolve }) : Promise.resolve()
  const picker = (): FakeElement | null => fakeDoc.body.querySelectorAll('input').find((input) => (input as unknown as { type?: string }).type === 'file') ?? null
  const r: Rig = {
    fakeDoc,
    sends: [],
    sent: [],
    targets: [],
    letTarget: () => release(),
    online: { now: true, listeners: [] },
    camera: [],
    clip: { blob: new Blob(['film'], { type: 'video/webm' }), extension: 'webm', durationMs: 48_000 },
    endFilm: () => assert.fail('nothing records'),
    picker,
    pick(files) {
      const input = picker()
      assert.ok(input, 'a picker is open')
      ;(input as unknown as { files: File[] }).files = files
      input.dispatchEvent(new FakeEvent('change'))
    },
    closePicker() {
      const input = picker()
      assert.ok(input, 'a picker is open')
      input.dispatchEvent(new FakeEvent('cancel'))
    },
    host: null as unknown as UploadHost,
  }
  const camera = (): FilmCamera => ({
    open: async () => { r.camera.push('open'); return null },
    record: async (ended) => {
      r.camera.push('record')
      r.endFilm = ended
      return null
    },
    stop: async () => { r.camera.push('stop'); return r.clip },
    release: () => { r.camera.push('release') },
  })
  r.host = {
    kind: options.kind ?? 'video',
    serverName: () => 'beta-red',
    canBuild: () => (options.canBuild === undefined ? true : options.canBuild),
    canWalk: () => options.canWalk ?? true,
    place: () => (options.place === undefined ? HOME : options.place),
    ...(options.room ? { room: options.room } : {}),
    pickPlace: async () => WORKSHOP,
    signIn: (done) => done(),
    target: async (place, name): Promise<SaveTarget | null> => {
      r.targets.push({ place, name })
      await held
      return options.noTarget ? null : { place, areaId: place ? 'room-1' : null }
    },
    send: (request, onProgress) => {
      let resolve!: (value: IngestAnswer) => void
      const answer = new Promise<IngestAnswer>((done) => { resolve = done })
      const entry = { request, answer: resolve, progress: onProgress, cancelled: false }
      r.sends.push(entry)
      return { answer, cancel: () => { entry.cancelled = true; resolve({ kind: 'cancelled' }) } }
    },
    sent: (result) => { r.sent.push(result) },
    ...(options.film ? { film: camera } : {}),
    videoLength: async () => 108_000,
    online: {
      now: () => r.online.now,
      on: (listener) => {
        r.online.listeners.push(listener)
        return () => { r.online.listeners = r.online.listeners.filter((one) => one !== listener) }
      },
    },
  }
  return r
}

const opened: Array<{ close(): void }> = []
afterEach(() => {
  for (const page of opened.splice(0)) page.close()
})

function open(r: Rig) {
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const page = openUploadPage(asDocument(r.fakeDoc), r.host, stack)
  opened.push(page)
  const at = (id: string) => r.fakeDoc.getElementById(id)
  const text = (id: string) => at(id)?.textContent ?? null
  const tap = (id: string) => {
    const button = at(id)
    assert.ok(button, `#${id} is on the page`)
    button.click()
  }
  const pins = () => r.fakeDoc.body.querySelectorAll('#upload .fp-pinned .fp-btn-label').map((label) => label.textContent)
  const name = (value: string) => {
    const input = at('upload-room-name')!
    input.value = value
    input.dispatchEvent(new FakeEvent('input', { bubbles: true }))
  }
  /** The confirm sheet's and a menu's buttons, by their words. */
  const press = (words: string) => {
    const button = r.fakeDoc.body.querySelectorAll('button').filter((one) => one.textContent === words).at(-1)
    assert.ok(button, `${words} is on the screen`)
    button.click()
  }
  /** The phone's Back, with every step the history takes for it. */
  const back = async () => {
    history.flush()
    stack.back()
    await settled()
  }
  const settled = async () => {
    for (let i = 0; i < 4; i += 1) {
      history.flush()
      await settle()
    }
  }
  return { page, at, text, tap, pins, name, press, back, settled }
}

const VIDEO = () => new File(['x'.repeat(1000)], 'living-room.mp4', { type: 'video/mp4' })
const photos = (count: number) => Array.from({ length: count }, (_, i) => new File([`photo ${i}`], `p${i}.jpg`, { type: 'image/jpeg' }))
const sentAnswer: IngestAnswer = { kind: 'sent', scanId: 'scan-1', sessionId: 's', frameCount: 48, droppedBlurry: 0 }

/** A video chosen and the room named, ready to send. */
async function ready(r: Rig, ui: ReturnType<typeof open>, room = 'Living room'): Promise<void> {
  ui.tap('upload-choose')
  r.pick(r.host.kind === 'video' ? [VIDEO()] : photos(32))
  await settle()
  ui.tap('upload-change-saves')
  ui.name(room)
  ui.tap('upload-saves-done')
}

test('Video opens with Film now and Choose a video, what the server builds and what it does not and nothing to send', () => {
  const r = rig({ film: true })
  const ui = open(r)
  assert.equal(ui.text('upload-title'), 'Video')
  assert.equal(ui.text('upload-film'), 'Film now')
  assert.equal(ui.text('upload-choose'), 'Choose a video')
  assert.deepEqual(ui.at('upload-gives')!.querySelectorAll('li').map((li) => li.textContent), [
    "beta-red builds the room's shape from it.",
    "Nothing in the room gets named or placed and its size isn't measured.",
    'To get the things in it, scan the room as you walk. Both end up in the same room.',
  ])
  assert.equal(ui.at('upload-saves')!.querySelector('.fp-row-title')!.textContent, 'Home')
  assert.equal(ui.at('upload-chosen'), null)
  assert.deepEqual(ui.pins(), [], 'no Send until something is chosen')
})

test('where the phone cannot record there is no Film now and where it cannot scan as you walk the page says a video is the most it can give', () => {
  const r = rig({ canWalk: false })
  const ui = open(r)
  assert.equal(ui.at('upload-film'), null)
  assert.match(ui.at('upload-choose')!.className, /is-primary/)
  assert.equal(ui.at('upload-gives')!.querySelectorAll('li').at(-1)!.textContent, UPLOAD_KIND_COPY.video.noWalk)
})

test('the picker closed with nothing chosen says so; closed over a choice it keeps it', async () => {
  const r = rig()
  const ui = open(r)
  ui.tap('upload-choose')
  assert.equal((r.picker() as unknown as { accept: string }).accept, UPLOAD_ACCEPT.video)
  r.closePicker()
  await settle()
  assert.equal(ui.text('upload-none'), 'No video chosen.')
  assert.equal(r.picker(), null, 'its input is gone')
  ui.tap('upload-choose')
  r.pick([VIDEO()])
  await settle()
  assert.equal(ui.at('upload-none'), null)
  assert.equal(ui.at('upload-chosen')!.querySelector('.fp-row-title')!.textContent, 'living-room.mp4')
  assert.equal(ui.at('upload-chosen')!.querySelector('.fp-row-meta')!.textContent, videoMeta(108_000, 1000))
  ui.tap('upload-change-chosen')
  r.closePicker()
  await settle()
  assert.equal(ui.at('upload-chosen')!.querySelector('.fp-row-title')!.textContent, 'living-room.mp4')
})

test('a file of the wrong kind is not taken', async () => {
  const r = rig()
  const ui = open(r)
  ui.tap('upload-choose')
  r.pick(photos(2))
  await settle()
  assert.equal(ui.at('upload-chosen'), null)
  assert.equal(ui.text('upload-none'), 'No video chosen.')
})

test('Saves as names the room and the place and Send asks for the room when none is named', async () => {
  const r = rig()
  const ui = open(r)
  ui.tap('upload-choose')
  r.pick([VIDEO()])
  await settle()
  ui.tap('upload-send')
  assert.equal(ui.at('upload-saves-done')!.textContent, 'Send to beta-red')
  assert.equal(ui.at('upload-saves-done')!.getAttribute('aria-disabled'), 'true', 'no room yet')
  assert.equal(r.sends.length, 0)
  ui.name('Living room')
  ui.tap('upload-change-place')
  await settle()
  assert.equal(ui.text('upload-place-name'), 'Workshop')
  ui.tap('upload-saves-done')
  await settle()
  assert.equal(ui.at('upload-saves')!.querySelector('.fp-row-title')!.textContent, 'Living room in Workshop')
  assert.deepEqual(r.targets.map((one) => [one.place?.name, one.name]), [['Workshop', 'Living room']])
  const { request } = r.sends[0]!
  assert.equal(request.route, '/ingest-video')
  assert.deepEqual(request.files.map((one) => [one.field, one.name]), [['video', 'living-room.mp4']])
  // The room's name goes with the scan, as it always did: a server names the scan by it (ownScanName sets it aside while
  // the scan is in that room), so an older server and a scan moved out of the room still have it.
  assert.deepEqual(request.fields, { name: 'Living room', projectId: 'p-work', areaId: 'room-1' })
})

test('opened for a room, it saves into that room without asking for its name again', async () => {
  // A Room page's Scan again where live scanning couldn't start: Video and Photos come in its place, for that room.
  const r = rig({ room: 'Hall' })
  const ui = open(r)
  assert.equal(ui.at('upload-saves')!.querySelector('.fp-row-title')!.textContent, 'Hall in Home')
  ui.tap('upload-choose')
  r.pick([VIDEO()])
  await settle()
  ui.tap('upload-send')
  await settle()
  assert.equal(ui.at('upload-saves-sheet'), null, 'Send asks for nothing')
  assert.deepEqual(r.targets.map((one) => [one.place?.name, one.name]), [['Home', 'Hall']])
  assert.deepEqual(r.sends[0]!.request.fields, { name: 'Hall', projectId: 'p-home', areaId: 'room-1' })
  // The room is a start: Change still names another.
  const other = rig({ room: 'Hall' })
  const page = open(other)
  page.tap('upload-change-saves')
  assert.equal((page.at('upload-room-name') as unknown as { value: string }).value, 'Hall')
})

test('sending says the bytes; sent, the page closes and the room opens', async () => {
  const r = rig()
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  r.sends[0]!.progress(120_000_000, 310_000_000)
  assert.equal(ui.text('upload-sending'), 'Sending to beta-red. 120 of 310 MB')
  assert.deepEqual(ui.pins(), ['Cancel'])
  r.sends[0]!.answer(sentAnswer)
  await settle()
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.sent.map((one) => [one.place?.name, one.areaId, one.answer.scanId]), [['Home', 'room-1', 'scan-1']])
})

test('Cancel stops the send and goes back to what was chosen; so does Back, which leaves the page the next time', async () => {
  const r = rig()
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  ui.tap('upload-cancel')
  await settle()
  assert.equal(r.sends[0]!.cancelled, true)
  assert.deepEqual(ui.pins(), ['Send to beta-red'])
  ui.tap('upload-send')
  await settle()
  await ui.back()
  assert.equal(ui.page.open, true)
  assert.equal(r.sends[1]!.cancelled, true)
  await ui.back()
  assert.equal(ui.page.open, false)
  assert.equal(r.sent.length, 0)
})

test('a send cancelled while its room is being made starts no request', async () => {
  const r = rig({ holdTarget: true })
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  ui.tap('upload-cancel')
  r.letTarget()
  await settle()
  assert.equal(r.sends.length, 0)
  assert.deepEqual(ui.pins(), ['Send to beta-red'])
})

test('closing an import on an account change ignores a queued online callback and pending place lookup', async () => {
  const r = rig({ kind: 'photos' })
  const ui = open(r)
  await ready(r, ui)
  r.online.now = false
  ui.tap('upload-send')
  const queued = r.online.listeners[0]!
  ui.page.close()
  assert.equal(r.online.listeners.length, 0)
  r.online.now = true
  queued()
  await settle()
  assert.equal(r.targets.length, 0)
  assert.equal(r.sends.length, 0)

  const held = rig({ holdTarget: true })
  const video = open(held)
  await ready(held, video)
  video.tap('upload-send')
  video.page.close()
  held.letTarget()
  await settle()
  assert.equal(held.sends.length, 0)
})

test('a successful upload racing an account change cannot reopen the previous room', async () => {
  const r = rig()
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  r.sends[0]!.answer(sentAnswer)
  ui.page.close()
  await settle()
  assert.equal(r.sends[0]!.cancelled, true)
  assert.equal(r.sent.length, 0)
})

test('offline it waits and sends by itself once the phone is back online', async () => {
  const r = rig()
  r.online.now = false
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  assert.equal(ui.text('upload-waiting'), UPLOAD_COPY.waiting)
  assert.equal(r.sends.length, 0)
  r.online.now = true
  for (const listener of r.online.listeners) listener()
  await settle()
  assert.equal(r.sends.length, 1)
  // Dropped before a byte was taken, with the phone offline again: it waits once more.
  r.online.now = false
  r.sends[0]!.answer({ kind: 'not-answering', status: 0, reached: false, error: null })
  await settle()
  assert.equal(ui.text('upload-waiting'), UPLOAD_COPY.waiting)
  ui.tap('upload-cancel')
  r.online.now = true
  for (const listener of r.online.listeners) listener()
  await settle()
  assert.equal(r.sends.length, 1, 'a cancelled wait sends nothing')
})

test('too big says so under what was chosen and offers no second try of the same video', async () => {
  const r = rig()
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  r.sends[0]!.answer({ kind: 'too-big', maxBytes: 1_500_000_000 })
  await settle()
  assert.equal(ui.at('upload-too-big')!.textContent, tooBig('video', 'beta-red'))
  assert.deepEqual(ui.pins(), [])
  ui.tap('upload-change-chosen')
  r.pick([VIDEO()])
  await settle()
  assert.equal(ui.at('upload-too-big'), null, 'another choice starts clean')
  assert.deepEqual(ui.pins(), ['Send to beta-red'])
})

test('no answer, busy and refused each say which, with the reason under Details', async () => {
  const cases: Array<[IngestAnswer, string, string, boolean]> = [
    [{ kind: 'not-answering', status: 502, reached: true, error: null }, 'upload-no-answer', noAnswer('beta-red'), true],
    [{ kind: 'busy' }, 'upload-busy', busyServer('beta-red'), true],
    [{ kind: 'refused', status: 422, error: 'no frames' }, 'upload-refused', refusedUpload('video', 'beta-red'), false],
  ]
  for (const [answer, id, words, again] of cases) {
    const r = rig()
    const ui = open(r)
    await ready(r, ui)
    ui.tap('upload-send')
    await settle()
    r.sends[0]!.answer(answer)
    await settle()
    assert.match(ui.text(id) ?? '', new RegExp(words.replace(/[.?]/g, '\\$&')))
    assert.equal(ui.pins().includes('Try again'), again, id)
    if (again) {
      ui.press('Try again')
      await settle()
      assert.equal(r.sends.length, 2)
    }
    ui.page.close()
  }
})

test("a place that couldn't be made is the server not answering and nothing is sent", async () => {
  const r = rig({ noTarget: true, place: null })
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  assert.ok(ui.at('upload-no-answer'))
  assert.equal(r.sends.length, 0)
})

test('where there are no places to save into it sends without one', async () => {
  const r = rig({ place: null })
  r.host.target = async () => ({ place: null, areaId: null })
  const ui = open(r)
  await ready(r, ui)
  ui.tap('upload-send')
  await settle()
  assert.deepEqual(r.sends[0]!.request.fields, { name: 'Living room' })
  r.sends[0]!.answer(sentAnswer)
  await settle()
  assert.deepEqual(r.sent.map((one) => [one.place, one.areaId]), [[null, null]])
})

test("a server that can't build says so and takes nothing", () => {
  const r = rig({ canBuild: false, film: true })
  const ui = open(r)
  assert.equal(ui.text('upload-cant-build'), "beta-red can't build rooms from a video yet.")
  assert.equal(ui.at('upload-film')!.getAttribute('aria-disabled'), 'true')
  assert.equal(ui.at('upload-choose')!.getAttribute('aria-disabled'), 'true')
  assert.equal(ui.at('upload-gives'), null, 'what it would give is not true here')
  assert.equal(ui.at('upload-saves'), null)
  ui.tap('upload-choose')
  assert.equal(r.picker(), null)
})

test('Photos takes many, says how many and sends them in order', async () => {
  const r = rig({ kind: 'photos', film: true })
  const ui = open(r)
  assert.equal(ui.at('upload-film'), null, 'filming is for Video')
  ui.tap('upload-choose')
  const input = r.picker() as unknown as { accept: string, multiple: boolean }
  assert.deepEqual([input.accept, input.multiple], ['image/jpeg,image/png,image/webp', true])
  r.closePicker()
  await settle()
  assert.equal(ui.text('upload-none'), 'No photos chosen.')
  await ready(r, ui)
  assert.equal(ui.at('upload-chosen')!.querySelector('.fp-row-title')!.textContent, '32 photos chosen.')
  ui.tap('upload-send')
  await settle()
  const { request } = r.sends[0]!
  assert.equal(request.route, '/ingest-photos')
  assert.equal(request.files.length, 32)
  assert.deepEqual([...new Set(request.files.map((one) => one.field))], ['files'])
  assert.equal(request.files[31]!.name, 'p31.jpg')
})

// ── Film now ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('Film now records, stops, plays back and makes the video the chosen one, named after the room', async () => {
  const r = rig({ film: true })
  const ui = open(r)
  ui.tap('upload-change-saves')
  ui.name('Living room')
  ui.tap('upload-saves-done')
  ui.tap('upload-film')
  await settle()
  assert.equal(ui.text('film-hint'), FILM_COPY.hint)
  assert.equal(ui.text('film-record'), 'Record')
  ui.tap('film-record')
  await settle()
  assert.equal(ui.text('film-record'), 'Stop')
  assert.equal(ui.at('film-timer')!.textContent, '0:00')
  ui.tap('film-record')
  await settle()
  assert.ok(ui.at('film-filmed'))
  ui.tap('film-use')
  await settle()
  assert.equal(ui.at('film'), null, 'the stage is gone')
  assert.equal(ui.at('upload-chosen')!.querySelector('.fp-row-title')!.textContent, 'living-room.webm')
  assert.match(ui.at('upload-chosen')!.querySelector('.fp-row-meta')!.textContent, /^48 s\. /)
  assert.deepEqual(r.camera, ['open', 'record', 'stop', 'release'])
})

test('a film the phone ends by itself is shown with a line that says so, and can be used', async () => {
  const r = rig({ film: true })
  const ui = open(r)
  ui.tap('upload-film')
  await settle()
  ui.tap('film-record')
  await settle()
  r.endFilm()
  await settle()
  assert.equal(ui.at('film')!.getAttribute('data-state'), 'review', 'the timer does not run on')
  assert.equal(ui.text('film-cut'), 'The recording stopped by itself. This is what was filmed.')
  assert.ok(ui.at('film-filmed'))
  assert.deepEqual(r.camera, ['open', 'record', 'stop'], 'and the live camera is not opened over it')
  ui.tap('film-again')
  await settle()
  ui.tap('film-record')
  await settle()
  ui.tap('film-record')
  await settle()
  assert.equal(ui.text('film-cut'), null, 'not over one that Stop ended')
  ui.tap('film-use')
  await settle()
  assert.ok(ui.at('upload-chosen'))
})

test('a recording with nothing in it says so before the camera opens again', async () => {
  const r = rig({ film: true })
  r.clip = null
  const ui = open(r)
  ui.tap('upload-film')
  await settle()
  ui.tap('film-record')
  await settle()
  ui.tap('film-record')
  await settle()
  assert.match(r.fakeDoc.body.textContent, /Nothing was filmed\. Film again\./)
  assert.equal(ui.text('film-record'), 'Record')
  assert.deepEqual(r.camera, ['open', 'record', 'stop', 'open'])
})

test('a camera let go while Record waits for it does not count as filming', async () => {
  const r = rig({ film: true })
  const camera = r.host.film!
  // Let go while it opened again: refused, with nothing to say.
  r.host.film = () => ({ ...camera(), record: async () => '' })
  const ui = open(r)
  ui.tap('upload-film')
  await settle()
  ui.tap('film-record')
  await settle()
  assert.equal(ui.at('film')!.getAttribute('data-state'), 'refused')
})

test('Back while filming is Stop, and the next Back asks before the film goes, since it is nowhere else', async () => {
  const r = rig({ film: true })
  const ui = open(r)
  ui.tap('upload-film')
  await settle()
  ui.tap('film-record')
  await settle()
  await ui.back()
  assert.ok(ui.at('film-use'), 'what was filmed shows')
  await ui.back()
  assert.match(r.fakeDoc.body.textContent, /Discard this video\?/)
  ui.press('Keep it')
  await ui.settled()
  assert.ok(ui.at('film-use'), 'and stays')
  await ui.back()
  ui.press('Discard video')
  await ui.settled()
  assert.equal(ui.at('film'), null)
  assert.equal(ui.page.open, true)
  assert.equal(ui.at('upload-chosen'), null)
})

test('closing the tab asks from the moment it films until the video is sent or discarded', async () => {
  const r = rig({ film: true })
  const ui = open(r)
  const closingTab = () => r.fakeDoc.defaultView!.fire('beforeunload').defaultPrevented
  ui.tap('upload-film')
  await settle()
  assert.equal(closingTab(), false, 'nothing filmed yet')
  ui.tap('film-record')
  await settle()
  assert.equal(closingTab(), true, 'filming')
  ui.tap('film-record')
  await settle()
  assert.equal(closingTab(), true, 'filmed')
  ui.tap('film-use')
  await settle()
  assert.equal(closingTab(), true, 'chosen and not sent')
  await ui.back()
  ui.press('Discard video')
  await ui.settled()
  assert.equal(closingTab(), false, 'a closed page asks nothing')
})

test('leaving a video filmed here asks first, since it is nowhere else; a chosen one just goes', async () => {
  const r = rig({ film: true })
  const ui = open(r)
  ui.tap('upload-film')
  await settle()
  ui.tap('film-record')
  await settle()
  ui.tap('film-record')
  await settle()
  ui.tap('film-use')
  await settle()
  await ui.back()
  assert.equal(ui.page.open, true)
  ui.press('Keep it')
  await settle()
  assert.equal(ui.page.open, true)
  await ui.back()
  ui.press('Discard video')
  await ui.settled()
  assert.equal(ui.page.open, false)
})

// ── The room afterwards ────────────────────────────────────────────────────────────────────────────────────────────

const ROOMS = {
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }, { areaId: 'hall', name: 'Hall', kind: 'room' }],
  createdAt: 1,
  updatedAt: 1,
} as unknown as Project

function scan(scanId: string, extra: Partial<ScanManifest> = {}): ScanManifest {
  return { scanId, filename: `${scanId}.glb`, areaId: 'living', capturedAt: '2026-12-14T21:20:00Z', status: 'processing', ...extra } as unknown as ScanManifest
}

function model(scans: ScanManifest[], jobs: Array<Partial<WorldJob>> = [], inventory: InventoryThing[] = []): RoomModel {
  const world = { worldId: 'w', projectId: 'home', scans: [...scans, scan('hall-1', { areaId: 'hall', status: 'ready' })], things: [], jobs, editPatches: [], comments: [] } as unknown as WorldProject
  const stages = readServerStages({ pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] })
  return roomModel({ place: ROOMS, world, roomId: 'living', inventory, stages })!
}

test('a room is shape only while every scan in it came from pictures with no distance measured', () => {
  assert.equal(shapeOnly([scan('a', { source: 'video-ingest' })]), true)
  assert.equal(shapeOnly([scan('a', { source: 'photo-ingest' }), scan('b', { source: 'station-dome' })]), true)
  assert.equal(shapeOnly([scan('a', { source: 'station-dome', measured: true })]), false, 'a tripod with a distance has its true size')
  assert.equal(shapeOnly([scan('a', { source: 'video-ingest' }), scan('b')]), false, 'a walk gives the room its size')
  assert.equal(shapeOnly([scan('a', { source: 'session-stream' })]), false)
  assert.equal(shapeOnly([]), false)
})

test("a scan made from pictures says what from and has something to open once the server has built it", () => {
  const fresh = model([scan('a', { source: 'photo-ingest', keyframeCount: 32, droppedBlurry: 3 })], [{ jobId: 'j', scanId: 'a', type: 'lingbot-map-reconstruct', status: 'queued' }])
  assert.deepEqual(fresh.scans[0]!.upload, { from: 'photos', pictures: 32, droppedBlurry: 3 })
  assert.equal(fresh.scans[0]!.built, false)
  assert.equal(fresh.room.building, true)
  assert.equal(model([scan('a', { source: 'photo-ingest', status: 'ready' })]).scans[0]!.built, true, 'a job wrote its 3D file')
  assert.equal(model([scan('a', { source: 'photo-ingest' })], [{ jobId: 'j', scanId: 'a', type: 'lingbot-map-reconstruct', status: 'completed' }]).scans[0]!.built, true, 'a model beside it')
  assert.equal(model([scan('a', { source: 'photo-ingest' })], [{ jobId: 'j', scanId: 'a', type: 'lingbot-map-reconstruct', status: 'completed', outcome: 'skipped' }]).scans[0]!.built, false, 'a skipped job built nothing')
  assert.equal(model([scan('a')]).scans[0]!.built, true, 'a walk')
  assert.deepEqual(uploadLines('photos', 32, 3), ['From 32 photos.', '3 blurry photos skipped.'])
  assert.deepEqual(uploadLines('photos', 1, 1), ['From 1 photo.', '1 blurry photo skipped.'])
  assert.deepEqual(uploadLines('video', 48, 0), ['From a video.'])
  assert.equal(roomMeta(Date.parse('2026-12-14T21:20:00'), null, Date.parse('2026-12-14T22:00:00')), 'Scanned today at 21:20.')
  assert.equal(buildingShape('beta-red'), "Building the room's shape on beta-red.")
})

async function roomPage(view: Partial<RoomPageView> & { model: RoomModel }, photo: string | null = 'blob:photo', more: Partial<RoomPageHandlers> = {}) {
  const fakeDoc = new FakeDocument()
  const asked: string[] = []
  const handlers = new Proxy({ roomPhoto: async (id: string) => { asked.push(id); return photo }, ...more } as Partial<RoomPageHandlers>, {
    get: (target, key) => (key in target ? target[key as keyof RoomPageHandlers] : () => {}),
  }) as RoomPageHandlers
  const full: RoomPageView = { placeName: 'Home', serverName: 'beta-red', offline: false, canTryAgain: false, thingsLoading: false, canEdit: true, photosOn: false, now: Date.parse('2026-12-14T22:00:00Z'), ...view }
  const history = new FakeHistory()
  const page = openRoomPage(asDocument(fakeDoc), full, handlers, createBackStack(history, history))
  opened.push(page)
  await settle()
  return { page, fakeDoc, asked, full, at: (id: string) => fakeDoc.getElementById(id) }
}

test("a room's Download waits for the server to have the scan's 3D file, which a LingBot-Map cloud alone doesn't make", async () => {
  const cloud: Array<Partial<WorldJob>> = [{ jobId: 'j', scanId: 'a', type: 'lingbot-map-reconstruct', status: 'completed' }]
  const video = model([scan('a', { source: 'video-ingest' })], cloud)
  assert.deepEqual([video.scans[0]!.built, video.scans[0]!.file], [true, false], 'something to look at and no file to give')
  const made = model([scan('a', { source: 'video-ingest', status: 'ready' })], cloud)
  assert.deepEqual([made.scans[0]!.built, made.scans[0]!.file], [true, true], 'a job wrote its 3D file')
  const words = (doc: FakeDocument): string[] => {
    const menus = doc.body.querySelectorAll('[role="menu"]')
    return menus[menus.length - 1]!.querySelectorAll('[role="menuitem"]').map((item) => item.textContent.replace(/\s+/g, ' ').trim())
  }
  // The menus open on the page's back stack, which is window.history's.
  const history = new FakeHistory()
  Object.assign(globalThis, { window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} } })
  try {
    for (const [shown, offered] of [[video, false], [made, true]] as const) {
      const { at, fakeDoc } = await roomPage({ model: shown })
      at('room-page-more')!.click()
      assert.equal(words(fakeDoc).includes(ROOM_COPY.download), offered, "the room's More")
      fakeDoc.body.querySelector('#room-page-scans .fp-bar-btn')!.click()
      assert.equal(words(fakeDoc).includes(ROOM_COPY.download), offered, "the scan's More")
    }
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
  // Someone who can only look has nothing in More until there is a file to download.
  const hidden = async (model: RoomModel): Promise<boolean[]> => {
    const { at, fakeDoc } = await roomPage({ model, canEdit: false })
    return [at('room-page-more'), fakeDoc.body.querySelector('#room-page-scans .fp-bar-btn')].map((more) => (more as unknown as { hidden: boolean }).hidden)
  }
  assert.deepEqual(await hidden(video), [true, true], "the room's More and the scan's")
  assert.deepEqual(await hidden(made), [false, false])
})

test('the page of a shape-only room shows its photo in place of a plan, names nothing and puts Scan again at the foot', async () => {
  const building = model([scan('a', { source: 'photo-ingest', keyframeCount: 32, droppedBlurry: 3 })], [{ jobId: 'j', scanId: 'a', type: 'lingbot-map-reconstruct', status: 'processing' }])
  const { page, full, at, asked, fakeDoc } = await roomPage({ model: building })
  assert.equal(at('room-page-plan'), null)
  assert.equal(at('room-page-shape-only')!.textContent, 'Shape only, size not measured.')
  assert.deepEqual(asked, ['a'])
  const img = at('room-page-photo')!.querySelector('img')! as unknown as { src: string, alt: string, hidden: boolean }
  assert.deepEqual([img.src, img.alt, img.hidden], ['blob:photo', photoOf('Living room'), false])
  assert.equal(at('room-page-news')!.textContent, "Building the room's shape on beta-red.")
  assert.equal(at('room-page-pill'), null, 'nothing to line it up by')
  assert.equal(at('room-page-not-lined-up'), null)
  assert.equal(at('room-page-look'), null, 'nothing to look at yet')
  assert.equal(at('room-page-make'), null)
  assert.equal(at('room-page-no-things')!.textContent, ROOM_COPY.noThings + ROOM_COPY.onlyNamedLive)
  assert.deepEqual(at('room-page-scans')!.querySelectorAll('.fp-row-meta').map((one) => one.textContent), ['From 32 photos.', '3 blurry photos skipped.'])
  const foot = fakeDoc.body.querySelector('#room-page .fp-pinned')!
  assert.equal(foot.querySelector('.fp-btn-label')!.textContent, 'Scan again')
  assert.match(foot.querySelector('button')!.className, /is-primary/)
  // Built: there is something to look at and the photo is not read again.
  page.update({ ...full, model: model([scan('a', { source: 'photo-ingest', status: 'ready' })]) })
  await settle()
  assert.ok(at('room-page-look'))
  assert.ok(at('room-page-make'))
  assert.deepEqual(asked, ['a'])
  // A walk in the same room: its plan and Scan again back beside Look around.
  page.update({ ...full, model: model([scan('a', { source: 'photo-ingest', status: 'ready' }), scan('b', { status: 'ready' })]) })
  assert.ok(at('room-page-plan'))
  assert.equal(at('room-page-photo'), null)
  assert.equal((foot as unknown as { hidden: boolean }).hidden, true)
})

test('offline, the page that still shows its things from the last visit says so and one with no copy says they show later', async () => {
  // The page read the room once: it keeps that copy of its things while the server is away.
  const sofa: InventoryThing = { id: 'a:sofa:lod', label: 'sofa', labelSource: 'person', description: null, confidence: 0.9, position: { x: 0, y: 0, z: 0 }, size: 2, scanId: 'a', scanIds: ['a'], photo: null }
  const copy = model([scan('a', { status: 'ready' })], [], [sofa])
  assert.equal(copy.things?.sure.length, 1)
  const { at } = await roomPage({ model: copy, offline: true })
  assert.equal(at('room-page-news')!.textContent, "Can't reach beta-red now. What you see is from your last visit and may have changed. Notes and what it can make show when it's back.")
  assert.ok(at('room-page-things'), 'the copy is still shown')
  // Add a thing opens the 3D view, which reads the room from the server.
  assert.equal(at('room-page-add-thing') === null, true, 'no Add a thing offline')
  // Never read: nothing is shown, so the things are among what shows when the server is back.
  const none = roomModel({ place: ROOMS, world: null, roomId: 'living' })!
  assert.equal(none.things, null)
  const empty = await roomPage({ model: none, offline: true })
  assert.equal(empty.at('room-page-news')!.textContent, "Can't reach beta-red now. Its things, notes and what it can make show when it's back.")
  assert.equal(empty.at('room-page-things'), null)
})

test('offline the page has no way into the 3D view, as Home has none; Scan again stays', async () => {
  // A thing whose spot wasn't found: its Place it opens the 3D view to place it.
  const curtain: InventoryThing = { id: 'a:curtain:lod', label: 'curtain', labelSource: 'person', description: null, confidence: 0.9, position: null, size: 1, scanId: 'a', scanIds: ['a'], photo: null }
  const room = model([scan('a', { status: 'ready' })], [], [curtain])
  const placeIt = (page: Awaited<ReturnType<typeof roomPage>>) => page.at('room-page-check')!.querySelectorAll('button').filter((button) => button.textContent === ROOM_COPY.placeIt)
  const online = await roomPage({ model: room })
  assert.ok(online.at('room-page-look'), 'online it looks around')
  assert.ok(online.at('room-page-scans')!.querySelector('.fp-room-scan-acts .fp-btn'), 'online a scan opens')
  assert.ok(online.at('room-page-line-up'), 'online it lines up')
  assert.equal(placeIt(online).length, 1, 'online the thing can be placed')
  const away = await roomPage({ model: room, offline: true })
  // A boolean, so a failure names no element: printing the fake page's tree would take the run down.
  assert.equal(away.at('room-page-look') === null, true, 'the 3D view reads the room from the server')
  assert.equal(away.at('room-page-scans')!.querySelector('.fp-room-scan-acts .fp-btn') === null, true, "a scan's Open is the 3D view too")
  assert.ok(away.at('room-page-check'), 'the thing is still listed')
  assert.equal(placeIt(away).length, 0, 'Place it is the 3D view too')
  assert.ok(away.at('room-page-not-lined-up'), 'the line stays')
  assert.equal(away.at('room-page-line-up') === null, true, "Line up is the 3D view's Edit tab")
  assert.ok(away.at('room-page-scan-again'), 'a walk can be kept on the phone')
  // Signed out the page couldn't read the room either, so it is the same until Sign in.
  const signedOut = await roomPage({ model: room, offline: 'sign-in' })
  assert.ok(signedOut.at('room-page-sign-in'), 'the way back in')
  assert.equal(signedOut.at('room-page-look') === null, true, 'no Look around in 3D signed out')
  assert.equal(signedOut.at('room-page-scans')!.querySelector('.fp-room-scan-acts .fp-btn') === null, true, 'no Open signed out')
  assert.equal(placeIt(signedOut).length, 0, 'no Place it signed out')
  assert.ok(signedOut.at('room-page-not-lined-up'), 'the line stays signed out')
  assert.equal(signedOut.at('room-page-line-up') === null, true, 'no Line up signed out')
})

test("the can't-reach line has Home's Try again while the phone is online, once at a time; none offline or signed out", async () => {
  const room = model([scan('a', { status: 'ready' })])
  let tries = 0
  let answer = (): void => {}
  const away = await roomPage({ model: room, offline: true, canTryAgain: true }, null, {
    tryAgain: () => new Promise<void>((resolve) => { tries += 1; answer = resolve }),
  })
  const again = () => away.at('room-page-news')!.querySelector('#room-page-try-again')
  assert.equal(again()?.textContent, SERVER_PROBLEM_COPY.tryAgain, "on the can't-reach line")
  again()!.click()
  await settle()
  // Booleans, so a failure names no element: printing the fake page's tree would take the run down.
  assert.equal(again()?.textContent === SERVER_PROBLEM_COPY.trying, true, 'it says so while it asks')
  again()!.click()
  await settle()
  assert.equal(tries, 1, 'a second press waits for the first')
  answer()
  await settle()
  await settle()
  assert.equal(again()?.textContent === SERVER_PROBLEM_COPY.tryAgain, true, 'still away, it can be asked again')
  const offline = await roomPage({ model: room, offline: true })
  assert.equal(offline.at('room-page-try-again') === null, true, 'offline the network coming back reads it again')
  const signedOut = await roomPage({ model: room, offline: 'sign-in', canTryAgain: true })
  assert.equal(signedOut.at('room-page-try-again') === null, true, 'signed out the way back is Sign in')
  const read = await roomPage({ model: room, canTryAgain: true })
  assert.equal(read.at('room-page-try-again') === null, true, 'a room the page read has nothing to try again')
})

test('a tripod room with a distance keeps its plan, says what is being built and names nothing', async () => {
  const job = { jobId: 'j', scanId: 'a', type: 'colmap-poses', status: 'processing' } as const
  const building = model([scan('a', { source: 'station-dome', measured: true, keyframeCount: 24 })], [job])
  assert.deepEqual([building.fromPictures, building.shapeOnly, building.buildingShape], [true, false, true])
  const { page, full, at, asked, fakeDoc } = await roomPage({ model: building })
  assert.ok(at('room-page-plan'), 'its size is known')
  assert.equal(at('room-page-shape-only'), null)
  assert.deepEqual(asked, [])
  assert.equal(at('room-page-news')!.textContent, "Building the room's shape on beta-red.")
  assert.equal(at('room-page-look'), null, 'nothing to look at yet')
  assert.equal(at('room-page-no-things')!.textContent, ROOM_COPY.noThings + ROOM_COPY.onlyNamedLive)
  assert.equal(fakeDoc.body.querySelector('#room-page .fp-pinned')!.querySelector('.fp-btn-label')!.textContent, 'Scan again')
  // A video sent to a room that has been walked: the room is the walk's and the news is the video's.
  const both = model([scan('v', { source: 'video-ingest' }), scan('w', { status: 'ready' })], [{ ...job, scanId: 'v', type: 'lingbot-map-reconstruct' }])
  assert.deepEqual([both.fromPictures, both.shapeOnly, both.buildingShape], [false, false, true])
  page.update({ ...full, model: both })
  assert.equal(at('room-page-news')!.textContent, "Building the room's shape on beta-red.")
  assert.ok(at('room-page-look'))
  // The walk's own model being built is the 3D model.
  page.update({ ...full, model: model([scan('w', { status: 'ready' })], [{ ...job, scanId: 'w', type: 'lingbot-map-reconstruct' }]) })
  assert.equal(at('room-page-news')!.textContent, 'Building the 3D model on beta-red.')
})

test("with no picture to show the line stays and a person who can't scan here gets no Scan again", async () => {
  const { at, fakeDoc } = await roomPage({ model: model([scan('a', { source: 'video-ingest' })]), canEdit: false }, null)
  assert.equal((at('room-page-photo') as unknown as { hidden: boolean }).hidden, true)
  assert.ok(at('room-page-shape-only'))
  assert.equal(at('room-page-scan-again'), null)
  assert.equal((fakeDoc.body.querySelector('#room-page .fp-pinned') as unknown as { hidden: boolean }).hidden, true)
})

test("a walk too short to build offers no Download: the server skipped its solve and made it no 3D file", async () => {
  // As the server leaves a five-frame headset walk: the name its file would have had, marked for a rescan, and the
  // camera solve recorded as skipped.
  const walk = scan('a', { sessionId: 'a', source: 'quest-passthrough', status: 'needs-rescan' })
  const skipped: Partial<WorldJob> = {
    jobId: 'j', scanId: 'a', type: 'colmap-poses', status: 'completed', outcome: 'skipped',
    artifacts: [{ type: 'colmap-poses-skip', label: 'COLMAP run skipped', metadata: { skippedReason: 'only 5 camera frame(s)' } }],
  }
  const short = model([walk], [skipped])
  assert.deepEqual([short.scans[0]!.built, short.scans[0]!.file], [true, false])
  // A solve that wrote the file lists it, and a scan sent with its own file has it.
  const solved: Partial<WorldJob> = { ...skipped, jobId: 'k', outcome: undefined, artifacts: [{ type: 'scan-glb', label: 'x', url: '/scans/a.glb' }] }
  assert.equal(model([walk], [skipped, solved]).scans[0]!.file, true, 'a later solve wrote it')
  assert.equal(model([{ ...walk, filename: '1800000000000_porch.glb' }], [skipped]).scans[0]!.file, true, 'sent with its file')
  assert.equal(model([walk]).scans[0]!.file, true, 'another reason to scan again leaves the file that is there')
  // A server without COLMAP skips the solve of every walk and leaves it processing, with no file either.
  assert.equal(model([{ ...walk, status: 'processing' }], [{ ...skipped, artifacts: [{ type: 'colmap-poses-skip', label: 'COLMAP run skipped' }] }]).scans[0]!.file, false, 'no COLMAP')
  const words = (doc: FakeDocument): string[] => {
    const menus = doc.body.querySelectorAll('[role="menu"]')
    return menus[menus.length - 1]!.querySelectorAll('[role="menuitem"]').map((item) => item.textContent.replace(/\s+/g, ' ').trim())
  }
  // The menus open on the page's back stack, which is window.history's.
  const history = new FakeHistory()
  Object.assign(globalThis, { window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} } })
  try {
    const { at, fakeDoc } = await roomPage({ model: short })
    at('room-page-more')!.click()
    assert.deepEqual(words(fakeDoc), [ROOM_COPY.rename, ROOM_COPY.removeRoom], "the room's More")
    fakeDoc.body.querySelector('#room-page-scans .fp-bar-btn')!.click()
    assert.deepEqual(words(fakeDoc), [ROOM_COPY.deleteScan], "the scan's More")
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
  // Someone who can only look has nothing in either More.
  const { at, fakeDoc } = await roomPage({ model: short, canEdit: false })
  assert.deepEqual([at('room-page-more'), fakeDoc.body.querySelector('#room-page-scans .fp-bar-btn')].map((more) => (more as unknown as { hidden: boolean }).hidden), [true, true])
})
