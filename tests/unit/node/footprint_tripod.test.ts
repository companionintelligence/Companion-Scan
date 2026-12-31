/**
 * Tripod (A27, docs/factory/29-footprint-redesign/0014): the words against the design, the page's steps, the stepper,
 * the distance field, the sender's answers and its body, and the page itself over a fake camera, store and server:
 * three spots with a distance, Discard, Continue later, Send, refused, too big, busy, not answering, a kept capture and a
 * read-only page.
 */
import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { addPhotos, beginSweep, createStationCapture, endSweep, nextSpot, skipDistance } from '../../../src/capture/station-capture.ts'
import {
  ingestBody,
  ingestBytes,
  readIngestAnswer,
  sendIngest,
  type IngestAnswer,
  type IngestRequest,
  type IngestXhr,
} from '../../../src/capture/ingest-send.ts'
import { cameraRefusal, sweepEndNotice } from '../../../src/capture/sweep-cadence.ts'
import { newSpotKey, tripodMetaOf } from '../../../src/capture/tripod-persistence.ts'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { TRIPOD_SEEN_KEY } from '../../../src/shared/storage-keys.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import {
  currentSpotNumber,
  openTripodPage,
  readDistanceField,
  stepperTiles,
  tripodView,
  type TripodCameraEvents,
  type TripodHost,
  type TripodSent,
} from '../../../src/ui/fp/tripod.ts'
import {
  cantBuildTripod,
  discardSpotBody,
  discardSpotTitle,
  howItWorks,
  measuredLine,
  megabytes,
  notAnswering,
  photosFromSpot,
  photosFromSpots,
  refusedSpots,
  sendingPhotos,
  sendTo,
  spotDoneMove,
  spotNotDone,
  spotOf,
  spotRow,
  spotsBeforeSend,
  spotsReady,
  startSpot,
  TRIPOD_COPY,
  tripodRow,
} from '../../../src/ui/fp/tripod-copy.ts'
import { busyServer, tooBig } from '../../../src/ui/fp/upload-copy.ts'
import type { Project } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeEvent, FakeHistory } from '../../support/fake-dom.ts'

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("Tripod's words are the design's (A27 to A27f)", () => {
  assert.equal(TRIPOD_COPY.title, 'Tripod')
  assert.equal(TRIPOD_COPY.readyHead, 'Stand the tripod where it sees most of the room')
  assert.equal(TRIPOD_COPY.readyBody, 'Spread the spots around the room, away from a straight line. Include the floor and ceiling at each spot. Step out of view.')
  assert.equal(TRIPOD_COPY.turningHead, 'Turning. Stay out of view.')
  assert.equal(TRIPOD_COPY.turningBody, 'Turn in small steps, pausing for each photo. Tilt down to the floor and up to the ceiling. Keep wall edges in view.')
  assert.equal(TRIPOD_COPY.moveBody, 'Carry it a few steps to where it sees the room from another side.')
  assert.equal(TRIPOD_COPY.distanceTitle, 'How far apart are spot 1 and spot 2?')
  assert.equal(TRIPOD_COPY.distanceBody, 'Measure along the floor. This helps set the scale if the scan can tell the two spots apart.')
  assert.equal(TRIPOD_COPY.distanceUnits, 'Metres and centimetres. Feet would make the room about three times too big.')
  assert.equal(TRIPOD_COPY.distanceHow, 'A tape is best. A normal step is about three quarters of a metre.')
  assert.equal(TRIPOD_COPY.skipped, 'Right shape, size not known. Measuring spot 1 to spot 2 changes that.')
  assert.equal(TRIPOD_COPY.saved, 'Saved. Open Tripod to carry on.')
  assert.equal(TRIPOD_COPY.atMost(8), '8 spots is as far as this goes. Send it.')
  assert.equal(TRIPOD_COPY.newHome, 'Home (new)')
  assert.equal(
    howItWorks('beta-red'),
    "A phone on a tripod scans the room from a few spots. It needs no live scanning, so it works on phones that can't scan as you walk. beta-red builds the room's shape from the photos but names nothing in it. Its size is known only if you measure one distance. 3\u00a0spots is the least that works. 5 is what we test with.",
  )
  assert.equal(spotOf(2, 5), 'Spot 2 of 5')
  assert.equal(photosFromSpot(6), '6 photos from this spot')
  assert.equal(photosFromSpot(1), '1 photo from this spot')
  assert.equal(spotNotDone(3), "Spot 3 isn't done yet. Turn it again and stop now and then.")
  assert.equal(spotDoneMove(2), 'Spot 2 done. Move the tripod.')
  assert.equal(spotsBeforeSend(2, 3), '2 of 3 spots. 1 more before you can send.')
  assert.equal(spotRow(1, 5), 'Spot 1. 5 photos.')
  assert.equal(startSpot(3), 'Start spot 3')
  assert.equal(measuredLine(2.4), 'Distance saved for scaling. Spot 1 to spot 2 is 2.40 m.')
  assert.equal(spotsReady(3), '3 spots ready to send')
  assert.equal(photosFromSpots(17, 3), '17 photos from 3 spots.')
  assert.equal(sendTo('beta-red'), 'Send to beta-red')
  assert.equal(sendingPhotos(17, 'beta-red', 9, 24), 'Sending 17 photos to beta-red. 9 of 24 MB')
  assert.equal(refusedSpots('beta-red'), "beta-red couldn't build a room from these spots. Add a spot that sees the room from another side, then send again.")
  assert.equal(notAnswering('beta-red'), "beta-red isn't answering. Scans save on this phone and send when it's back.")
  assert.equal(cantBuildTripod('beta-red'), "beta-red can't build rooms from tripod photos yet.")
  assert.equal(discardSpotTitle(2), 'Discard spot 2?')
  assert.equal(discardSpotBody(6), 'Its 6 photos are deleted from this phone.')
  assert.equal(tripodRow(2, 3), 'Tripod scan, 2 of 3 spots')
  assert.equal(tripodRow(4, 3), 'Tripod scan, 4 spots')
  assert.equal(megabytes(0), 0)
  assert.equal(megabytes(1), 1, 'a byte reads as 1 MB, not 0')
  assert.equal(megabytes(24_400_000), 24)
  assert.equal(TRIPOD_SEEN_KEY, 'companion-scan-tripod-seen')
})

