/**
 * The editor's tools and what hangs from its top bar (wave 30, docs/factory/30-editor-redesign/0006), without a page: why a
 * Show switch can't be used, what the jobs line says, what a tool asks for, Plan's cut and its walls, the dots' colour by
 * height and Share's own way back. The menus themselves are driven in tests/mock-editor-tools.spec.ts.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_tools.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { makeRows } from '../../../src/project/room-model.ts'
import { innerBackStack } from '../../../src/ui/fp/back-stack.ts'
import { h } from '../../../src/ui/fp/dom.ts'
import { openPage } from '../../../src/ui/fp/page.ts'
import { VIEW_COPY } from '../../../src/ui/fp/view-copy.ts'
import { colourByHeight } from '../../../src/viewer/dot-colour.ts'
import { jobLines, jobsHeadline, madeFor, mountJobsLine, type JobLine, type JobScan } from '../../../src/viewer/jobs-line.ts'
import { createPlanView, PLAN_CUT_M, stripGeometry, type PlanScan } from '../../../src/viewer/plan-view.ts'
import type { MeasureView } from '../../../src/viewer/room-view.ts'
import { lookAcross, MORE_SWITCHES, notBuilt, SHOW_SWITCHES, tooBigToShow, whyNotShown, type LayerFacts } from '../../../src/viewer/show-menu.ts'
import { asksForSignIn, measureSays, mountToolStrips, notAnswering, pressed, type StripsHost } from '../../../src/viewer/tool-strips.ts'
import { aimRay } from '../../../src/viewer/view-ray.ts'
import type { LayerType, WorldJob } from '../../../src/world/types.ts'
import { asDocument, fake, FakeDocument } from '../../support/fake-dom.ts'

const NOW = Date.parse('2026-12-17T12:00:00Z')

// ─── Show ────────────────────────────────────────────────────────────────────

const facts = (over: Partial<Record<keyof LayerFacts, LayerType[]>> = {}): LayerFacts =>
  ({ drawn: new Set(over.drawn), loading: new Set(over.loading), unread: new Set(over.unread) })
const switchOf = (key: string) => [...SHOW_SWITCHES, ...MORE_SWITCHES].find((one) => one.key === key)!

test('Show: rooms whose photo-real 3D is too big are named', () => {
  assert.equal(tooBigToShow(['Kitchen']), 'The photo-real 3D of Kitchen is too big to show here.')
  assert.equal(tooBigToShow(['Kitchen', 'Hall', 'Bedroom']), 'The photo-real 3D of Kitchen, Hall and Bedroom is too big to show here.')
})

test('Show: a switch says why it has nothing to draw and nothing once a scan has some', () => {
  assert.equal(whyNotShown(switchOf('path'), facts()), 'No scan here kept the path.')
  assert.equal(whyNotShown(switchOf('path'), facts({ drawn: ['cameraPath'] })), null)
  // One of its two layers is enough.
  assert.equal(whyNotShown(switchOf('photos'), facts({ drawn: ['rgbFrames'] })), null)
  // Names and the floor belong to no scan's layer, so they are never out of reach. The street map says why itself (noMap).
  assert.equal(whyNotShown(switchOf('names'), facts()), null)
  assert.equal(whyNotShown(switchOf('floor'), facts()), null)
})

test('Show: a scan\'s own meshes have a switch under More layers', () => {
  assert.deepEqual(switchOf('mesh'), { key: 'mesh', words: 'Meshes', layers: ['mesh'], none: 'No scan here has a mesh.' })
  assert.ok(MORE_SWITCHES.includes(switchOf('mesh')))
  assert.equal(whyNotShown(switchOf('mesh'), facts()), 'No scan here has a mesh.')
  assert.equal(whyNotShown(switchOf('mesh'), facts({ drawn: ['mesh'] })), null)
})

test('Show: a layer still being read says so and one that could not be read does not pass for one nobody kept', () => {
  assert.equal(whyNotShown(switchOf('photos'), facts({ loading: ['cameraFrustums'], unread: ['rgbFrames'] })), 'Still opening.')
  assert.equal(whyNotShown(switchOf('photos'), facts({ unread: ['cameraFrustums'] })), 'The photos here couldn\'t be read.')
})

test('Show: what is not built yet is named once, with where to make it', () => {
  assert.equal(notBuilt({ model: 'make', photoReal: 'make' }), 'Not built yet: 3D model and Photo-real. A scan\'s own panel makes them.')
  assert.equal(notBuilt({ model: 'ready', photoReal: 'make' }), 'Not built yet: Photo-real. A scan\'s own panel makes them.')
  assert.equal(notBuilt({ model: 'ready', photoReal: 'ready' }), null)
})

test('Show: a look that is being built, didn\'t build or is too big says so', () => {
  assert.equal(notBuilt({ model: 'ready', photoReal: 'building' }), 'Being built: Photo-real.')
  assert.equal(notBuilt({ model: 'failed', photoReal: 'tooBig' }), 'Didn\'t build: 3D model. A scan\'s own panel can try again. Too big to show here: Photo-real.')
  assert.equal(notBuilt({ model: 'make', photoReal: 'failed' }), 'Not built yet: 3D model. A scan\'s own panel makes them. Didn\'t build: Photo-real. A scan\'s own panel can try again.')
  // One room that has it is enough. Else the reason that tells the most.
  assert.equal(lookAcross(['make', 'failed', 'ready']), 'ready')
  assert.equal(lookAcross(['failed', 'building']), 'building')
  assert.equal(lookAcross(['make', 'failed', 'tooBig']), 'tooBig')
  assert.equal(lookAcross(['make', 'failed']), 'failed')
  assert.equal(lookAcross([]), 'make')
})

// ─── What the server is making ───────────────────────────────────────────────

const job = (over: Partial<WorldJob>): WorldJob => ({
  jobId: 'job-1', worldId: 'w', scanId: 'kitchen', type: 'lingbot-map-reconstruct', status: 'queued', createdAt: '2026-12-17T11:00:00Z', ...over,
} as WorldJob)
/** Each scan's room. Hall's came from a video. */
const SCANS: Record<string, JobScan> = {
  kitchen: { roomId: 'kitchen', room: 'Kitchen', fromPictures: false },
  stairs: { roomId: 'stairs', room: 'Stairs', fromPictures: false },
  hall: { roomId: 'hall', room: 'Hall', fromPictures: true },
}
const lines = (jobs: WorldJob[], scans: Record<string, JobScan> = SCANS) => jobLines(jobs, (id) => scans[id] ?? null, 'desk', NOW)

