/**
 * Move mode (src/viewer/move-mode.ts): when the gizmo is live, what the banner says and offers, and what happens to a
 * drag when the press turns out not to be one.
 *
 * The pointer tests drive three's real TransformControls, and OrbitControls where the camera matters, wired as
 * viewer.ts wires them, with presses that travel through a stand-in DOM in a browser's listener order
 * (./support/fake-event-dom.ts). It cannot say how the banner looks, or how a real browser reports a palm or a pen.
 * The last section covers what viewer.ts gives Move mode and label taps, taken from its source.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/move_mode.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { bannerFor, createMoveMode, gizmoLive } from '../../../src/viewer/move-mode.ts'
import { PivotSession, UnsavedTracker, type GizmoLike } from '../../../src/viewer/stitch-session.ts'
import { FakeEvent, FakeWindow, type FakeElement, type FakeTarget } from './support/fake-event-dom.ts'

// ─── The rig ─────────────────────────────────────────────────────────────────

const WIDTH = 800
const HEIGHT = 600

interface Point { x: number; y: number }

/** A spot on the canvas with no part of the gizmo under it. */
const EMPTY: Point = { x: 80, y: 80 }
/** The same spot, or a handle, after a drag to the right. */
const right = (from: Point): Point => ({ x: from.x + 60, y: from.y })

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function place(object: THREE.Object3D, matrix: number[]): void {
  new THREE.Matrix4().fromArray(matrix).decompose(object.position, object.quaternion, object.scale)
  object.updateMatrixWorld(true)
}