// ── The page's model ───────────────────────────────────────────────────────────────────────────────────────────────

test('the page draws ready, turning, nothing taken, move and send from the capture', () => {
  let state = createStationCapture()
  assert.equal(tripodView(state), 'ready')
  assert.equal(currentSpotNumber(state), 1)
  state = beginSweep(state)
  assert.equal(tripodView(state), 'turning')
  state = endSweep(state)
  assert.equal(tripodView(state), 'nothing', 'a turn that took nothing')
  assert.equal(currentSpotNumber(state), 1)
  for (let spot = 1; spot <= 3; spot += 1) {
    state = addPhotos(beginSweep(state), 5)
    state = endSweep(state)
    if (spot < 3) {
      assert.equal(tripodView(state), 'move')
      assert.equal(currentSpotNumber(state), spot + 1, 'the stepper rings the spot Start spot begins')
      state = nextSpot(state)
    }
  }
  assert.equal(tripodView(state), 'send')
  assert.equal(currentSpotNumber(state), null, 'the send step shows no step line')
})

test('the stepper has five tiles until a fifth spot is done, then eight', () => {
  assert.deepEqual([0, 1, 4, 5, 7, 8].map(stepperTiles), [5, 5, 5, 8, 8, 8])
})

test("the distance is one field in metres: a comma reads as a point, and only what readSpotDistance takes is read", () => {
  assert.equal(readDistanceField('2,4'), 2.4)
  assert.equal(readDistanceField('2.40'), 2.4)
  assert.equal(readDistanceField('0.4'), null, 'under half a metre')
  assert.equal(readDistanceField('26'), null, 'over 25 m')
  assert.equal(readDistanceField(''), null)
  assert.equal(readDistanceField('two'), null)
})

test('a server builds rooms from a tripod when its colmap-poses stage is ready', () => {
  assert.equal(readServerStages({ pipelines: [{ id: 'colmap-poses', status: 'ready' }] })?.tripods, true)
  assert.equal(readServerStages({ pipelines: [{ id: 'colmap-poses', status: 'skipped' }] })?.tripods, false)
})

test('a kept capture remembers its room and its place', () => {
  const state = endSweep(addPhotos(beginSweep(createStationCapture()), 4))
  const meta = tripodMetaOf(state, ['spot-a'], 1000, { roomName: 'Kitchen', projectId: 'p-2' })
  assert.equal(meta.roomName, 'Kitchen')
  assert.equal(meta.projectId, 'p-2')
  const bare = tripodMetaOf(state, ['spot-a'], 1000, { roomName: null, projectId: null })
  assert.equal('roomName' in bare, false)
  assert.equal('projectId' in bare, false)
})

// ── The sender ─────────────────────────────────────────────────────────────────────────────────────────────────────

test("an ingest answer says what happened: sent, too big, busy, refused or not answering", () => {
  assert.deepEqual(readIngestAnswer(202, JSON.stringify({ sessionId: 's', scanId: 'c', jobId: 'j', frameCount: 17, droppedBlurry: 3 })), {
    kind: 'sent', scanId: 'c', sessionId: 's', frameCount: 17, droppedBlurry: 3, warning: '3 blurry photos skipped.',
  })
  assert.deepEqual(readIngestAnswer(202, JSON.stringify({ droppedBlurry: 1, warnings: [null, '  ', '  Same view. ', 'Another warning'] })), {
    kind: 'sent', scanId: null, sessionId: null, frameCount: null, droppedBlurry: 1, warning: '1 blurry photo skipped. Same view.',
  })
  assert.deepEqual(readIngestAnswer(413, JSON.stringify({ error: 'too big', maxBytes: 2_000_000_000 })), { kind: 'too-big', maxBytes: 2_000_000_000 })
  assert.deepEqual(readIngestAnswer(503, ''), { kind: 'busy' })
  assert.deepEqual(readIngestAnswer(422, JSON.stringify({ error: 'one spot' })), { kind: 'refused', status: 422, error: 'one spot' })
  assert.deepEqual(readIngestAnswer(502, '<html>'), { kind: 'not-answering', status: 502, reached: true, error: null })
  assert.deepEqual(readIngestAnswer(500, '', false), { kind: 'not-answering', status: 500, reached: false, error: null })
  assert.equal(readIngestAnswer(500, '', true).kind, 'refused', 'a 500 after the body went is the server refusing it')
})

const request = (): IngestRequest => ({
  route: '/ingest-photos',
  files: [
    { field: 'files', file: new Blob(['aaaa']), name: 'a.jpg' },
    { field: 'files', file: new Blob(['bbbbbb']), name: 'b.jpg' },
  ],
  fields: { name: 'Living room', stations: '[0,1]' },
})

test('the body carries the files, then the fields, under the names the routes read', () => {
  const form = ingestBody(request())
  assert.deepEqual([...form.keys()], ['files', 'files', 'name', 'stations'])
  assert.equal(form.get('name'), 'Living room')
  assert.equal(ingestBytes(request()), 10)
})