test('a made thing is named after its room', () => {
  assert.equal(madeFor('Kitchen', 'model'), 'Kitchen\'s 3D model')
  assert.equal(madeFor('Stairs', 'floorPlan'), 'Stairs\' floor plan')
})

test('jobs: what is being made comes first, then what waits, then what did not build, then what is ready', () => {
  const rows = lines([
    job({ jobId: 'ready', scanId: 'stairs', status: 'completed', updatedAt: '2026-12-17T10:00:00Z' }),
    job({ jobId: 'failed', scanId: 'stairs', type: 'splat-train', status: 'failed', error: 'boom' }),
    job({ jobId: 'waits', type: 'splat-train' }),
    job({ jobId: 'building', status: 'processing' }),
  ])
  assert.deepEqual(rows.map(({ id, state }) => [id, state]), [['building', 'building'], ['waits', 'waiting'], ['failed', 'failed'], ['ready', 'ready']])
  assert.match(rows[0]!.sub, /^Started /)
  assert.equal(rows[1]!.sub, 'Waits for the one above.')
})

test('jobs: one waiting alone starts next and of two for the same thing only the newer one speaks', () => {
  assert.equal(lines([job({})])[0]!.sub, 'Starts next.')
  const rows = lines([
    job({ jobId: 'old', status: 'failed', createdAt: '2026-12-17T09:00:00Z' }),
    job({ jobId: 'new', status: 'completed', createdAt: '2026-12-17T10:00:00Z' }),
  ])
  assert.deepEqual(rows.map(({ id }) => id), ['new'])
})