/** A canvas in a viewport, a camera, the real controls and move mode, with one thing that can be selected. */
function rig(t: TestContext, options: { coarse?: boolean; orbit?: boolean } = {}) {
  const win = new FakeWindow(options.coarse)
  const doc = win.document
  // TransformControls reads document.pointerLockElement on a press.
  const scope = globalThis as { document?: unknown }
  const documentBefore = scope.document
  scope.document = doc
  t.after(() => {
    scope.document = documentBefore
    assert.deepEqual(win.errors, [], 'no listener threw')
  })

  const viewport = doc.createElement('div')
  const canvas = doc.createElement('canvas')
  doc.body.appendChild(viewport)
  viewport.appendChild(canvas)

  const camera = new THREE.PerspectiveCamera(60, WIDTH / HEIGHT, 0.01, 800)
  camera.position.set(0, 4, 6)
  camera.lookAt(0, 0, 0)
  const scene = new THREE.Scene()
  const thing = new THREE.Object3D()
  thing.name = 'Kitchen'
  scene.add(thing)

  // The order viewer.ts creates them in: the camera's listeners are on the canvas before the gizmo's.
  const orbit = options.orbit ? new OrbitControls(camera, canvas as unknown as HTMLElement) : null
  const gizmo = new TransformControls(camera, canvas as unknown as HTMLElement)
  scene.add(gizmo.getHelper())
  const state = { cameraEnabled: true }
  gizmo.addEventListener('dragging-changed', (event) => {
    state.cameraEnabled = !event.value
    if (orbit) orbit.enabled = state.cameraEnabled
  })

  const tracker = new UnsavedTracker()
  tracker.track(thing)
  const unsaved = (): THREE.Object3D[] => tracker.dirty(() => true)
  /** Each takes the server's answer to a Save: nothing to take the moves, or why it refused them. */
  const saves: Array<(refusal?: string) => void> = []
  let problem: string | null = null
  const chosen: boolean[] = []
  const mode = createMoveMode({
    gizmo,
    canvas: canvas as unknown as HTMLElement,
    viewport: viewport as unknown as HTMLElement,
    targetName: () => (gizmo.object ? 'Kitchen' : null),
    unsaved: () => unsaved().map((object) => object.name),
    save: () => new Promise<void>((resolve) => {
      saves.push((refusal) => {
        problem = refusal ?? null
        if (!refusal) for (const object of unsaved()) tracker.markSaved(object)
        resolve()
      })
    }),
    saveProblem: () => problem,
    discard: () => { for (const object of unsaved()) place(object, tracker.baselineOf(object)!) },
    setMode: (next) => gizmo.setMode(next),
    mode: () => gizmo.mode,
    changed: (on) => { chosen.push(on) },
  }, win as unknown as Window)
  // viewer.ts redraws its readout, and with it move mode, on every step of a drag.
  gizmo.addEventListener('objectChange', () => mode.sync())

  const render = (): void => {
    camera.updateMatrixWorld()
    scene.updateMatrixWorld()
  }
  render()

  /** Where the X arrow is on the canvas, from the size TransformControls draws it at. */
  function arrow(): Point {
    const at = gizmo.object!.getWorldPosition(new THREE.Vector3())
    const drawn = camera.position.distanceTo(at) * Math.min(1.9 * Math.tan((Math.PI * camera.fov) / 360), 7) * gizmo.size / 4
    const tip = at.clone().setX(at.x + 0.45 * drawn).project(camera)
    return { x: ((tip.x + 1) / 2) * WIDTH, y: ((1 - tip.y) / 2) * HEIGHT }
  }

  /** The fingers the browser still counts as down. */
  const fingersDown = new Set<number>()
  function pointer(pointerType: 'mouse' | 'touch', pointerId: number) {
    let primary = pointerType === 'mouse'
    const fire = (type: string, at: Point, target: FakeTarget = canvas): void => {
      // As a browser marks them: a mouse is always primary, a finger only when it lands with no other one down.
      if (pointerType === 'touch') {
        if (type === 'pointerdown') {
          primary = fingersDown.size === 0
          fingersDown.add(pointerId)
        } else if (type === 'pointerup' || type === 'pointercancel') fingersDown.delete(pointerId)
      }
      target.dispatchEvent(new FakeEvent(type, {
        pointerId, pointerType, isPrimary: primary, button: type === 'pointermove' ? -1 : 0,
        clientX: at.x, clientY: at.y, pageX: at.x, pageY: at.y, ctrlKey: false, metaKey: false, shiftKey: false,
      }))
      render()
    }
    return {
      /** Lifted where the page did not hear it. */
      lost: (): void => { fingersDown.delete(pointerId) },
      down: (at: Point, target?: FakeElement) => fire('pointerdown', at, target),
      move: (at: Point) => fire('pointermove', at),
      up: (at: Point, target?: FakeElement) => fire('pointerup', at, target),
      cancel: (at: Point) => fire('pointercancel', at),
      /** Press the X arrow and drag it, without letting go. Returns where the pointer is. */
      drag(): Point {
        const at = arrow()
        fire('pointerdown', at)
        fire('pointermove', right(at))
        return right(at)
      },
    }
  }

  const banner = viewport.children.find((child) => child.id === 'move-banner')!
  const buttons = (): FakeElement[] => banner.findAll((element) => element.tagName === 'BUTTON')

  return {
    win, doc, canvas, camera, scene, gizmo, thing, tracker, mode, state, saves, chosen, banner, render, arrow, buttons,
    mouse: pointer('mouse', 1),
    finger: (id: number) => pointer('touch', id),
    /** What viewer.ts does for a selection: attach, redraw, then say who picked it. */
    select(byPerson: boolean): void {
      gizmo.attach(thing)
      mode.sync()
      mode.selected(byPerson)
      render()
    },
    escape(): void {
      doc.body.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }))
      render()
    },
    said: (): string => banner.byClass('mode-banner-text')[0]!.textContent,
    offered: (): string[] => buttons().map((button) => button.id.replace('move-banner-', '')),
    button: (id: string): FakeElement => buttons().find((button) => button.id === `move-banner-${id}`)!,
    drawn: (): boolean => gizmo.getHelper().visible,
    /** Whether the thing is still where it was put. */
    unmoved: (): boolean => thing.position.length() < 1e-9,
  }
}

// ─── The rules ───────────────────────────────────────────────────────────────

test('only Move mode, or a mouse on a thing the person picked, lets a drag move things', () => {
  for (const chosen of [false, true]) {
    for (const picked of [false, true]) {
      for (const touch of [false, true]) {
        assert.equal(gizmoLive({ chosen, picked, touch }), chosen || (picked && !touch), JSON.stringify({ chosen, picked, touch }))
      }
    }
  }
})