class FakeXhr implements IngestXhr {
  status = 0
  responseText = ''
  opened: string | null = null
  sent: FormData | null = null
  aborted = false
  private listeners = new Map<string, Array<() => void>>()
  private progress: Array<(event: { loaded: number, total: number, lengthComputable: boolean }) => void> = []
  readonly upload = { addEventListener: (_type: 'progress', listener: (event: { loaded: number, total: number, lengthComputable: boolean }) => void) => { this.progress.push(listener) } }
  open(_method: 'POST', url: string): void { this.opened = url }
  send(body: FormData): void { this.sent = body }
  abort(): void {
    this.aborted = true
    this.fire('abort')
  }
  addEventListener(type: 'load' | 'error' | 'abort' | 'timeout', listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
  bytes(loaded: number, total: number): void {
    for (const listener of this.progress) listener({ loaded, total, lengthComputable: true })
  }
  answer(status: number, text: string): void {
    this.status = status
    this.responseText = text
    this.fire('load')
  }
}

test("a send reports the request's own bytes and reads its answer", async () => {
  const xhr = new FakeXhr()
  const seen: Array<[number, number]> = []
  const send = sendIngest(() => xhr, 'https://beta-red/ingest-photos', request(), (sent, of) => seen.push([sent, of]))
  assert.equal(xhr.opened, 'https://beta-red/ingest-photos')
  assert.ok(xhr.sent instanceof FormData)
  xhr.bytes(4, 10)
  xhr.bytes(10, 10)
  xhr.answer(202, JSON.stringify({ scanId: 'c', frameCount: 2 }))
  assert.equal((await send.answer).kind, 'sent')
  assert.deepEqual(seen, [[4, 10], [10, 10]])
})

test("Cancel aborts the request, and a request that never reached the server says so", async () => {
  const cancelled = new FakeXhr()
  const one = sendIngest(() => cancelled, '/ingest-photos', request())
  one.cancel()
  assert.equal(cancelled.aborted, true)
  assert.deepEqual(await one.answer, { kind: 'cancelled' })

  const offline = new FakeXhr()
  const two = sendIngest(() => offline, '/ingest-photos', request())
  offline.fire('error')
  assert.deepEqual(await two.answer, { kind: 'not-answering', status: 0, reached: false, error: null })

  const dropped = new FakeXhr()
  const three = sendIngest(() => dropped, '/ingest-photos', request())
  dropped.bytes(3, 10)
  dropped.fire('error')
  assert.deepEqual(await three.answer, { kind: 'not-answering', status: 0, reached: true, error: null })
})

// ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────────

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const HOME: Project = { projectId: 'p-home', name: 'Home' } as Project
const WORKSHOP: Project = { projectId: 'p-work', name: 'Workshop' } as Project

interface Rig {
  fakeDoc: FakeDocument
  history: FakeHistory
  host: TripodHost
  frame(count?: number): void
  /** The camera stopping by itself, with the line the sweep says for it. */
  end(notice: string | null): void
  saves: Array<{ meta: Record<string, unknown>, spot?: { id: string, files: File[] } }>
  deleted: string[]
  cleared: number
  later: number[]
  /** How often the page closed without photos the phone does not have. */
  lost: number
  sent: TripodSent[]
  sends: Array<{ request: IngestRequest, answer(value: IngestAnswer): void, progress(sent: number, total: number): void }>
  targets: Array<{ place: Project | null, name: string }>
  seen: { value: boolean }
  online: Array<() => void>
  /** What the page asked of the camera, in order. */
  camera: string[]
  /** The phone's storage refuses what it is given. */
  full: boolean
  /** What a write waits for: a phone that is slow, or never answers. */
  storing: Promise<void>
}

function rig(options: { aimRefused?: string, startRefused?: string, canBuild?: boolean | null, readOnly?: boolean, kept?: { meta: unknown, banks: Array<{ id: string, files: File[] }> } | null, seen?: boolean } = {}): Rig {
  const fakeDoc = new FakeDocument()
  const history = new FakeHistory()
  let events: TripodCameraEvents | null = null
  let running = false
  let photo = 0
  const r: Rig = {
    fakeDoc,
    history,
    saves: [],
    deleted: [],
    cleared: 0,
    later: [],
    lost: 0,
    sent: [],
    sends: [],
    targets: [],
    seen: { value: options.seen ?? false },
    online: [],
    camera: [],
    full: false,
    storing: Promise.resolve(),
    frame(count = 1) {
      for (let i = 0; i < count; i += 1) events?.onFrame(new File([`photo ${photo++}`], `p${photo}.jpg`, { type: 'image/jpeg' }))
    },
    end(notice) {
      running = false
      events?.onEnded(notice)
    },
    host: null as unknown as TripodHost,
  }
  r.host = {
    serverName: () => 'beta-red',
    canBuild: () => (options.canBuild === undefined ? true : options.canBuild),
    place: () => HOME,
    placeById: async (id) => (id === WORKSHOP.projectId ? WORKSHOP : null),
    pickPlace: async () => WORKSHOP,
    signIn: (done) => done(),
    target: async (place, name) => {
      r.targets.push({ place, name })
      return { place: place ?? HOME, areaId: 'room-1' }
    },
    camera: (hooks) => {
      events = hooks
      return {
        aim: async () => {
          running = false
          r.camera.push('aim')
          return options.aimRefused ?? null
        },
        start: async (_preview, spot) => {
          r.camera.push(`start ${spot}`)
          if (options.startRefused) return options.startRefused
          running = true
          return null
        },
        stop: () => {
          running = false
          r.camera.push('stop')
        },
        get isRunning() { return running },
      }
    },
    store: {
      load: async () => options.kept ?? null,
      save: async (meta, spot) => {
        r.saves.push({ meta: meta as unknown as Record<string, unknown>, ...(spot ? { spot } : {}) })
        await r.storing
        return !r.full
      },
      deleteSpot: async (id) => { r.deleted.push(id) },
      clear: async () => { r.cleared += 1 },
    },
    send: (body, onProgress) => {
      let resolve!: (value: IngestAnswer) => void
      const answer = new Promise<IngestAnswer>((done) => { resolve = done })
      r.sends.push({ request: body, answer: resolve, progress: onProgress })
      return { answer, cancel: () => resolve({ kind: 'cancelled' }) }
    },
    readOnly: options.readOnly ?? false,
    later: (spots) => { r.later.push(spots) },
    lost: () => { r.lost += 1 },
    sent: (result) => { r.sent.push(result) },
    seen: { get: () => r.seen.value, set: () => { r.seen.value = true } },
    online: {
      now: () => true,
      on: (listener) => {
        r.online.push(listener)
        return () => { r.online = r.online.filter((one) => one !== listener) }
      },
    },
  }
  return r
}

/** A page left open holds its 1 s stillness tick, so each test's pages are closed whether it passed or not. */
const opened: Array<{ close(): void }> = []
afterEach(() => {
  for (const page of opened.splice(0)) page.close()
})

function open(r: Rig) {
  const stack = createBackStack(r.history, r.history)
  const page = openTripodPage(asDocument(r.fakeDoc), r.host, stack)
  opened.push(page)
  const el = r.fakeDoc.body.querySelector('#tripod')!
  const text = (id: string) => el.querySelector('#' + id)?.textContent ?? null
  const pins = () => el.querySelectorAll('.fp-pinned .fp-btn-label').map((label) => label.textContent)
  const tap = (id: string) => {
    const button = r.fakeDoc.getElementById(id)
    assert.ok(button, `#${id} is on the page`)
    button.click()
  }
  const tiles = () => el.querySelectorAll('.fp-tripod-step').map((tile) => tile.className.replace('fp-tripod-step', '').trim() || 'to do')
  return { page, stack, el, text, pins, tap, tiles }
}

/** Types into an input as a person does: the value, then the input event. */
function typeInto(r: Rig, id: string, value: string): void {
  const input = r.fakeDoc.getElementById(id)!
  ;(input as unknown as { value: string }).value = value
  input.dispatchEvent(new FakeEvent('input', { bubbles: true }))
}

/** Turns a spot with `photos` photos and ends it with Spot done. Start spot 2 has started its turn already. */
async function spot(r: Rig, ui: ReturnType<typeof open>, photos: number): Promise<void> {
  if (r.fakeDoc.getElementById('tripod-start')) ui.tap('tripod-start')
  await settle()
  r.frame(photos)
  ui.tap('tripod-spot-done')
  await settle()
}

/** Continue later: Back asks the phone first, then steps off the page. */
async function leave(r: Rig, ui: ReturnType<typeof open>): Promise<void> {
  ui.tap('tripod-later')
  for (let step = 0; step < 2; step += 1) {
    r.history.flush()
    await settle()
  }
}

/** Three spots, with the distance skipped: ready to send. */
async function threeSpots(r: Rig, ui: ReturnType<typeof open>): Promise<void> {
  await spot(r, ui, 4)
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  ui.tap('tripod-next')
  await spot(r, ui, 4)
}

/** The question over the page, or null. One that was answered stays in the page until it has slid out. */
function question(r: Rig): { title: string | undefined, body: string | undefined, labels: string[], press(label: string): Promise<void> } | null {
  const sheet = r.fakeDoc.body.querySelectorAll('dialog.fp-confirm').at(-1)
  if (!sheet) return null
  const buttons = sheet.querySelectorAll('.fp-sheet-actions button')
  return {
    title: sheet.querySelector('.fp-sheet-title')?.textContent,
    body: sheet.querySelector('.fp-confirm-body')?.textContent,
    labels: buttons.map((button) => button.textContent),
    press: async (label) => {
      buttons.find((button) => button.textContent === label)!.click()
      for (let step = 0; step < 3; step += 1) {
        r.history.flush()
        await settle()
      }
    },
  }
}

/** The warning that the phone does not have it all, or null while it says nothing. */
const warning = (ui: ReturnType<typeof open>): string | null => {
  const line = ui.el.querySelector('#tripod-unsaved') as unknown as { hidden?: boolean, textContent: string } | null
  return line && !line.hidden ? line.textContent : null
}

test('Tripod opens on spot 1: the stepper, How this works open on a first visit, and Start turning', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  assert.equal(ui.text('tripod-title'), 'Tripod')
  assert.equal(ui.text('tripod-step'), 'Spot 1 of 5')
  assert.deepEqual(ui.tiles(), ['is-current', 'to do', 'to do', 'to do', 'to do'])
  assert.equal(ui.el.querySelector('#tripod-how')!.hasAttribute('open'), true)
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.readyHead)
  assert.deepEqual(ui.pins(), ['Start turning', 'Continue later'])
  assert.equal(r.history.depth, 1, 'the page is a layer: Back closes it')
  assert.equal(ui.el.querySelector('#tripod-frame')?.getAttribute('aria-label'), 'What the phone sees from spot 1')
  assert.deepEqual(r.camera, ['aim'], 'the preview is how you aim it, and takes nothing')
  ui.page.close()
  assert.deepEqual(r.later, [], 'nothing taken, nothing to say on Home')
})