test('jobs: a thing built once stays ready when a later try fails, as on the scan\'s panel', () => {
  const jobs = [
    job({ jobId: 'monday', status: 'completed', createdAt: '2026-12-14T10:00:00Z' }),
    job({ jobId: 'tuesday', status: 'failed', createdAt: '2026-12-15T10:00:00Z', error: 'boom' }),
  ]
  assert.deepEqual(lines(jobs).map(({ id, state }) => [id, state]), [['monday', 'ready']])
  assert.equal(jobsHeadline(lines(jobs)), null)
  const stages = { things: true, models: true, floorPlans: true, photoReal: true, deeper: true, deeperJob: null, tripods: false }
  const scan = { scanId: 'kitchen', filename: 'kitchen.glb', capturedAt: null, things: null, upload: null, built: true }
  assert.equal(makeRows(stages, jobs, scan, false).find((row) => row.kind === 'model')!.state, 'ready')
  // A newer run that waits is said over what is made, there too.
  const again = [...jobs, job({ jobId: 'wednesday', createdAt: '2026-12-16T10:00:00Z' })]
  assert.deepEqual(lines(again).map(({ id, state }) => [id, state]), [['wednesday', 'waiting']])
  assert.equal(makeRows(stages, again, scan, false).find((row) => row.kind === 'model')!.state, 'building')
})

test('jobs: a job of no scan here, one that makes nothing a person sees and a skipped one are left out', () => {
  assert.deepEqual(lines([
    job({ jobId: 'gone', scanId: 'cellar' }),
    job({ jobId: 'push', type: 'memory-push' }),
    job({ jobId: 'skipped', status: 'completed', outcome: 'skipped' }),
  ]), [])
})

/** What preflightWorldJob in server/main.ts fails a 3D model with when the walk sent no photos. */
const NO_PHOTOS = 'lingbot-map-reconstruct requires RGB keyframe observations, and the server has none for this scan. Scan it again with Camera frames turned on.'

test('jobs: too few or unclear photos get Scan again from a walk or a video and any other failure gets Try again', () => {
  const rows = lines([
    job({ jobId: 'kitchen', status: 'failed', error: NO_PHOTOS }),
    job({ jobId: 'hall', scanId: 'hall', status: 'failed', error: NO_PHOTOS }),
    job({ jobId: 'hall-splat', scanId: 'hall', type: 'splat-train', status: 'failed', error: 'Aim for 10 clear views. Slow down and steady the phone at each angle.' }),
    job({ jobId: 'stairs', scanId: 'stairs', status: 'failed', error: 'boom' }),
  ])
  const said = Object.fromEntries(rows.map(({ id, sub, scanAgain }) => [id, [sub, scanAgain]]))
  assert.deepEqual(said, {
    kitchen: ['desk couldn\'t build the 3D model. The walk sent too few photos for 3D. Scan the room again with Photos for 3D on.', true],
    hall: ['desk couldn\'t build the 3D model. Too few photos were usable for 3D. Scan the room again.', true],
    'hall-splat': ['desk couldn\'t build the photo-real 3D. Too few photos were clear. Use even light and pause briefly at each angle.', true],
    stairs: ['desk couldn\'t build the 3D model.', false],
  })
})

