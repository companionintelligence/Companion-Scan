/**
 * The headset panel with a room (src/ar/xr-session-panel.ts): what it reads from the scene and the page, and what its
 * buttons and a controller's trigger do. Set up room calls the scene's startRoomSetup() on the press and never on its
 * own; Export presses the page's own export button; Add tag puts the card in tag mode, Previous and Next (and a
 * thumbstick flick) cycle the headset editor's short list, and a trigger aimed at the room, not at the card, places the
 * label where the ray meets the room, as ADD_MANUAL_TAG_EVENT (src/shared/scan-events.ts).
 *
 * The panel runs on three.js with no WebGL (nothing is drawn: the stand-in canvas has no 2-D context), a stand-in page and
 * a stand-in session whose one controller the test aims.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/xr_session_panel_scene.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { XrSessionPanel, pressedByXrPanel } from '../../../src/ar/xr-session-panel.ts'
import { PANEL_PX, panelButtons, panelLines, panelPointToWorld, type PanelState } from '../../../src/ar/xr-panel-layout.ts'
import { ADD_MANUAL_TAG_EVENT, type AddManualTagDetail } from '../../../src/shared/scan-events.ts'
import { OTHER_LABEL } from '../../../src/shared/thing-categories.ts'
import type { SceneCapability } from '../../../src/ar/provider.ts'
import type { Quat, SceneGraphSummary, Vec3 } from '../../../src/world/types.ts'

// The page's window, for the event the panel dispatches.
const page = new EventTarget()
;(globalThis as { window?: unknown }).window = page

type Pose = { position: Vec3; rotation: Quat }

/** The quaternion that turns -Z, the way a controller points, towards `d`. */
function aimAt(d: Vec3): Quat {
  const len = Math.hypot(d.x, d.y, d.z)
  const b = { x: d.x / len, y: d.y / len, z: d.z / len }
  const q = { x: b.y, y: -b.x, z: 0, w: 1 - b.z }
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
}

/** A page with the scanner's controls, each recording its clicks and whether the panel's mark was on during each. */
function stubPage() {
  const clicks: string[] = []
  const marked: boolean[] = []
  const element = (id: string, extra: Record<string, unknown> = {}) => {
    const el = {
      id,
      disabled: false,
      textContent: '',
      isConnected: true,
      dataset: {} as Record<string, string>,
      classList: { contains: () => false },
      click: () => {
        clicks.push(id)
        marked.push(pressedByXrPanel(el as unknown as Element))
      },
      closest: () => null,
      ...extra,
    }
    return el
  }
  const elements: Record<string, ReturnType<typeof element>> = {
    'stream-btn': element('stream-btn'),
    'stop-scan-btn': element('stop-scan-btn'),
    'capture-btn': element('capture-btn'),
    'panel-export-glb-btn': element('panel-export-glb-btn', { textContent: 'Export GLB' }),
    'status-text': element('status-text', { textContent: 'Tracking' }),
    'room-sweep-hint': element('room-sweep-hint'),
    'room-arc-progress': element('room-arc-progress'),
    'stream-count': element('stream-count', { textContent: '0' }),
  }
  const doc = {
    getElementById: (id: string) => elements[id] ?? null,
    createElement: () => ({ width: 0, height: 0 }),
  } as unknown as Document
  return { doc, elements, clicks, marked }
}

/** A floor plane 10 m across at y = 0: what the scene knows of the room. */
function floorScene(): SceneGraphSummary {
  const polygon: Array<[number, number]> = [[-5, -5], [5, -5], [5, 5], [-5, 5]]
  return {
    version: 1,
    source: 'webxr',
    floorY: 0,
    ceilingY: null,
    planes: [{
      id: 'plane-x-1',
      semanticLabel: 'floor',
      rawSemanticLabel: 'floor',
      orientation: 'horizontal',
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      polygon,
      outline: polygon.map(([x, z]) => [x, 0, z]),
      areaM2: 100,
      source: 'webxr',
    }],
    meshes: [],
    volumes: [],
  }
}