test('three spots with a distance, then Send: the photos, their spots and the distance go to the room in its place', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored

  ui.tap('tripod-start')
  await settle()
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.turningHead)
  assert.equal(ui.text('tripod-count'), '0 photos from this spot')
  r.frame(5)
  assert.equal(ui.text('tripod-count'), '5 photos from this spot')
  assert.deepEqual(ui.pins(), ['Spot done', 'Continue later'])
  ui.tap('tripod-spot-done')
  await settle()
  assert.equal(r.seen.value, true, 'a first spot done closes How this works on later visits')
  assert.equal(ui.text('tripod-say'), 'Spot 1 done. Move the tripod.')
  assert.equal(ui.text('tripod-before-send'), '1 of 3 spots. 2 more before you can send.')
  assert.equal(ui.text('tripod-step'), 'Spot 2 of 5')
  assert.deepEqual(ui.tiles(), ['is-done', 'is-current', 'to do', 'to do', 'to do'])
  assert.deepEqual(ui.el.querySelectorAll('.fp-tripod-spot .fp-row-title').map((row) => row.textContent), ['Spot 1. 5 photos.'])
  assert.deepEqual(ui.pins(), ['Start spot 2', 'Continue later'])
  assert.equal(r.saves.at(-1)?.spot?.files.length, 5, 'the spot is kept on the phone as it is done')

  assert.equal(ui.el.querySelector('#tripod-frame')?.getAttribute('aria-label'), 'What the phone sees as you move it')
  ui.tap('tripod-next')
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.turningHead, 'Start spot 2 starts its turn')
  await spot(r, ui, 6)
  // After spot 2, once: how far apart are spot 1 and spot 2?
  const sheet = r.fakeDoc.body.querySelector('dialog.fp-tripod-distance-sheet')
  assert.ok(sheet, 'the distance sheet opens')
  assert.equal(sheet.querySelector('.fp-sheet-title')?.textContent, TRIPOD_COPY.distanceTitle)
  const save = r.fakeDoc.getElementById('tripod-save-distance')!
  assert.equal(save.getAttribute('aria-disabled'), 'true', 'Save distance waits for a distance it can read')
  typeInto(r, 'tripod-distance', '2,4')
  assert.equal(save.hasAttribute('aria-disabled'), false)
  save.click()
  r.history.flush()
  await settle()
  assert.equal(ui.text('tripod-distance-line'), measuredLine(2.4))

  ui.tap('tripod-next')
  await spot(r, ui, 6)
  assert.equal(ui.text('tripod-say'), '3 spots ready to send')
  assert.equal(ui.text('tripod-photos'), '17 photos from 3 spots.')
  assert.equal(ui.text('tripod-step'), null, 'no step line on the send step')
  assert.deepEqual(r.camera, ['aim', 'start 1', 'aim', 'start 2', 'aim', 'start 3', 'stop'], 'one open camera for the three spots, closed on the send step')
  assert.equal(ui.el.querySelectorAll('.fp-tripod-spot .fp-btn').length, 0, 'no Discard at 3 spots')
  assert.equal(ui.text('tripod-place-name'), 'Home')
  assert.deepEqual(ui.pins(), ['Send to beta-red', 'Add another spot'])
  const send = r.fakeDoc.getElementById('tripod-send')!
  assert.equal(send.getAttribute('aria-disabled'), 'true', 'Send waits for a room name')
  send.click()
  await settle()
  assert.equal(r.sends.length, 0, 'and a tap on it sends nothing')
  typeInto(r, 'tripod-room-name', 'Living room')
  assert.equal(send.hasAttribute('aria-disabled'), false)
  send.click()
  await settle()
  assert.deepEqual(r.targets, [{ place: HOME, name: 'Living room' }])
  const sending = r.sends[0]!
  assert.equal(sending.request.route, '/ingest-photos')
  assert.equal(sending.request.files.length, 17)
  assert.equal(sending.request.fields['name'], 'Living room', "the room's name goes with the scan, as the upload page sends it")
  assert.equal(sending.request.fields['projectId'], 'p-home')
  assert.equal(sending.request.fields['areaId'], 'room-1')
  assert.deepEqual(JSON.parse(sending.request.fields['stations']!), [...Array(5).fill(0), ...Array(6).fill(1), ...Array(6).fill(2)])
  assert.ok(sending.request.fields['knownDistances'], 'the distance rides with the photos')
  sending.progress(9_000_000, 24_000_000)
  assert.equal(ui.text('tripod-sending'), 'Sending 17 photos to beta-red. 9 of 24 MB')
  sending.answer({ kind: 'sent', scanId: 'c', sessionId: 's', frameCount: 17, droppedBlurry: 0 })
  await settle()
  assert.equal(ui.page.open, false, 'sent: the page closes')
  assert.equal(r.cleared, 1, 'and the kept capture is cleared')
  assert.equal(r.sent.length, 1)
  assert.equal(r.sent[0]!.areaId, 'room-1')
  assert.deepEqual(r.later, [], 'nothing is kept, so Home says nothing about it')
})