test('jobs: a later scan of the same room that builds takes the failure off the list while the old scan still says it', () => {
  const old = job({ jobId: 'old', status: 'failed', error: NO_PHOTOS, createdAt: '2026-12-17T09:00:00Z' })
  const again = (over: Partial<WorldJob>, room: JobScan = SCANS['kitchen']!) =>
    lines([old, job({ jobId: 'new', scanId: 'again', createdAt: '2026-12-17T10:00:00Z', ...over })], { ...SCANS, again: room })
  const said = (rows: JobLine[]) => rows.map(({ id, state }) => `${id} ${state}`)
  assert.deepEqual(said(again({ status: 'completed' })), ['new ready'])
  assert.equal(jobsHeadline(again({ status: 'completed' })), null)
  assert.deepEqual(said(again({ status: 'processing' })), ['new building'])
  assert.deepEqual(said(again({ status: 'failed', error: 'boom' })), ['new failed', 'old failed'], 'a later try that failed too')
  assert.deepEqual(said(again({ status: 'completed', createdAt: '2026-12-17T08:00:00Z' })), ['old failed', 'new ready'], 'made before it failed')
  assert.deepEqual(said(again({ type: 'floor-plan', status: 'completed' })), ['old failed', 'new ready'], 'something else made in the room')
  assert.deepEqual(said(again({ status: 'completed' }, { roomId: 'kitchen-2', room: 'Kitchen', fromPictures: false })), ['old failed', 'new ready'], 'another room of the same name')
  const loose = { kitchen: { roomId: null, room: 'Kitchen scan', fromPictures: false }, again: { roomId: null, room: 'Kitchen scan', fromPictures: false } }
  assert.deepEqual(said(lines([old, job({ jobId: 'new', scanId: 'again', status: 'completed', createdAt: '2026-12-17T10:00:00Z' })], loose)), ['old failed', 'new ready'], 'two scans in no room')
  // The old scan's own panel.
  const jobs = [old, job({ jobId: 'new', scanId: 'again', status: 'completed', createdAt: '2026-12-17T10:00:00Z' })]
  const stages = { things: true, models: true, floorPlans: true, photoReal: true, deeper: true, deeperJob: null, tripods: false }
  const scan = { scanId: 'kitchen', filename: 'kitchen.glb', capturedAt: null, things: null, upload: null, built: true }
  assert.equal(makeRows(stages, jobs, scan, false).find((row) => row.kind === 'model')!.state, 'failed')
})

test('jobs: the list\'s Scan again opens a new walk and closes the list while Try again builds from the same photos', () => {
  const doc = new FakeDocument()
  const menu = doc.createElement('details')
  menu.id = 'jobs-menu'
  const summary = doc.createElement('summary')
  summary.id = 'toolbar-jobs'
  const list = doc.createElement('div')
  list.id = 'jobs-list'
  menu.append(summary, list)
  doc.body.append(menu)
  const jobs = [job({ jobId: 'kitchen', status: 'failed', error: NO_PHOTOS }), job({ jobId: 'stairs', scanId: 'stairs', status: 'failed', error: 'boom' })]
  const asked: string[] = []
  const draw = mountJobsLine({
    lines: () => lines(jobs),
    serverName: () => 'desk',
    canEdit: () => true,
    again: (line: JobLine) => { asked.push(`again ${line.id}`) },
    scanAgain: (line: JobLine) => { asked.push(`scan ${line.id}`) },
    open: () => {},
  }, asDocument(doc))
  draw()
  menu.setAttribute('open', '')
  const buttons = list.querySelectorAll('.ed-btn')
  assert.deepEqual(buttons.map((button) => [button.textContent, button.getAttribute('aria-label')]), [
    ['Scan again', 'Scan again, Kitchen\'s 3D model'],
    ['Try again', 'Try again, Stairs\' 3D model'],
  ])
  buttons[1]!.click()
  assert.deepEqual([asked, menu.open], [['again stairs'], true], 'Try again queues it again where the list stays open')
  buttons[0]!.click()
  assert.deepEqual([asked, menu.open], [['again stairs', 'scan kitchen'], false])
})

test('the top bar names what is being made, else what did not build, else nothing', () => {
  assert.deepEqual(jobsHeadline(lines([job({ status: 'processing' })])), { words: 'Building Kitchen\'s 3D model', busy: true })
  assert.deepEqual(jobsHeadline(lines([job({ status: 'failed' })])), { words: 'Kitchen\'s 3D model didn\'t build', busy: false })
  assert.equal(jobsHeadline(lines([job({ status: 'completed' })])), null)
  assert.equal(jobsHeadline([]), null)
})