test('the banner has nothing to say unless Move mode is on or a move is unsaved', () => {
  assert.equal(bannerFor({ chosen: false, target: 'Kitchen', unsaved: [], mode: 'translate' }), null)
  assert.equal(bannerFor({ chosen: false, target: null, unsaved: [], mode: 'rotate' }), null)
})

test('in Move mode the banner says what a drag will do, and asks for a pick when nothing is held', () => {
  const view = (mode: string, target: string | null = 'Kitchen') => bannerFor({ chosen: true, target, unsaved: [], mode })
  assert.deepEqual(view('translate', null), { text: 'Tap a scan or an object to move it', tone: 'info', actions: ['done'] })
  assert.deepEqual(view('translate'), { text: 'Move Kitchen: drag an arrow', tone: 'info', actions: ['turn', 'done'] })
  assert.deepEqual(view('rotate'), { text: 'Turn Kitchen: drag the ring', tone: 'info', actions: ['turn', 'done'] })
  assert.deepEqual(view('scale'), { text: 'Resize Kitchen: drag a handle', tone: 'info', actions: ['done'] })
})

test('an unsaved move is named or counted with Discard and Save, and Done only in Move mode', () => {
  const one = bannerFor({ chosen: false, target: null, unsaved: ['Kitchen'], mode: 'translate' })
  assert.deepEqual(one, { text: 'Kitchen moved · not saved', tone: 'check', actions: ['discard', 'save'] })
  const two = bannerFor({ chosen: true, target: 'Kitchen', unsaved: ['Kitchen', 'Sofa'], mode: 'rotate' })
  assert.deepEqual(two, { text: '2 things moved · not saved', tone: 'check', actions: ['discard', 'save', 'done'] })
})

// ─── The gizmo and the banner ────────────────────────────────────────────────

test('the scan the editor picked on load has no live gizmo; a mouse gets one for the person\'s own pick', (t) => {
  const view = rig(t)
  view.select(false)
  assert.equal(view.gizmo.enabled, false)
  assert.equal(view.drawn(), false)
  view.mouse.drag()
  view.mouse.up(EMPTY)
  assert.ok(view.unmoved(), 'a press on a gizmo that is not live moves nothing')

  view.select(true)
  assert.equal(view.gizmo.enabled, true)
  assert.equal(view.drawn(), true)
  assert.equal(view.gizmo.size, 1)
  const end = view.mouse.drag()
  assert.equal(view.gizmo.dragging, true)
  assert.equal(view.state.cameraEnabled, false)
  view.mouse.up(end)
  assert.ok(view.thing.position.x > 0.1, 'the drag moved the thing')
  assert.equal(view.gizmo.dragging, false)
  assert.equal(view.state.cameraEnabled, true)
})

test('outside Move mode a finger looks around, even on a thing the person picked', (t) => {
  const view = rig(t, { coarse: true, orbit: true })
  view.select(true)
  assert.equal(view.drawn(), false)
  const before = view.camera.position.clone()
  const finger = view.finger(10)
  finger.up(finger.drag())
  assert.ok(view.unmoved())
  assert.ok(!view.camera.position.equals(before), 'the swipe turned the view')
})