test('a turn that took nothing says so under the preview, and photos from the gallery start that spot again', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 5)
  ui.tap('tripod-next')
  await spot(r, ui, 0)
  assert.equal(ui.text('tripod-step'), 'Spot 2 of 5')
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.nothingHead)
  assert.equal(ui.text('tripod-say-body'), TRIPOD_COPY.turningBody)
  assert.ok(ui.text('tripod-nothing')?.endsWith("Spot 2 isn't done yet. Turn it again and stop now and then."))
  assert.equal(ui.el.querySelector('#tripod-frame')?.getAttribute('aria-label'), 'What the phone sees from spot 2')
  assert.deepEqual(ui.pins(), ['Turn again', 'Continue later'])
  ui.tap('tripod-gallery')
  const input = r.fakeDoc.body.querySelector('input') as unknown as { files: unknown, dispatchEvent(event: FakeEvent): void }
  assert.ok(input, 'the picker opened')
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })] })
  input.dispatchEvent(new FakeEvent('change', { bubbles: true }))
  await settle()
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.turningHead)
  assert.equal(ui.text('tripod-count'), '2 photos from this spot')
})

test('a camera that was refused leaves the preview out and is asked for again only by Start turning', async () => {
  const r = rig({ aimRefused: 'This browser was refused the camera.' })
  const ui = open(r)
  await ui.page.restored
  await settle()
  assert.equal(ui.el.querySelector('#tripod-frame') === null, true, 'no empty box')
  assert.deepEqual(r.camera, ['aim'])
  ui.tap('tripod-start')
  await settle()
  assert.deepEqual(r.camera, ['aim', 'start 1'])
  assert.equal(ui.el.querySelector('#tripod-frame') === null, false, 'it opened this time')
})

test("a camera refused at Start turning: its line names buttons the page shows, and Spot done then Turn again asks again", async () => {
  const refusal = cameraRefusal('denied')
  const r = rig({ startRefused: refusal })
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  const labels = () => ui.el.querySelectorAll('.fp-btn-label').map((label) => label.textContent)
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.turningHead)
  for (const label of [TRIPOD_COPY.gallery, TRIPOD_COPY.spotDone]) {
    assert.ok(refusal.includes(label), `the line names ${label}`)
    assert.ok(labels().includes(label), `${label} is on the page: ${labels().join(', ')}`)
  }
  ui.tap('tripod-spot-done')
  await settle()
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.nothingHead)
  assert.ok(refusal.includes(TRIPOD_COPY.turnAgain), 'the line names Turn again')
  assert.deepEqual(ui.pins(), [TRIPOD_COPY.turnAgain, TRIPOD_COPY.later])
  ui.tap('tripod-start')
  await settle()
  assert.deepEqual(r.camera.filter((step) => step.startsWith('start')), ['start 1', 'start 1'], 'Turn again asks for the camera again')
})

test('a camera that stops by itself leaves the turn going, with the Spot done its line names', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  r.frame(64)
  const line = sweepEndNotice('full', 64)!
  r.end(line)
  await settle()
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.turningHead, 'the camera stopping is not someone saying the spot is done')
  assert.ok(line.includes(TRIPOD_COPY.spotDone), line)
  assert.deepEqual(ui.pins(), [TRIPOD_COPY.spotDone, TRIPOD_COPY.later])
  ui.tap('tripod-spot-done')
  await settle()
  assert.equal(ui.text('tripod-say'), spotDoneMove(1))
  assert.equal(r.saves.at(-1)?.spot?.files.length, 64, 'the spot keeps what the camera took')
})