// ─── What a tool asks for ────────────────────────────────────────────────────

const view = (over: Partial<MeasureView>): MeasureView =>
  ({ kind: 'distance', points: 0, closed: false, result: null, missed: false, ...over } as MeasureView)

test('the tools say click with a mouse and tap with a finger', () => {
  assert.equal(pressed('Tap where it is.', false), 'Click where it is.')
  assert.equal(pressed('Tap where it is.', true), 'Tap where it is.')
  assert.equal(measureSays(view({}), false), 'Click two points.')
  assert.equal(measureSays(view({}), true), 'Tap two points.')
})

test('measuring: the strip says the next step, what was measured or that the press hit nothing', () => {
  assert.match(measureSays(view({ points: 1 }), false), /^Click the second point/)
  assert.equal(measureSays(view({ points: 2, result: '2.8 m' }), false), '2.8 m')
  assert.notEqual(measureSays(view({ points: 2, result: '2.8 m', missed: true }), false), '2.8 m')
  assert.match(measureSays(view({ kind: 'area', points: 2 }), false), /^Click the corners/)
  assert.equal(measureSays(view({ kind: 'area', points: 4, closed: true }), false), 'These corners make no shape. Take one back, or clear them.')
})

test('measuring: the strip names what was hit, and dots only where there are some', () => {
  const doc = new FakeDocument()
  for (const id of ['measure-strip', 'measure-numbers', 'measure-say', 'measure-rough', 'strip-add', 'strip-hint', 'strip-again', 'strip-live-ok', 'strip-add-say',
    'strip-add-cancel', 'measure-distance', 'measure-area', 'measure-close', 'measure-undo', 'measure-clear', 'measure-done']) {
    const element = doc.createElement('button')
    element.id = id
    doc.body.append(element)
  }
  let measured: MeasureView = view({ points: 2, result: '2.8 m' })
  let on: 'dots' | 'model' | 'surface' = 'surface'
  const host = { touch: false, measuring: () => measured, adding: () => false, onPlan: () => false, measuredOn: () => on, miss: () => VIEW_COPY.missNoDots }
  const strips = mountToolStrips(host as unknown as StripsHost, asDocument(doc))
  const rough = () => { strips.draw(); return doc.getElementById('measure-rough')!.textContent }
  assert.equal(rough(), VIEW_COPY.onSurface)
  assert.doesNotMatch(rough()!, /dots/)
  on = 'dots'
  assert.equal(rough(), VIEW_COPY.onDots)
  on = 'model'
  assert.equal(rough(), VIEW_COPY.onModel)
  measured = view({ missed: true })
  strips.draw()
  assert.equal(doc.getElementById('measure-say')!.textContent, 'No surface there. Click on something in the room.')
})

test('a server that does not answer is named, with what still works', () => {
  assert.equal(notAnswering('desk'), 'desk isn\'t answering. What you change is saved when it\'s back, so keep this page open.')
})

test('a server that asks for a sign-in says so, and its button signs in', () => {
  assert.equal(asksForSignIn('desk'), 'desk asks you to sign in again. What you change isn\'t saved until you do, so keep this page open.')
  const doc = new FakeDocument()
  for (const id of ['measure-strip', 'measure-numbers', 'strip-trouble', 'strip-trouble-say', 'strip-again', 'strip-live-ok', 'strip-add-say', 'strip-add-cancel',
    'measure-distance', 'measure-area', 'measure-close', 'measure-undo', 'measure-clear', 'measure-done']) {
    const element = doc.createElement('button')
    element.id = id
    doc.body.append(element)
  }
  const pressedNow: string[] = []
  const host = { touch: false, serverName: () => 'desk', again: () => pressedNow.push('again'), signIn: () => pressedNow.push('sign in') }
  const strips = mountToolStrips(host as unknown as StripsHost, asDocument(doc))
  const strip = doc.getElementById('strip-trouble') as unknown as HTMLElement
  const say = doc.getElementById('strip-trouble-say')!
  const button = doc.getElementById('strip-again')!
  for (const [why, words, label] of [['sign-in', asksForSignIn('desk'), 'Sign in'], ['away', notAnswering('desk'), 'Try again']] as const) {
    strips.trouble(why)
    assert.deepEqual([strip.hidden, say.textContent, button.textContent], [false, words, label])
    button.click()
  }
  assert.deepEqual(pressedNow, ['sign in', 'again'])
  strips.trouble(null)
  assert.deepEqual([strip.hidden, say.textContent], [true, ''])
})