function stubScene(roomSetup = true) {
  const asked: number[] = []
  const scene: SceneCapability = {
    snapshot: floorScene,
    meshGeometry: () => null,
    counts: () => ({ planes: 1, meshes: 0, volumes: 0 }),
    get roomSetupAvailable() { return roomSetup && asked.length === 0 },
    startRoomSetup: async () => { asked.push(1); return true },
    onChange: () => () => {},
  }
  return { scene, asked }
}

class Rig {
  readonly listeners = new Map<string, Array<(event: unknown) => void>>()
  readonly raySpace = {}
  readonly refSpace = {}
  readonly controller: { targetRayMode: string; targetRaySpace: object; handedness: string; gamepad: { axes: number[] } }
  rayPose: Pose = { position: { x: 0.15, y: 1.3, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  time = 1_000
  readonly session: XRSession
  readonly panel: XrSessionPanel
  readonly world = new THREE.Scene()
  readonly page = stubPage()

  constructor(scene: SceneCapability | null, camera: 'live' | 'no-images' = 'live') {
    this.controller = { targetRayMode: 'tracked-pointer', targetRaySpace: this.raySpace, handedness: 'right', gamepad: { axes: [0, 0, 0, 0] } }
    const rig = this
    this.session = {
      inputSources: [this.controller],
      addEventListener(type: string, listener: (event: unknown) => void) {
        rig.listeners.set(type, [...(rig.listeners.get(type) ?? []), listener])
      },
      removeEventListener() {},
    } as unknown as XRSession
    this.panel = new XrSessionPanel(this.world, this.session, {
      refSpace: () => this.refSpace as XRReferenceSpace,
      describePose: () => 'pose: the camera (one view)',
      sceneGraph: () => scene,
      camera: () => camera,
      doc: this.page.doc,
    })
  }

  frame(): XRFrame {
    return {
      getPose: (space: unknown) => (space === this.raySpace ? { transform: { position: this.rayPose.position, orientation: this.rayPose.rotation } } : null),
    } as unknown as XRFrame
  }

  /** One frame, the viewer at (0, 1.6, 0) facing -Z: the card goes 0.75 m ahead of it. */
  tick(dtMs = 250): void {
    this.time += dtMs
    const viewer = { transform: { position: { x: 0, y: 1.6, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, views: [] } as unknown as XRViewerPose
    this.panel.onFrame(this.frame(), viewer, this.time)
  }

  get state(): PanelState {
    return (this.panel as unknown as { state: PanelState }).state
  }

  /** Points the controller at a panel button, centered unless aiming near an edge. */
  aimAtButton(action: string, across = 0.5): void {
    const placement = (this.panel as unknown as { placement: { position: Vec3; yaw: number } }).placement
    const button = panelButtons(this.state).find((b) => b.action === action)
    assert.ok(button, `the card has a ${action} button: ${panelButtons(this.state).map((b) => b.action).join(', ')}`)
    const target = panelPointToWorld(button.x + button.w * across, button.y + button.h / 2, placement)
    const o = this.rayPose.position
    this.rayPose = { position: o, rotation: aimAt({ x: target.x - o.x, y: target.y - o.y, z: target.z - o.z }) }
  }

  /** Points the controller at a spot in the room. */
  aimAtPoint(p: Vec3): void {
    const o = this.rayPose.position
    this.rayPose = { position: o, rotation: aimAt({ x: p.x - o.x, y: p.y - o.y, z: p.z - o.z }) }
  }

  select(): void {
    for (const listener of this.listeners.get('select') ?? []) listener({ frame: this.frame(), inputSource: this.controller })
  }

  press(action: string): void {
    this.aimAtButton(action)
    this.select()
    this.tick()
  }
}

test('with a room the card counts it and records, and Set up room asks the scene once, on the press', async (t) => {
  t.mock.method(console, 'log', () => {})
  const { scene, asked } = stubScene()
  const rig = new Rig(scene)
  for (let i = 0; i < 3; i++) rig.tick()
  assert.equal(asked.length, 0, 'never on its own')
  assert.deepEqual(rig.state.scene, { planes: 1, meshes: 0, volumes: 0, roomSetup: 'offered' })
  assert.equal(rig.state.camera, 'live')
  rig.press('room-setup')
  await new Promise((resolve) => setImmediate(resolve))
  rig.tick()
  assert.equal(asked.length, 1)
  assert.equal(rig.state.scene?.roomSetup, 'started')
  assert.match(rig.state.note ?? '', /Room setup started/)
  assert.ok(!panelButtons(rig.state).some((b) => b.action === 'room-setup'), 'not offered twice')
})

test('Export presses the page\'s export button, and not while it is disabled', (t) => {
  t.mock.method(console, 'log', () => {})
  const rig = new Rig(stubScene().scene)
  rig.tick()
  rig.press('export')
  assert.deepEqual(rig.page.clicks, ['panel-export-glb-btn'])
  rig.page.elements['panel-export-glb-btn']!.disabled = true
  rig.tick()
  rig.press('export')
  assert.deepEqual(rig.page.clicks, ['panel-export-glb-btn'], 'a disabled export is not pressed')
  assert.equal(panelButtons(rig.state).find((b) => b.action === 'export')?.enabled, false)
  rig.page.elements['panel-export-glb-btn']!.disabled = false
  rig.press('export')
  assert.equal(rig.page.clicks.length, 1, 'still drawn as disabled when selected')
  rig.press('export')
  assert.equal(rig.page.clicks.length, 2, 'enabled after the next frame')
})

test('the panel\'s press is marked on the page\'s control while its click runs, and only then (review C3)', (t) => {
  // src/main.ts reads the mark and does not stop the export at a confirm() the page cannot show inside the session.
  t.mock.method(console, 'log', () => {})
  const rig = new Rig(stubScene().scene)
  rig.tick()
  const button = rig.page.elements['panel-export-glb-btn']!
  rig.press('export')
  assert.deepEqual(rig.page.marked, [true], 'the export\'s click handlers see the panel\'s mark')
  assert.equal(pressedByXrPanel(button as unknown as Element), false, 'and it is gone once the click has run')
  assert.deepEqual(button.dataset, {})
  // A click that is not the panel's (the page's own button, on a phone) is not marked.
  button.click()
  assert.deepEqual(rig.page.marked, [true, false])
  // A handler that throws still leaves the control unmarked.
  button.click = () => { throw new Error('a failing handler') }
  rig.tick()
  assert.throws(() => rig.press('export'))
  assert.equal(pressedByXrPanel(button as unknown as Element), false)
  assert.equal(pressedByXrPanel(null), false)
})

/** Presses the grid's key with this caption. */
function pick(rig: Rig, label: string): void {
  const button = panelButtons(rig.state).find((b) => b.action.startsWith('pick-') && b.label === label)
  assert.ok(button, `${label} is on the grid`)
  rig.press(button.action)
}

test('Add a thing: one press on the grid picks it, and a trigger off the card places it there, filed under its group', (t) => {
  t.mock.method(console, 'log', () => {})
  const placed: AddManualTagDetail[] = []
  const listener = (event: Event) => placed.push((event as CustomEvent<AddManualTagDetail>).detail)
  page.addEventListener(ADD_MANUAL_TAG_EVENT, listener)
  const floor = () => {
    rig.aimAtPoint({ x: 0.15, y: 0, z: -2 })
    rig.tick()
    rig.tick()
  }
  const rig = new Rig(stubScene().scene)
  try {
    rig.tick()
    rig.press('add-tag')
    assert.equal(rig.state.mode, 'tag')
    assert.equal(rig.state.tag?.label, null)
    // Aimed at the floor with nothing picked, a trigger places nothing and says why.
    floor()
    rig.select()
    assert.equal(placed.length, 0)
    assert.equal(rig.state.note, 'Choose a thing first')

    pick(rig, 'Table')
    assert.equal(rig.state.tag?.label, 'table')
    assert.equal(rig.state.note, undefined)
    // A press aims at the card, so aim at the floor 2 m ahead again: the card says what the ray is on.
    floor()
    assert.equal(rig.state.tag?.aim, 'floor')
    rig.select()
    assert.equal(placed.length, 1)
    const tag = placed[0]!
    assert.equal(tag.label, 'table')
    assert.equal(tag.category, 'Furniture', 'filed under its group, in Memory\'s spelling')
    assert.equal(tag.sceneObjectId, 'plane-x-1')
    assert.ok(Math.abs(tag.worldPos.y) < 1e-9 && Math.abs(tag.worldPos.z + 2) < 1e-6 && Math.abs(tag.worldPos.x - 0.15) < 1e-6, JSON.stringify(tag.worldPos))
    rig.tick()
    assert.equal(rig.state.note, 'Placed: Table')
    // It stays picked, so a second one takes one more trigger.
    rig.select()
    assert.equal(placed.length, 2)
    // Aimed at the sky: nothing to place on, and the card says so.
    rig.aimAtPoint({ x: 0.15, y: 5, z: -1 })
    rig.select()
    assert.equal(placed.length, 2)
    rig.tick()
    assert.match(rig.state.note ?? '', /Nothing there to tag/)

    // Change goes back to the grid. A lamp has no category in Memory, so it is filed under none.
    rig.press('tag-back')
    assert.deepEqual([rig.state.tag?.label, rig.state.tag?.grid], [null, 'things'])
    pick(rig, 'Lamp')
    floor()
    rig.select()
    assert.deepEqual([placed[2]!.label, placed[2]!.category], ['lamp', null])

    // Something with no name of its own: More, a page on, then its group.
    rig.press('tag-back')
    rig.press('tag-more')
    rig.press('tag-next')
    pick(rig, 'Footwear')
    assert.deepEqual([rig.state.tag?.label, rig.state.tag?.group], [OTHER_LABEL, 'Footwear'])
    floor()
    rig.select()
    assert.deepEqual([placed[3]!.label, placed[3]!.category], [OTHER_LABEL, 'Footwear'])
    rig.tick()
    assert.equal(rig.state.note, 'Placed: Footwear')
    // Change returns to the page it was picked on, and Back from there to the named things.
    rig.press('tag-back')
    assert.deepEqual([rig.state.tag?.grid, rig.state.tag?.page, rig.state.tag?.label], ['groups', 1, null])
    rig.press('tag-back')
    assert.equal(rig.state.tag?.grid, 'things')

    // A trigger on the card is a press, never a tag.
    rig.press('tag-done')
    assert.equal(rig.state.mode, 'scan')
    floor()
    rig.select()
    assert.equal(placed.length, 4, 'out of tag mode, a trigger at the room does nothing')
    // Adding again starts on the named things, with nothing picked.
    rig.press('add-tag')
    assert.deepEqual([rig.state.tag?.grid, rig.state.tag?.label], ['things', null])
  } finally {
    page.removeEventListener(ADD_MANUAL_TAG_EVENT, listener)
    rig.panel.dispose()
  }
})

test('a thumbstick flick turns the groups\' page or swaps what is placed, once per push, in tag mode only', (t) => {
  t.mock.method(console, 'log', () => {})
  const rig = new Rig(stubScene().scene)
  const flick = (value: number) => {
    rig.controller.gamepad.axes[3] = value
    rig.tick()
    rig.tick()
    rig.controller.gamepad.axes[3] = 0
    rig.tick()
  }
  rig.tick()
  flick(-0.9)
  rig.press('add-tag')
  assert.deepEqual([rig.state.tag?.grid, rig.state.tag?.label], ['things', null], 'the flick before tag mode did nothing')
  flick(-0.9)
  assert.equal(rig.state.tag?.label, null, 'nothing is picked by a flick')
  pick(rig, 'Chair')
  flick(-0.9)
  assert.equal(rig.state.tag?.label, 'table', 'one push, one step, however long it is held')
  flick(0.9)
  assert.equal(rig.state.tag?.label, 'chair', 'down steps back')
  rig.press('tag-back')
  rig.press('tag-more')
  flick(0.9)
  assert.equal(rig.state.tag?.page, 0, 'the pages stop at the first')
  flick(-0.9)
  assert.equal(rig.state.tag?.page, 1)
  rig.panel.dispose()
})

test('without DOM overlay the panel mirrors each room sweep direction and clears it when tracking stops', () => {
  const rig = new Rig(null)
  for (const text of ['Tilt down and follow the floor along the walls.', 'Tilt up and follow the ceiling along the walls.', '']) {
    rig.page.elements['room-sweep-hint']!.textContent = text
    rig.tick()
    assert.equal(rig.state.sweepHint, text || undefined)
    assert.equal(rig.state.status, 'Tracking')
  }
})

test('without a room the card is the scan card it was: no room line, no Set up room, no Add tag', () => {
  const rig = new Rig(null)
  rig.tick()
  assert.equal(rig.state.scene, undefined)
  assert.deepEqual(panelButtons(rig.state).map((b) => b.action), ['export', 'toggle-scan', 'capture', 'finish-scan'])
  assert.ok(PANEL_PX.width > 0)
})

test('immersive browsers without DOM overlay mirror the live arc counter', () => {
  const rig = new Rig(null)
  rig.page.elements['room-sweep-hint']!.textContent = 'Keep it centered.'
  rig.page.elements['room-arc-progress']!.textContent = 'Object arc · 4/8 views'
  rig.tick()
  assert.equal(rig.state.sweepHint, 'Keep it centered. · Object arc · 4/8 views')
})


test('Finish & exit from the tag picker ends XR once before opening the normal review flow', async () => {
  const rig = new Rig(stubScene().scene, 'no-images')
  let release!: () => void
  let ends = 0
  rig.session.end = () => {
    ends++
    return new Promise<void>(resolve => { release = resolve })
  }
  rig.tick()
  rig.press('add-tag')
  rig.press('tag-more')
  rig.press('finish-scan')
  rig.press('finish-scan')
  assert.equal(rig.panel.finishing, true)
  assert.equal(ends, 1)
  assert.deepEqual(rig.page.clicks, [])
  release()
  await Promise.resolve()
  assert.deepEqual(rig.page.clicks, ['stop-scan-btn'])
  assert.deepEqual(rig.page.marked, [true])
  assert.equal(pressedByXrPanel(rig.page.elements['stop-scan-btn'] as unknown as Element), false)
})

test('a tracking-only session with no scene can retry a failed exit', async () => {
  const rig = new Rig(null, 'no-images')
  rig.session.end = async () => { throw new Error('end rejected') }
  rig.tick()
  rig.press('finish-scan')
  await Promise.resolve()
  rig.tick()
  assert.equal(rig.panel.finishing, false)
  assert.match(rig.state.note ?? '', /Could not leave AR/)
  assert.deepEqual(rig.page.clicks, [])
  rig.session.end = async () => {}
  rig.press('finish-scan')
  await Promise.resolve()
  assert.deepEqual(rig.page.clicks, ['stop-scan-btn'])
})

test('an old XR session cannot end a new walk', async () => {
  const rig = new Rig(null)
  rig.session.end = async () => {}
  rig.tick()
  rig.press('finish-scan')
  rig.page.elements['stop-scan-btn'] = stubPage().elements['stop-scan-btn']!
  await Promise.resolve()
  assert.deepEqual(rig.page.clicks, [])
})

test('A sustained turn retrieves controls for pinch-only users, while a short glance leaves them still', () => {
  const rig = new Rig(null)
  rig.tick()
  const position = () => (rig.panel as unknown as { placement: { position: Vec3 } }).placement.position
  const before = position()
  const turned = { transform: { position: { x: 0, y: 1.6, z: 0 }, orientation: { x: 0, y: 1, z: 0, w: 0 } } } as unknown as XRViewerPose
  rig.panel.onFrame(rig.frame(), turned, 2000)
  rig.panel.onFrame(rig.frame(), turned, 3000)
  assert.deepEqual(position(), before)
  rig.panel.onFrame(rig.frame(), turned, 3300)
  assert.ok(before.z < 0 && position().z > 0)
})

test('sync is available with a measured floor, with a live baseline and one mark', (t) => {
  t.mock.method(console, 'log', () => {})
  const { scene } = stubScene()
  const room = floorScene()
  scene.snapshot = () => room
  const rig = new Rig(scene)
  rig.tick()
  assert.equal(panelButtons(rig.state).some(b => b.action === 'tag-sync'), false)
  room.planes[0]!.epoch = 2
  rig.tick(1100)
  rig.press('tag-sync')
  assert.equal(rig.state.tag?.sync, 'origin')
  rig.press('tag-back')
  assert.equal(rig.state.mode, 'scan')
  rig.press('tag-sync')
  const point = (x: number) => {
    rig.aimAtPoint({ x, y: 0, z: -1.5 })
    rig.tick()
  }
  point(0)
  rig.select()
  point(.55)
  assert.equal(rig.state.tag?.sync, 'heading')
  assert.match(panelLines(rig.state).join(' '), /55 cm.*5 cm farther/)
  point(.599)
  assert.deepEqual(rig.state.tag?.floorAim, { ready: false, distanceCm: 59 })
  assert.equal(rig.world.getObjectByName('sync origin')?.visible, true)
  assert.equal(rig.world.getObjectByName('sync direction')?.visible, true)
  rig.select()
  assert.equal(rig.state.tag?.sync, 'heading')
  point(1.05)
  assert.match(panelLines(rig.state).join(' '), /105 cm.*save/i)
  assert.doesNotMatch(panelLines(rig.state).join(' '), /farther/)
  rig.select()
  rig.tick()
  assert.equal(rig.state.mode, 'scan')
  assert.equal(rig.world.getObjectByName('sync origin')?.visible, false)
  assert.equal(panelButtons(rig.state).find(b => b.action === 'tag-sync')?.enabled, false)
  rig.panel.dispose()
  assert.equal(rig.world.children.length, 0)
})

test('a tracking reset between presses invalidates the first corner and asks for a fresh pair', (t) => {
  t.mock.method(console, 'log', () => {})
  const { scene } = stubScene()
  let epoch = 3
  scene.snapshot = () => {
    const room = floorScene()
    room.planes[0]!.epoch = epoch
    return room
  }
  const rig = new Rig(scene)
  rig.tick()
  rig.press('tag-sync')
  rig.aimAtPoint({ x: 0, y: 0, z: -1.5 })
  rig.select()
  assert.equal(rig.state.tag?.sync, 'heading')
  epoch++
  rig.aimAtPoint({ x: 1, y: 0, z: -1.5 })
  rig.select()
  rig.tick()
  assert.equal(rig.state.tag?.sync, 'origin')
  assert.match(panelLines(rig.state).join(' '), /tracking changed/i)
  assert.equal(rig.world.getObjectByName('sync origin')?.visible, false)
  rig.press('tag-back')
  assert.equal(rig.state.syncStatus, 'ready')
  rig.panel.dispose()
})

test('a disappearing Skip target cannot turn a pinch into Finish before the next XR frame', async (t) => {
  t.mock.method(console, 'log', () => {})
  for (const scene of [null, stubScene().scene]) {
    const rig = new Rig(scene, 'no-images')
    let ends = 0
    rig.session.end = async () => { ends++ }
    const fields: Record<string, unknown> = {
      '.fp-guide': { hidden: false, classList: { contains: (name: string) => name === 'can-skip' } },
    }
    rig.page.elements['camera-hud'] = {
      ...rig.page.elements['status-text']!,
      querySelector: (selector: string) => fields[selector] ?? null,
    } as typeof rig.page.elements[string]
    rig.tick()
    rig.aimAtButton('guide', 0.9)
    // The blocking coach removes Skip. Finish now covers its right edge.
    fields['.fp-coach.is-block'] = {}
    rig.select()
    rig.select()
    assert.equal(ends, 0)
    rig.tick()
    rig.select()
    await Promise.resolve()
    assert.equal(ends, 1)
    assert.deepEqual(rig.page.clicks, ['stop-scan-btn'])
    rig.panel.dispose()
  }
})

for (const page of ['ask', 'things'] as const) test(`Find stays in ${page} when the chosen label disappears before the guide can start`, t => {
  t.mock.method(console, 'log', () => {})
  const rig = new Rig(stubScene().scene, 'no-images')
  const hud = Object.assign(new EventTarget(), rig.page.elements['status-text']!, {
    querySelector: (s: string) => s === '.fp-guide' ? { hidden: true } : null,
  })
  rig.page.elements['camera-hud'] = hud
  let names = ['table', 'stool']
  rig.page.doc.dispatchEvent = event => {
    if (event.type === 'scan:xr-things') (event as CustomEvent<(labels: string[]) => void>).detail(names)
    return true
  }
  const requests: string[] = []
  hud.addEventListener('scan:xr-find', event => {
    const name = (event as CustomEvent<string>).detail
    requests.push(name)
    if (names.includes(name)) event.preventDefault()
  })
  rig.tick()
  rig.press('ask')
  if (page === 'things') rig.press('things')
  names = ['stool']
  rig.press('find-0')
  assert.deepEqual(requests, ['table'])
  assert.equal(rig.state.walk?.page, page)
  assert.match(rig.state.note ?? '', /unavailable/)
  assert.deepEqual(rig.state.walk?.labels, ['stool'])
  rig.press('find-0')
  assert.deepEqual(requests, ['table', 'stool'])
  assert.equal(rig.state.walk?.page, 'walk')
  assert.deepEqual(rig.page.clicks, [])
  rig.panel.dispose()
})

test('Ask guides the wearer in XR without starting image capture, including tracking-only preview', (t) => {
  t.mock.method(console, 'log', () => {})
  const { scene } = stubScene()
  const rig = new Rig(scene, 'no-images')
  let skips = 0
  const card = Object.assign(new EventTarget(), { hidden: true, classList: { contains: (name: string) => name === 'can-skip' } })
  card.addEventListener('scan:xr-guide', () => {
    if (!card.hidden) skips++
    card.hidden = false
  })
  card.addEventListener('scan:xr-dismiss-guide', () => { card.hidden = true })
  const fields: Record<string, unknown> = {
    '.fp-guide': card, '.fp-guide-title': { textContent: 'Look up along the ceiling edge.' },
    '.fp-guide-detail': { textContent: 'Ceiling planes · 0 → 0' },
  }
  rig.page.elements['camera-hud'] = {
    ...rig.page.elements['status-text']!,
    querySelector: (selector: string) => fields[selector] ?? null,
  } as typeof rig.page.elements[string]
  rig.page.doc.dispatchEvent = () => true
  for (let i = 0; i < 3; i++) rig.tick()
  assert.equal(rig.state.walk?.guide, 'available')
  rig.press('ask')
  rig.press('guide')
  assert.equal(rig.state.walk?.page, 'walk')
  assert.match(rig.state.walk?.coach ?? '', /ceiling edge/)
  assert.match(rig.state.walk?.context ?? '', /0 → 0/)
  assert.equal(rig.state.walk?.guide, 'skippable')
  rig.press('guide')
  assert.equal(skips, 1)
  rig.press('dismiss-guide')
  assert.equal(card.hidden, true)
  assert.deepEqual(rig.page.clicks, [])
})