test('aiming closes the camera while the app is in the background and opens it again after', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  r.fakeDoc.show('hidden')
  assert.deepEqual(r.camera, ['aim', 'stop'])
  r.fakeDoc.show('visible')
  assert.deepEqual(r.camera, ['aim', 'stop', 'aim'])
  ui.tap('tripod-start')
  await settle()
  r.fakeDoc.show('hidden')
  assert.deepEqual(r.camera.at(-1), 'start 1', "a turn in the background is the cadence's to pause")
  r.fakeDoc.show('visible')
  ui.page.close()
  assert.equal(r.camera.at(-1), 'stop')
  r.fakeDoc.show('hidden')
  assert.equal(r.camera.filter((one) => one === 'stop').length, 2, 'a closed page listens to nothing')
})

test('Skip on the distance says the size is not known, and Add a distance asks again', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 4)
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  assert.equal(ui.el.querySelector('#tripod-distance-line .fp-tripod-news')?.textContent, TRIPOD_COPY.skipped)
  ui.tap('tripod-add-distance')
  assert.ok(r.fakeDoc.body.querySelector('dialog.fp-tripod-distance-sheet'), 'the sheet opens again')
  ui.page.close()
})

test('Discard asks first, then deletes that spot from the phone', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 5)
  ui.tap('tripod-next')
  await spot(r, ui, 6)
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  const discard = ui.el.querySelectorAll('.fp-tripod-spot .fp-btn')
  assert.equal(discard.length, 2, 'Discard on each spot while fewer than 3')
  discard[1]!.click()
  const confirm = r.fakeDoc.body.querySelector('dialog.fp-confirm')!
  assert.equal(confirm.querySelector('.fp-sheet-title')?.textContent, 'Discard spot 2?')
  assert.equal(confirm.querySelector('.fp-confirm-body')?.textContent, 'Its 6 photos are deleted from this phone.')
  confirm.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  r.history.flush()
  await settle()
  await settle()
  assert.equal(r.deleted.length, 1)
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.readyHead, 'the tripod has not moved: that spot is turned again')
  assert.equal(ui.text('tripod-step'), 'Spot 2 of 5')
})

test('Discard on the newest of four spots stays on the send step with three', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  for (let n = 1; n <= 4; n += 1) {
    await spot(r, ui, n)
    if (n === 2) {
      r.fakeDoc.getElementById('tripod-skip-distance')!.click()
      r.history.flush()
      await settle()
    }
    if (n < 4) ui.tap(n < 3 ? 'tripod-next' : 'tripod-add-spot')
  }
  assert.equal(ui.text('tripod-say'), '4 spots ready to send')
  ui.el.querySelectorAll('.fp-tripod-spot .fp-btn')[3]!.click()
  r.fakeDoc.body.querySelector('dialog.fp-confirm')!.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  r.history.flush()
  await settle()
  await settle()
  assert.equal(ui.text('tripod-say'), '3 spots ready to send')
  assert.deepEqual(ui.el.querySelectorAll('.fp-tripod-spot .fp-row-title').map((row) => row.textContent), ['Spot 1. 1 photo.', 'Spot 2. 2 photos.', 'Spot 3. 3 photos.'])
})

test('Continue later while turning keeps the turn as a spot and tells Home', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  r.frame(3)
  await leave(r, ui)
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.later, [1])
  assert.deepEqual(r.saves.flatMap((save) => (save.spot ? [save.spot.files.length] : [])), [3], 'the turn is kept, once')
})

test('a refused send keeps the spots and says to add one; no answer shows Try again and resends when back online', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 4)
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  typeInto(r, 'tripod-room-name', 'Hall')
  ui.tap('tripod-send')
  await settle()
  r.sends[0]!.answer({ kind: 'refused', status: 422, error: 'one spot' })
  await settle()
  assert.equal(ui.text('tripod-refused'), refusedSpots('beta-red'))
  assert.deepEqual(ui.pins(), ['Send to beta-red', 'Add another spot'])

  ui.tap('tripod-send')
  await settle()
  r.sends[1]!.answer({ kind: 'not-answering', status: 0, reached: false, error: null })
  await settle()
  assert.equal(ui.el.querySelector('#tripod-not-answering .fp-error-msg')?.textContent, notAnswering('beta-red'))
  assert.deepEqual(ui.pins(), ['Try again', 'Details'], 'the error card takes the pinned block')
  assert.equal(r.online.length, 1, 'it listens for the phone coming back online')
  r.online[0]!()
  await settle()
  assert.equal(r.sends.length, 3, 'back online: sent again by itself')
  r.sends[2]!.answer({ kind: 'sent', scanId: 'c', sessionId: 's', frameCount: 12, droppedBlurry: 0 })
  await settle()
  assert.equal(ui.page.open, false)
})

test("with no room to go in, the room's name is sent as the scan's", async () => {
  const r = rig()
  r.host.target = async (place, name) => {
    r.targets.push({ place, name })
    return { place: null, areaId: null }
  }
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 4)
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  typeInto(r, 'tripod-room-name', 'Hall')
  ui.tap('tripod-send')
  await settle()
  const { fields } = r.sends[0]!.request
  assert.equal(fields['name'], 'Hall')
  assert.equal(fields['areaId'], undefined)
  assert.equal(fields['projectId'], undefined)
  ui.page.close()
})