// ─── Plan ────────────────────────────────────────────────────────────────────

const planScan = (y: number): PlanScan => {
  const root = new THREE.Group()
  root.position.set(0, y, 0)
  root.updateWorldMatrix(true, true)
  return {
    root,
    floorY: 0,
    plan: { walls: [[{ u: 0, v: 0 }, { u: 4, v: 0 }]], openings: [{ kind: 'door', a: { u: 1, v: 0 }, b: { u: 2, v: 0 } }], floors: [], raised: [], refused: false } as unknown as PlanScan['plan'],
  }
}

test('Plan draws a wall as a flat strip with full corners', () => {
  const strip = stripGeometry([[{ u: 0, v: 0 }, { u: 4, v: 0 }]], 0.5, 0.1)
  strip.computeBoundingBox()
  const { min, max } = strip.boundingBox!
  const near = (value: number) => Math.round(value * 1000) / 1000
  assert.deepEqual([near(min.x), near(max.x)], [-0.05, 4.05])
  assert.deepEqual([near(min.z), near(max.z)], [-0.05, 0.05])
  assert.deepEqual([min.y, max.y], [0.5, 0.5])
  assert.equal(stripGeometry([[{ u: 1, v: 1 }, { u: 1, v: 1 }]], 0).getAttribute('position').count, 0, 'a wall of no length draws nothing')
})

test('Plan cuts the view over the highest floor it draws and puts everything back when it goes', () => {
  const renderer = { clippingPlanes: [] as THREE.Plane[] }
  const scene = new THREE.Scene()
  const metres = new THREE.PointsMaterial({ size: 0.02, sizeAttenuation: true })
  const pixels = new THREE.PointsMaterial({ size: 1, sizeAttenuation: false })
  scene.add(new THREE.Points(new THREE.BufferGeometry(), metres), new THREE.Points(new THREE.BufferGeometry(), pixels))
  const plan = createPlanView({ camera: () => new THREE.PerspectiveCamera(), renderer: () => renderer })
  const children = scene.children.length

  plan.show(scene, [planScan(0), planScan(0.4)], 5)
  assert.equal(scene.children.length, children + 2)
  const [cut] = renderer.clippingPlanes
  assert.ok(Math.abs(cut!.distanceToPoint(new THREE.Vector3(0, 0.4 + PLAN_CUT_M, 0))) < 1e-9, 'at the cut')
  assert.ok(cut!.distanceToPoint(new THREE.Vector3(0, 0, 0)) > 0, 'the floor is kept')
  // The lens stands five times as far off, so dots sized in metres are drawn five times the size, once.
  plan.show(scene, [planScan(0)], 5)
  assert.ok(Math.abs(metres.size - 0.1) < 1e-9)
  assert.equal(pixels.size, 1)

  plan.hide()
  assert.equal(scene.children.length, children)
  assert.deepEqual(renderer.clippingPlanes, [])
  assert.equal(metres.size, 0.02)
})