test('Move mode gives a finger larger handles that drag, and Done takes them away', (t) => {
  const view = rig(t, { coarse: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  assert.equal(view.mode.active, true)
  assert.equal(view.gizmo.enabled, true)
  assert.equal(view.drawn(), true)
  assert.equal(view.gizmo.size, 1.4)
  assert.equal(view.chosen.at(-1), true)
  const finger = view.finger(10)
  finger.up(finger.drag())
  assert.ok(view.thing.position.x > 0.1)

  view.button('done').click()
  view.render()
  assert.equal(view.mode.active, false)
  assert.equal(view.chosen.at(-1), false)
  assert.equal(view.gizmo.enabled, false)
  assert.equal(view.drawn(), false)
})

test('a gizmo holding nothing is not drawn, and the banner asks for a pick', (t) => {
  const view = rig(t, { coarse: true })
  view.mode.enter('translate')
  assert.equal(view.drawn(), false)
  assert.equal(view.banner.hidden, false)
  assert.equal(view.said(), 'Tap a scan or an object to move it')
  view.select(true)
  assert.equal(view.drawn(), true)
  view.gizmo.detach()
  view.mode.sync()
  assert.equal(view.drawn(), false)
})

test('the banner switches between Move and Turn, and Escape leaves Move mode', (t) => {
  const view = rig(t)
  view.select(true)
  assert.equal(view.banner.hidden, true)
  view.mode.enter('translate')
  assert.equal(view.banner.getAttribute('role'), 'status')
  assert.equal(view.banner.dataset['tone'], 'info')
  assert.equal(view.said(), 'Move Kitchen: drag an arrow')
  assert.deepEqual(view.offered(), ['turn', 'done'])
  assert.equal(view.button('turn').textContent, 'Turn')

  view.button('turn').click()
  assert.equal(view.gizmo.mode, 'rotate')
  assert.equal(view.said(), 'Turn Kitchen: drag the ring')
  assert.equal(view.button('turn').textContent, 'Move')
  view.button('turn').click()
  assert.equal(view.gizmo.mode, 'translate')

  // An Escape another tool has used (Add, Area) is left to it: one press does one thing.
  const used = new FakeEvent('keydown', { key: 'Escape' })
  used.preventDefault()
  view.doc.body.dispatchEvent(used)
  assert.equal(view.mode.active, true)
  view.escape()
  assert.equal(view.mode.active, false)
  assert.equal(view.banner.hidden, true)
})

test('a moved thing is named until Discard puts it back', (t) => {
  const view = rig(t)
  view.select(true)
  view.mouse.up(view.mouse.drag())
  assert.equal(view.banner.hidden, false)
  assert.equal(view.banner.dataset['tone'], 'check')
  assert.equal(view.said(), 'Kitchen moved · not saved')
  assert.deepEqual(view.offered(), ['discard', 'save'])
  view.button('discard').click()
  assert.ok(view.unmoved())
  assert.equal(view.banner.hidden, true)
})

test('Save reads Saving and cannot be pressed again, and the banner goes when it is done', async (t) => {
  const view = rig(t)
  view.select(true)
  view.mouse.up(view.mouse.drag())
  view.button('save').click()
  assert.equal(view.button('save').textContent, 'Saving')
  assert.equal(view.button('save').disabled, true)
  view.button('save').click()
  assert.equal(view.saves.length, 1)
  view.saves[0]!()
  await settle()
  assert.equal(view.banner.hidden, true)
})

// ─── A press that turns out not to be a move ─────────────────────────────────

test('a second finger ends a drag, puts the thing back and leaves the pinch to the camera', (t) => {
  const view = rig(t, { coarse: true, orbit: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const first = view.finger(10)
  const second = view.finger(11)
  const at = first.drag()
  assert.ok(view.thing.position.x > 0.1)
  second.down(EMPTY)
  assert.ok(view.unmoved(), 'put back where the drag began')
  assert.equal(view.gizmo.dragging, false)
  assert.equal(view.gizmo.enabled, false)
  assert.equal(view.banner.hidden, false)
  assert.equal(view.said(), 'Move Kitchen: drag an arrow')

  const distance = view.camera.position.length()
  second.move({ x: 40, y: 40 })
  first.move(right(at))
  assert.ok(view.unmoved(), 'neither finger moves the thing')
  assert.notEqual(view.camera.position.length(), distance, 'the pinch reached the camera')

  second.up(EMPTY)
  assert.equal(view.gizmo.enabled, false, 'one finger of the pinch is still down')
  first.up(at)
  assert.equal(view.gizmo.enabled, true)
  assert.equal(view.drawn(), true)
})

test('a touch the system takes back puts the thing back, and the next swipe turns the view', (t) => {
  const view = rig(t, { coarse: true, orbit: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const first = view.finger(10)
  const at = first.drag()
  first.cancel(at)
  assert.ok(view.unmoved())
  assert.equal(view.gizmo.dragging, false)
  assert.equal(view.gizmo.enabled, true)
  assert.equal(view.state.cameraEnabled, true)

  const before = view.camera.position.clone()
  const next = view.finger(11)
  next.down(EMPTY)
  next.move({ x: 200, y: 90 })
  next.up({ x: 200, y: 90 })
  assert.ok(view.unmoved())
  assert.ok(!view.camera.position.equals(before))
})

test('a cancelled drag puts the whole scan back through its pivot, not only the handle', (t) => {
  const view = rig(t, { coarse: true })
  const root = new THREE.Group()
  root.name = 'Kitchen scan'
  root.position.set(0.5, 0, 0)
  view.scene.add(root)
  const session = new PivotSession(view.gizmo as unknown as GizmoLike, {
    addToScene: (proxy) => { view.scene.add(proxy) },
    apply: place,
    changed: () => view.mode.sync(),
  })
  view.tracker.track(root)
  session.attachRoot(root, { kind: 'origin', local: { x: 0, y: 0, z: 0 } })
  view.mode.enter('translate')
  view.render()
  view.finger(10).drag()
  assert.ok(root.position.x > 0.6, 'the drag moved the scan')
  assert.equal(view.said(), 'Kitchen scan moved · not saved')
  view.finger(11).down(EMPTY)
  assert.ok(root.position.distanceTo(new THREE.Vector3(0.5, 0, 0)) < 1e-9, `the scan is back, not at ${root.position.x}`)
  assert.equal(view.tracker.isDirty(root), false)
  assert.equal(view.said(), 'Move Kitchen: drag an arrow')
})

// ─── Faults found and fixed ──────────────────────────────────────────────────

test('a second finger that lands on a handle does not start a drag', (t) => {
  const view = rig(t, { coarse: true, orbit: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const first = view.finger(10)
  first.down(EMPTY)
  view.finger(11).down(view.arrow())
  first.move({ x: EMPTY.x + 5, y: EMPTY.y + 5 })
  assert.equal(view.gizmo.dragging, false, 'a pinch is not a move')
  assert.ok(view.unmoved(), `the thing jumped to ${view.thing.position.toArray().join(', ')}`)
})

test('Escape during a drag leaves no drag behind', (t) => {
  const view = rig(t)
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const at = view.mouse.drag()
  view.escape()
  view.mouse.up(at)
  assert.equal(view.gizmo.dragging, false, 'TransformControls ignored the release: it was disabled mid-drag')
  assert.equal(view.state.cameraEnabled, true)
})

test('a finger on the view during a mouse drag puts the thing back', (t) => {
  const view = rig(t)
  view.select(true)
  view.mouse.drag()
  view.finger(20).down(EMPTY)
  assert.equal(view.gizmo.dragging, false)
  assert.ok(view.unmoved(), 'reset() does nothing once the gizmo is disabled')
})

test('a touch elsewhere on the page does not strand a mouse drag', (t) => {
  const view = rig(t)
  view.select(true)
  const at = view.mouse.drag()
  const finger = view.finger(20)
  finger.down(EMPTY, view.doc.body)
  finger.up(EMPTY, view.doc.body)
  view.mouse.up(at)
  assert.equal(view.gizmo.dragging, false, 'still dragging after the button was let go')
  assert.equal(view.state.cameraEnabled, true)
})

test('the press that brings a hidden gizmo back does not grab it', (t) => {
  const view = rig(t)
  view.select(true)
  const finger = view.finger(20)
  finger.down(EMPTY, view.doc.body)
  finger.up(EMPTY, view.doc.body)
  assert.equal(view.drawn(), false)
  view.mouse.move(EMPTY)
  const drawnBeforePress = view.drawn()
  const at = view.arrow()
  view.mouse.down(at)
  view.mouse.move(right(at))
  assert.ok(drawnBeforePress || view.unmoved(), 'a gizmo that was not drawn when the mouse was pressed moved the thing')
})

test('one finger the system takes back does not bring the gizmo back while another is down', (t) => {
  const view = rig(t, { coarse: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  view.finger(10).drag()
  const second = view.finger(11)
  second.down(EMPTY)
  second.cancel(EMPTY)
  view.finger(12).down(view.arrow())
  assert.equal(view.gizmo.dragging, false, 'finger 10 is still down, so this is a two-finger gesture')
})

test('Discard is not offered while a save is under way', (t) => {
  const view = rig(t)
  view.select(true)
  view.mouse.up(view.mouse.drag())
  view.button('save').click()
  const discard = view.buttons().find((button) => button.id === 'move-banner-discard')
  assert.ok(!discard || discard.disabled, 'the save cannot be called back, so the move is kept whatever Discard shows')
})

test('the banner keeps the keyboard focus on its button when it redraws', (t) => {
  const view = rig(t)
  view.select(true)
  view.mode.enter('translate')
  view.button('turn').click()
  assert.equal(view.doc.activeElement?.id, 'move-banner-turn')
})

test('Escape takes back the drag under way, and pressed again leaves Move mode', (t) => {
  const view = rig(t)
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const at = view.mouse.drag()
  view.escape()
  assert.ok(view.unmoved())
  assert.equal(view.mode.active, true)
  view.mouse.up(at)
  view.escape()
  assert.equal(view.mode.active, false)
  assert.equal(view.banner.hidden, true)
})

test('a finger lifted where the page did not hear it does not make the next touch a pinch', (t) => {
  const view = rig(t, { coarse: true })
  view.select(false)
  view.mode.enter('translate')
  view.render()
  const gone = view.finger(10)
  gone.down(EMPTY)
  gone.lost()
  view.finger(11).drag()
  assert.equal(view.gizmo.dragging, true)
  assert.ok(!view.unmoved())
})

// ─── Regressions ─────────────────────────────────────────────────────────────

test('the mouse keeps its drag when a finger touches elsewhere on the page', (t) => {
  const view = rig(t)
  view.select(true)
  const at = view.mouse.drag()
  const finger = view.finger(20)
  finger.down(EMPTY, view.doc.body)
  finger.up(EMPTY, view.doc.body)
  view.mouse.move({ x: at.x + 5, y: at.y })
  assert.equal(view.gizmo.dragging, true, 'the next move of the mouse cancelled its own drag')
  assert.ok(!view.unmoved(), 'and put the thing back')
})

test('pressing Save does not drop the keyboard\'s place', (t) => {
  const view = rig(t)
  view.select(true)
  view.mode.enter('translate')
  view.mouse.up(view.mouse.drag())
  view.button('save').focus()
  view.button('save').click()
  assert.ok(view.banner.contains(view.doc.activeElement), 'the redrawn button is disabled, so focus falls to the page')
})

test('a save that did not go through is said on the banner, where the moves are', () => {
  const view = bannerFor({ chosen: false, target: 'Kitchen', unsaved: ['Kitchen'], mode: 'translate', problem: 'Not saved. This link cannot save changes.' })
  assert.equal(view?.text, 'Kitchen moved · Not saved. This link cannot save changes.')
  assert.deepEqual(view?.actions, ['discard', 'save'])
})

test('the banner says why the server refused a save, and drops the reason while the next try is under way', async (t) => {
  const view = rig(t)
  view.select(true)
  view.mouse.up(view.mouse.drag())
  view.button('save').click()
  view.saves[0]!('Not saved. This link cannot save changes.')
  await settle()
  // On a phone the Edit panel that says so is shut: the banner is all there is.
  assert.equal(view.said(), 'Kitchen moved · Not saved. This link cannot save changes.')
  assert.deepEqual(view.offered(), ['discard', 'save'])
  view.button('save').click()
  assert.equal(view.said(), 'Kitchen moved · not saved')
})

// ─── viewer.ts's side ────────────────────────────────────────────────────────

// viewer.ts runs its DOM code when imported, so node cannot load it. These take its functions and lines from the source.
const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

test('the newest scan the editor picks by itself on load is not the person\'s pick', () => {
  // byPerson=false keeps a mouse's gizmo off it: a drag meant for the view would move the scan.
  assert.match(VIEWER, /^ *else if \(newest\) selectScan\(newest\.scanId, true, false, false\)$/m)
  assert.match(viewerFunction('selectScan'), /moveMode\?\.selected\(byPerson\)/)
})

test('switching Place leaves Move mode: the next one is not opened ready to be moved', () => {
  const calls: string[] = []
  let unsaved = 0
  const selectActiveProject = new Function(
    'moveMode', 'geoMap', 'unsavedChangeCount', 'window', 'placeHistory', 'hideInspectorOnly', 'loadWorldProject',
    `let activeProjectId = 'p1', followsNewestScan, selectedScanId, scanToPickAgain, selectedTransformTarget
    ${viewerFunction('leavesUnsaved')}
    ${viewerFunction('openPlace')}
    ${viewerFunction('selectActiveProject')}
    return selectActiveProject`,
  )(
    { exit: () => { calls.push('leave Move mode') } },
    { close: () => {} },
    () => unsaved,
    { confirm: () => false },
    { visit: (projectId: string) => { calls.push(`history ${projectId}`) } },
    () => {},
    () => { calls.push('load') },
  ) as (projectId: string) => void

  selectActiveProject('p1')
  assert.deepEqual(calls, [], 'the Place already open is left as it is')
  unsaved = 1
  selectActiveProject('p2')
  assert.deepEqual(calls, [], 'so is one the person decided not to leave')
  unsaved = 0
  selectActiveProject('p2')
  assert.deepEqual(calls, ['history p2', 'leave Move mode', 'load'])
})

test('a tap on a label chip finds its object: the chip under the point, else for a finger the nearest one', () => {
  const chip = (left: number, top: number, hidden = false) => ({
    classList: { contains: (name: string) => hidden && name === 'is-hidden' },
    getBoundingClientRect: () => ({ left, right: left + 80, top, bottom: top + 20 }),
  })
  const sofa = new THREE.Group()
  const marker = new THREE.Mesh()
  // As updateLabels holds them: a chip of the scan's object, of a marker the view can pick anyway, of a drawn box that is
  // no object of the scan, and a hidden one.
  const labels = [
    { el: chip(100, 100), object: sofa, target: sofa },
    { el: chip(100, 125), object: marker },
    { el: chip(300, 100), object: new THREE.Object3D() },
    { el: chip(500, 100, true), object: new THREE.Group(), target: new THREE.Group() },
  ]
  const chipAt = new Function('labels', 'THREE', `${viewerFunction('chipAt')}return chipAt`)(labels, THREE) as
    (x: number, y: number, slackPx: number) => THREE.Object3D | null

  assert.equal(chipAt(140, 110, 0), sofa)
  assert.equal(chipAt(140, 135, 0), marker)
  assert.equal(chipAt(140, 121, 0), null, 'between two chips a mouse hits neither')
  assert.equal(chipAt(140, 121, 8), sofa, 'a finger takes the nearer')
  assert.equal(chipAt(140, 124, 8), marker)
  assert.equal(chipAt(340, 110, 8), null, 'a box that is no object of the scan picks nothing')
  assert.equal(chipAt(540, 110, 8), null, 'a hidden chip picks nothing')
})

test('a click on the view tries the chips first, with a finger\'s slack, and picks what it finds', () => {
  const click = VIEWER.slice(VIEWER.indexOf("canvas.addEventListener('click'"))
  assert.match(click, /^ *const finger = \(press\?\.tolerancePx \?\? 0\) > dragToleranceFor\('mouse'\)$/m)
  assert.match(click, /^ *const chipped = ROOM_VIEW_ON \? null : chipAt\(event\.clientX, event\.clientY, finger \? 8 : 0\)\n *if \(chipped\) \{\n *pickFromView\(chipped\)\n *return\n *\}$/m)
  // The phone's 3D view tries its own names, dots and bubbles there, after placing and measuring took their taps.
  const mark = click.indexOf('if (ROOM_VIEW_ON && openRoomMarkAt(event.clientX, event.clientY, finger ? ROOM_MARK_SLACK_PX : 0)) return')
  assert.ok(mark > click.indexOf('measure.handleClick(') && mark < click.indexOf('editor.pick('))
})

test('the banner is told why a save failed: the server\'s refusal, else that Save will try again', () => {
  const lines = VIEWER.split('\n').filter((line) => line.trimStart().startsWith('saveProblem:'))
  assert.equal(lines.length, 1, 'viewer.ts gives Move mode one saveProblem')
  const problem = (state: string, refusedCount: number): unknown =>
    new Function('editSaveState', 'editSaves', 'refusalCopy', 'RETRY_COPY', `return ({ ${lines[0]} }).saveProblem()`)(
      state, { refusedCount }, () => 'the refusal', 'try again')
  assert.equal(problem('saved', 0), null)
  assert.equal(problem('failed', 0), 'try again')
  assert.equal(problem('failed', 1), 'the refusal')
})