test('too big says to choose fewer, not to add a spot, until a spot is discarded; busy shows Try again and waits for it', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  for (let n = 1; n <= 4; n += 1) {
    await spot(r, ui, 4)
    if (n === 2) {
      r.fakeDoc.getElementById('tripod-skip-distance')!.click()
      r.history.flush()
      await settle()
    }
    if (n < 4) ui.tap(n < 3 ? 'tripod-next' : 'tripod-add-spot')
  }
  typeInto(r, 'tripod-room-name', 'Lounge')
  ui.tap('tripod-send')
  await settle()
  r.sends[0]!.answer({ kind: 'too-big', maxBytes: 5_000_000 })
  await settle()
  assert.equal(ui.text('tripod-too-big'), tooBig('photos', 'beta-red'))
  assert.equal(ui.text('tripod-refused'), null, 'not the refused line, which says to add a spot')
  assert.equal(ui.el.querySelector('#tripod-too-big')?.getAttribute('role'), 'alert')
  assert.deepEqual(ui.pins(), ['Send to beta-red', 'Add another spot'], 'Send stays with the spots')

  ui.el.querySelectorAll('.fp-tripod-spot .fp-btn')[3]!.click()
  r.fakeDoc.body.querySelector('dialog.fp-confirm')!.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  r.history.flush()
  await settle()
  await settle()
  assert.equal(ui.text('tripod-say'), '3 spots ready to send')
  assert.equal(ui.text('tripod-too-big'), null, 'fewer photos now: the line was about the send before')

  ui.tap('tripod-send')
  await settle()
  r.sends[1]!.answer({ kind: 'busy' })
  await settle()
  assert.equal(ui.el.querySelector('#tripod-busy .fp-error-msg')?.textContent, busyServer('beta-red'))
  assert.equal(ui.el.querySelector('#tripod-not-answering'), null, 'busy is an answer: the server is up')
  assert.equal(ui.text('tripod-details-text'), 'HTTP 503')
  assert.deepEqual(ui.pins(), ['Try again', 'Details'], 'the busy card takes the pinned block')
  assert.equal(r.online.length, 0, 'nothing waits for the phone to come back online')
  ui.tap('tripod-try-again')
  await settle()
  assert.equal(r.sends.length, 3, 'Try again sends the three spots again')
  assert.equal(r.sends[2]!.request.files.length, 12)
  r.sends[2]!.answer({ kind: 'sent', scanId: 'c', sessionId: 's', frameCount: 12, droppedBlurry: 0 })
  await settle()
  assert.equal(ui.page.open, false)
})

test("a server that can't build from a tripod says so and Start turning does nothing", async () => {
  const r = rig({ canBuild: false })
  const ui = open(r)
  await ui.page.restored
  assert.equal(ui.text('tripod-cant-build'), cantBuildTripod('beta-red'))
  assert.equal(r.fakeDoc.getElementById('tripod-start')!.getAttribute('aria-disabled'), 'true')
  assert.deepEqual(r.camera, [], 'and the camera stays off')
  ui.tap('tripod-start')
  await settle()
  assert.equal(ui.text('tripod-say'), TRIPOD_COPY.readyHead)
  ui.page.close()
})

test('a kept capture comes back with its room and its place, and How this works starts closed', async () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => new File([`x${i}`], `k${i}.jpg`, { type: 'image/jpeg' }))
  let state = createStationCapture()
  state = endSweep(addPhotos(beginSweep(state), 4))
  state = skipDistance(endSweep(addPhotos(beginSweep(nextSpot(state)), 5)))
  const keys = [newSpotKey(1, 0), newSpotKey(1, 1)]
  const meta = tripodMetaOf(state, keys, 5, { roomName: 'Kitchen', projectId: WORKSHOP.projectId })
  const r = rig({ seen: true, kept: { meta, banks: [{ id: keys[0]!, files: files(4) }, { id: keys[1]!, files: files(5) }] } })
  const ui = open(r)
  await ui.page.restored
  assert.equal(ui.text('tripod-say'), 'Spot 2 done. Move the tripod.')
  assert.deepEqual(ui.el.querySelectorAll('.fp-tripod-spot .fp-row-title').map((row) => row.textContent), ['Spot 1. 4 photos.', 'Spot 2. 5 photos.'])
  ui.tap('tripod-next')
  await spot(r, ui, 3)
  r.history.flush()
  await settle()
  assert.ok(r.fakeDoc.body.querySelector('dialog.fp-tripod-distance-sheet') === null, 'a skipped distance stays skipped')
  assert.equal((r.fakeDoc.getElementById('tripod-room-name') as unknown as { value: string }).value, 'Kitchen')
  assert.equal(ui.text('tripod-place-name'), 'Workshop')
  ui.page.close()

  const fresh = open(rig({ seen: true }))
  await fresh.page.restored
  assert.equal(fresh.el.querySelector('#tripod-how')!.hasAttribute('open'), false)
  fresh.page.close()
})

test('a read-only page takes photos but writes nothing to the phone', async () => {
  const r = rig({ readOnly: true })
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 4)
  ui.tap('tripod-later')
  r.history.flush()
  assert.deepEqual(r.saves, [])
  assert.equal(r.cleared, 0)
  assert.deepEqual(r.deleted, [])
})

// ── Saved only when the phone stored it ────────────────────────────────────────────────────────────────────────────

const UNSAVED = "This scan isn't saved on this phone. Send it before you close this page or the app, or it is lost."
const UNSAVED_PART = "Part of this scan isn't saved on this phone. Send it before you close this page or the app, or that part is lost."

test('a phone that stores nothing: Home never says Saved, the page says it is not, and leaving asks first', async () => {
  const r = rig()
  r.full = true
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 5)
  await leave(r, ui)
  assert.deepEqual(r.later, [], 'Home says Saved only for photos the phone has')
  assert.equal(ui.page.open, true, 'the photos are only on this page, so it stays')
  assert.equal(warning(ui), UNSAVED)
  assert.equal(ui.el.querySelector('#tripod-unsaved')?.getAttribute('role'), 'alert')
  const asked = question(r)
  assert.equal(asked?.title, 'Leave without saving?')
  assert.equal(asked?.body, "This scan isn't saved on this phone. Leaving deletes it.")
  assert.deepEqual(asked?.labels, ['Leave', 'Stay here'])
  await asked!.press('Stay here')
  assert.equal(ui.page.open, true)
  assert.equal(ui.text('tripod-say'), 'Spot 1 done. Move the tripod.', 'and the spot is still there')

  await leave(r, ui)
  await question(r)!.press('Leave')
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.later, [])
  assert.equal(r.lost, 1, 'Home reads again what the phone did keep')
})

test('the photos the phone refused go with the next write, and the warning goes once it has them all', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 2)
  assert.equal(warning(ui), null)
  r.full = true
  ui.tap('tripod-next')
  await spot(r, ui, 3)
  assert.equal(warning(ui), UNSAVED_PART)
  r.full = false
  r.saves.length = 0
  r.fakeDoc.getElementById('tripod-skip-distance')!.click()
  r.history.flush()
  await settle()
  assert.deepEqual(r.saves.map((save) => save.spot?.files.length ?? null), [3], 'only the spot it did not have')
  assert.deepEqual(r.saves[0]?.meta['measurement'], { kind: 'skipped' }, "with the scan's own record")
  assert.equal(warning(ui), null)
  await leave(r, ui)
  assert.equal(question(r), null)
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.later, [2])
})