test('a press on Plan goes through what the cut took away', () => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
  camera.position.set(0, 10, 0)
  camera.up.set(0, 0, -1)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  const renderer = { clippingPlanes: [] as THREE.Plane[] }
  const scene = new THREE.Scene()
  const ceiling = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 4), new THREE.MeshBasicMaterial())
  ceiling.position.y = 2.5
  const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 4), new THREE.MeshBasicMaterial())
  scene.add(ceiling, floor)
  scene.updateMatrixWorld(true)
  const plan = createPlanView({ camera: () => camera, renderer: () => renderer })
  const hit = (): THREE.Object3D | undefined => {
    const ray = new THREE.Raycaster()
    aimRay(ray, 0, 0, camera)
    return ray.intersectObjects([ceiling, floor])[0]?.object
  }
  assert.equal(hit(), ceiling)
  plan.show(scene, [planScan(0)], 1)
  assert.equal(hit(), floor)
  plan.hide()
  assert.equal(hit(), ceiling)
})

// ─── The dots' colour ────────────────────────────────────────────────────────

test('dots by height run from the floor to the top where the scan stands and a scan gets its own colours back', () => {
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0, 0, 2, 0], 3))
  const own = new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3)
  geometry.setAttribute('color', own)
  const cloud = new THREE.Points(geometry, new THREE.PointsMaterial({ vertexColors: false }))
  cloud.position.y = 5
  colourByHeight(cloud, { low: 5, high: 7 })
  const red = [0, 1, 2].map((index) => geometry.getAttribute('color').getX(index))
  assert.ok(red[0]! < red[1]! && red[1]! < red[2]!, `${red}`)
  colourByHeight(cloud, { low: 5, high: 7 })
  colourByHeight(cloud, null)
  assert.equal(geometry.getAttribute('color'), own)
  assert.equal((cloud.material as THREE.PointsMaterial).vertexColors, false)
})

test('dots with no colours of their own lose the ones by height', () => {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
  const cloud = new THREE.Points(geometry, new THREE.PointsMaterial())
  colourByHeight(cloud, { low: 0, high: 1 })
  assert.ok(geometry.getAttribute('color'))
  colourByHeight(cloud, null)
  assert.equal(geometry.getAttribute('color'), undefined)
})

// ─── Share's own way back ────────────────────────────────────────────────────

// A Place switch clears Share's sheets (viewer.ts, loadWorldProject). Share for the Place left must not open over the next.
test('Ask an AI over the editor opens Share again for its Back, and not when the editor clears Share\'s sheets', async (t) => {
  const { openAskPage } = await import('../../../src/ui/fp/ask-ai.ts')
  // Agent access is on (a JSON-RPC answer from /api/mcp) and sign-in is off. Everything else is the host's.
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => String(input).endsWith('/api/mcp')
    ? Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'No session' } }, { status: 400 })
    : Response.json({ enabled: false }))
  const fakeDoc = new FakeDocument()
  const stack = innerBackStack(fakeDoc.body as unknown as HTMLElement)
  let shares = 0
  const open = () => openAskPage(asDocument(fakeDoc), {
    projectId: 'p-home', placeName: 'Home', serverName: 'scan', serverUrl: 'https://scan.example/', scanId: null, canEdit: true,
    token: '', signIn: () => {},
    request: async (_method, path) => path.endsWith('/share') ? Response.json({ role: 'owner', links: {} }) : Response.json({ members: [] }),
  }, { onBack: () => { shares += 1 } }, stack)

  const barBack = open()
  fakeDoc.getElementById('ask-page')!.querySelector('.fp-bar-btn.is-back')!.click()
  assert.deepEqual([barBack.open, shares], [false, 1], 'the bar\'s Back')
  const stackBack = open()
  stack.back()
  assert.deepEqual([stackBack.open, shares], [false, 2], 'Back through the stack, as Android\'s')
  const cleared = open()
  await stack.clear()
  assert.deepEqual([cleared.open, shares, stack.depth], [false, 2, 0], 'cleared: nothing opens in its place')
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve))
})