test('Continue later says Saved only after the phone has answered', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  r.frame(3)
  let stored!: () => void
  r.storing = new Promise((resolve) => { stored = resolve })
  await leave(r, ui)
  assert.deepEqual(r.later, [], 'the write is still on its way')
  assert.equal(ui.page.open, true)
  stored()
  await settle()
  r.history.flush()
  await settle()
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.later, [1])
})

test('a phone whose storage does not answer: the page says by itself that the scan is not saved, until the phone has it', async (t) => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  r.frame(3)
  let stored = (): void => {}
  r.storing = new Promise((resolve) => { stored = resolve })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ui.tap('tripod-spot-done')
  await settle()
  t.mock.timers.tick(9_999)
  await settle()
  assert.equal(warning(ui), null)
  t.mock.timers.tick(1)
  await settle()
  t.mock.timers.reset()
  assert.equal(warning(ui), UNSAVED, 'nobody has pressed anything')
  stored()
  await settle()
  assert.equal(warning(ui), null)
})

test('a spot the phone refuses keeps none of the others out', async () => {
  const r = rig()
  const save = r.host.store.save
  // Room for a small spot, not for a big one.
  r.host.store.save = async (meta, spot) => (spot && spot.files.length > 5 ? false : save(meta, spot))
  const ui = open(r)
  await ui.page.restored
  r.full = true
  await spot(r, ui, 4)
  assert.equal(warning(ui), UNSAVED)
  r.full = false
  r.saves.length = 0
  ui.tap('tripod-next')
  await spot(r, ui, 9)
  assert.deepEqual(r.saves.flatMap((one) => (one.spot ? [one.spot.files.length] : [])), [4], 'the small one is stored now')
  assert.equal(warning(ui), UNSAVED_PART)
})

test('a write that is late says so until it is stored itself, not until an earlier one is', async (t) => {
  const r = rig()
  const save = r.host.store.save
  const answers: Array<() => void> = []
  r.host.store.save = async (meta, one) => {
    await new Promise<void>((resolve) => { answers.push(resolve) })
    return save(meta, one)
  }
  const ui = open(r)
  await ui.page.restored
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await spot(r, ui, 4)
  ui.tap('tripod-next')
  await spot(r, ui, 4)
  t.mock.timers.tick(10_000)
  await settle()
  t.mock.timers.reset()
  assert.equal(warning(ui), UNSAVED)
  answers.shift()!()
  await settle()
  assert.equal(warning(ui), UNSAVED_PART, 'the second spot is not stored yet')
  answers.shift()!()
  await settle()
  assert.equal(warning(ui), null)
})

test('a phone whose storage never answers does not hold the page: leaving asks after a while', async (t) => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  ui.tap('tripod-start')
  await settle()
  r.frame(3)
  r.storing = new Promise(() => {})
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await leave(r, ui)
  assert.deepEqual(r.later, [])
  assert.equal(question(r), null)
  t.mock.timers.tick(10_000)
  t.mock.timers.reset()
  await settle()
  assert.equal(question(r)?.title, 'Leave without saving?')
  await question(r)!.press('Leave')
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.later, [])
})

test('closing the tab asks while something is not stored, and a page closed from code says what went with it', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  const closingTab = () => r.fakeDoc.defaultView!.fire('beforeunload').defaultPrevented
  assert.equal(closingTab(), false, 'nothing taken yet')
  await spot(r, ui, 2)
  assert.equal(closingTab(), false, 'the phone has it')
  ui.tap('tripod-next')
  await settle()
  r.frame(1)
  assert.equal(closingTab(), true, "a turn's photos are stored only when it ends")
  r.full = true
  ui.tap('tripod-spot-done')
  await settle()
  assert.equal(closingTab(), true)
  ui.page.close()
  await settle()
  assert.deepEqual(r.later, [])
  assert.equal(r.lost, 1)
  assert.match(r.fakeDoc.body.textContent, /Tripod closed\. What wasn't saved on this phone is gone\./)
  assert.equal(closingTab(), false, 'a closed page asks nothing')
})

test("no answer with photos the phone doesn't have: the card doesn't say that scans save on this phone", async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  r.full = true
  await threeSpots(r, ui)
  typeInto(r, 'tripod-room-name', 'Hall')
  ui.tap('tripod-send')
  await settle()
  r.sends[0]!.answer({ kind: 'not-answering', status: 0, reached: false, error: null })
  await settle()
  const message = () => ui.el.querySelector('#tripod-not-answering .fp-error-msg')?.textContent
  assert.equal(message(), "beta-red isn't answering.")
  // Back in the app with space again: the photos are stored now, so the design's words are true.
  r.full = false
  r.fakeDoc.show('visible')
  await settle()
  assert.equal(warning(ui), null)
  assert.equal(message(), notAnswering('beta-red'))
})

test('photos that are only on this page stay there when the account changed, and the server is not said to be away', async () => {
  const r = rig()
  const ui = open(r)
  await ui.page.restored
  r.full = true
  await threeSpots(r, ui)
  assert.equal(await ui.page.kept(), false)
  r.host.target = async () => 'other-account'
  typeInto(r, 'tripod-room-name', 'Hall')
  ui.tap('tripod-send')
  await settle()
  await settle()
  assert.equal(ui.page.open, true)
  assert.ok(ui.el.querySelector('#tripod-not-answering') === null, 'the server is up')
  assert.deepEqual(ui.pins(), ['Send to beta-red', 'Add another spot'], 'Send is there for the account that took them')
  assert.equal(r.sends.length, 0)
})

test('a read-only page never says Saved: it warns, and leaving asks first', async () => {
  const r = rig({ readOnly: true })
  const ui = open(r)
  await ui.page.restored
  await spot(r, ui, 4)
  await leave(r, ui)
  assert.deepEqual(r.later, [])
  assert.equal(ui.page.open, true)
  assert.equal(warning(ui), UNSAVED)
  await question(r)!.press('Leave')
  assert.equal(ui.page.open, false)
  assert.deepEqual(r.saves, [])
  assert.deepEqual(r.later, [])
})