test('sheets in a part of a page close one at a time and leave the browser\'s Back alone', async () => {
  const root = {} as HTMLElement
  const stack = innerBackStack(root)
  const closed: string[] = []
  assert.equal(stack.root, root)
  stack.push({ close: () => closed.push('share') })
  stack.push({ close: () => closed.push('code') })
  stack.back()
  assert.deepEqual(closed, ['code'])
  const third = stack.push({ close: () => closed.push('links') })
  third.dismiss()
  assert.deepEqual([closed, stack.depth], [['code', 'links'], 1])
  await stack.clear()
  assert.deepEqual([closed, stack.depth], [['code', 'links', 'share'], 0])
})

test('a page Share opens there, as Ask an AI in the apps, goes in that part and has the rest of the editor behind it', () => {
  // The editor's layout: Share's part (#desk-sheets, .page-scan) beside the bar in #app, and the panel beside #app.
  const fakeDoc = new FakeDocument()
  const doc = asDocument(fakeDoc)
  const app = fakeDoc.createElement('div')
  const bar = fakeDoc.createElement('header')
  const part = fakeDoc.createElement('div')
  const panel = fakeDoc.createElement('aside')
  app.append(bar)
  app.append(part)
  fakeDoc.body.append(app)
  fakeDoc.body.append(panel)

  const heading = h(doc, 'h1', '', {}, ['Ask an AI about Home'])
  const page = openPage(doc, { heading, body: [heading], back: { label: 'Share' } }, innerBackStack(part as unknown as HTMLElement))
  assert.equal(fake(page.element).parentElement, part, 'drawn in the part, under its .page-scan')
  assert.deepEqual([bar, panel].map((one) => one.hasAttribute('inert')), [true, true], 'the bar and the panel are behind it')
  assert.deepEqual([app, part].map((one) => one.hasAttribute('inert')), [false, false], 'what holds the page is not')
  page.close()
  assert.equal(fake(page.element).isConnected, false)
  assert.deepEqual([bar, panel].map((one) => one.hasAttribute('inert')), [false, false])
})

test('Ask an AI opened on a world by its name goes by the world\'s own Place for a private key, as the server does', async (t) => {
  const { openAskPage } = await import('../../../src/ui/fp/ask-ai.ts')
  // Agent access is on (a JSON-RPC answer from /api/mcp) and sign-in is off. Everything else is the host's.
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => String(input).endsWith('/api/mcp')
    ? Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'No session' } }, { status: 400 })
    : Response.json({ enabled: false }))
  const named = 'Move the scan to a named Place before making a private key.'
  const shown = async (projectId: string | null | undefined): Promise<{ steps: boolean, text: string }> => {
    const fakeDoc = new FakeDocument()
    const doc = asDocument(fakeDoc)
    const world = { members: [], ...(projectId === undefined ? {} : { projectId }) }
    const page = openAskPage(doc, {
      // The editor on `?world=loose`: no Place in its address.
      projectId: '', world: 'loose', placeName: 'Loose', serverName: 'scan', serverUrl: 'https://scan.example/', scanId: null,
      canEdit: true, token: '', signIn: () => {},
      request: async (_method, path) => path.endsWith('/share') ? Response.json({ role: 'owner', links: {}, agentPrivate: true }) : Response.json(world),
    }, {}, innerBackStack(fakeDoc.body as unknown as HTMLElement))
    const access = fake(page.element).querySelector('.fp-ask-access')!
    const steps = fake(page.element).querySelector('.fp-ask-steps')!
    for (let turn = 0; turn < 200 && access.querySelector('.fp-spin'); turn++) await new Promise((resolve) => setImmediate(resolve))
    const result = { steps: !(steps as unknown as HTMLElement).hidden, text: access.textContent }
    page.close()
    return result
  }
  for (const loose of [null, 'proj-default']) {
    assert.deepEqual(await shown(loose), { steps: false, text: named }, `a world filed in ${loose}`)
  }
  assert.equal((await shown('p-home')).steps, true, 'a world in a named Place')
  assert.equal((await shown(undefined)).steps, true, 'a record that names no Place leaves it to the host, as before')
})
