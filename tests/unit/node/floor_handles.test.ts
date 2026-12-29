/**
 * Moving a thing along the floor (src/viewer/floor-handles.ts): the arrows, the ring and the thing itself are dragged with
 * three's own TransformControls and presses that travel through a stand-in DOM (./support/fake-event-dom.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/floor_handles.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { boxCorners, createFloorHandles, footOf } from '../../../src/viewer/floor-handles.ts'
import { FakeEvent, FakeWindow } from './support/fake-event-dom.ts'

const WIDTH = 800
const HEIGHT = 600

/** A 1 m box on the floor seen from above and in front, 2 m right of the middle. */
function rig(t: TestContext) {
  const win = new FakeWindow(false)
  const doc = win.document
  const scope = globalThis as { document?: unknown }
  const before = scope.document
  scope.document = doc
  t.after(() => {
    scope.document = before
    assert.deepEqual(win.errors, [], 'no listener threw')
  })
  const canvas = doc.createElement('canvas')
  doc.body.appendChild(canvas)
  const camera = new THREE.PerspectiveCamera(60, WIDTH / HEIGHT, 0.01, 100)
  camera.position.set(0, 6, 6)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  const scene = new THREE.Scene()
  const thing = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  thing.position.set(2, 0.5, 0)
  scene.add(thing)
  const [gizmo, ring] = [0, 1].map(() => new TransformControls(camera, canvas as unknown as HTMLElement)) as [TransformControls, TransformControls]
  scene.add(gizmo.getHelper())
  gizmo.attach(thing)
  const heard: string[] = []
  gizmo.addEventListener('objectChange', () => { heard.push('moved') })
  gizmo.addEventListener('dragging-changed', (event) => { heard.push(event.value ? 'down' : 'up') })
  const half = new THREE.Vector3(0.5, 0.5, 0.5)
  const handles = createFloorHandles({ gizmo, ring, canvas: canvas as unknown as HTMLElement, camera, scene: () => scene, corners: () => boxCorners(half.clone().negate(), half, thing.matrixWorld) })
  // Small, so most of the box is clear of the arrows and the ring. Move mode turns them on.
  handles.control.setSize(0.3)
  gizmo.enabled = false
  const move = (): void => {
    handles.show()
    handles.control.enabled = true
    scene.updateMatrixWorld()
  }
  scene.updateMatrixWorld()
  const screen = (at: THREE.Vector3): { x: number; y: number } => {
    const seen = at.clone().project(camera)
    return { x: ((seen.x + 1) / 2) * WIDTH, y: ((1 - seen.y) / 2) * HEIGHT }
  }
  const fire = (type: string, at: { x: number; y: number }, pointerId = 1): void => {
    canvas.dispatchEvent(new FakeEvent(type, { pointerId, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, clientX: at.x, clientY: at.y, pageX: at.x, pageY: at.y }))
    scene.updateMatrixWorld()
  }
  return { scene, thing, gizmo, ring, handles, heard, screen, fire, move }
}

test('a box\'s foot goes round its four lowest corners', () => {
  const foot = footOf(boxCorners({ x: -1, y: 0, z: -2 }, { x: 1, y: 3, z: 2 }, new THREE.Matrix4()))
  assert.deepEqual(foot.map((at) => at.toArray()), [[-1, 0, -2], [1, 0, -2], [1, 0, 2], [-1, 0, 2]])
})

test('the handles lie on the floor with an outline where the thing was and go without a trace', (t) => {
  const { scene, gizmo, ring, handles } = rig(t)
  const before = scene.children.length
  handles.show()
  assert.equal(handles.shown, true)
  assert.deepEqual([gizmo.mode, gizmo.showY, gizmo.showXZ, ring.mode, ring.showX, ring.showZ], ['translate', false, false, 'rotate', false, false])
  assert.ok(scene.children.some((child) => child instanceof THREE.LineLoop))
  handles.hide()
  assert.equal(scene.children.length, before)
  assert.deepEqual([handles.shown, ring.enabled, ring.object], [false, false, undefined])
})

test('dragging the thing itself moves it along the floor and one drag is said from one place', (t) => {
  const { thing, handles, heard, screen, fire, move } = rig(t)
  // On top of the box, near its far corner: clear of the arrows and the ring.
  const from = new THREE.Vector3(1.7, 1, -0.45)
  fire('pointerdown', screen(from))
  assert.equal(handles.dragging, false, 'not before Move is pressed')
  move()
  fire('pointerdown', screen(from))
  assert.equal(handles.dragging, true)
  fire('pointermove', screen(new THREE.Vector3(0.7, 1, 0.55)))
  fire('pointerup', screen(new THREE.Vector3(0.7, 1, 0.55)))
  assert.ok(thing.position.distanceTo(new THREE.Vector3(1, 0.5, 1)) < 1e-6, JSON.stringify(thing.position))
  assert.deepEqual(heard, ['down', 'moved', 'up'])
  assert.equal(handles.dragging, false)
})

test('a drag that is called off puts the thing back', (t) => {
  const { thing, handles, heard, screen, fire, move } = rig(t)
  move()
  fire('pointerdown', screen(new THREE.Vector3(1.7, 1, -0.45)))
  fire('pointermove', screen(new THREE.Vector3(-1, 1, 0)))
  assert.notEqual(thing.position.x, 2)
  assert.equal(handles.cancelDrag(), true)
  assert.ok(thing.position.distanceTo(new THREE.Vector3(2, 0.5, 0)) < 1e-9)
  assert.equal(heard.at(-1), 'up')
  assert.equal(handles.cancelDrag(), false, 'nothing is being dragged now')
})

test('handles taken away mid-drag end the drag where it is and the editor hears it end', (t) => {
  const { thing, handles, heard, screen, fire, move } = rig(t)
  move()
  fire('pointerdown', screen(new THREE.Vector3(1.7, 1, -0.45)))
  fire('pointermove', screen(new THREE.Vector3(0.7, 1, 0.55)))
  const at = thing.position.clone()
  handles.hide()
  assert.equal(handles.dragging, false)
  assert.ok(thing.position.equals(at), 'left where it was dragged to')
  fire('pointerup', screen(new THREE.Vector3(0.7, 1, 0.55)))
  assert.deepEqual(heard.filter((word) => word !== 'moved'), ['down', 'up'])
})

test('a turn cut short by the handles going ends there, with nothing left for Move mode to put back', (t) => {
  const { ring, handles, heard, move } = rig(t)
  move()
  ring.dragging = true
  handles.hide()
  assert.deepEqual([ring.dragging, handles.dragging, heard], [false, false, ['down', 'up']])
  // What Move mode does when it ends with a drag under way. The ring has no object by now.
  assert.doesNotThrow(() => handles.control.reset())
})

test('the ring tells the editor what it did through the arrows\' gizmo, which waits meanwhile', (t) => {
  const { gizmo, ring, heard, move } = rig(t)
  move()
  ring.dispatchEvent({ type: 'dragging-changed', value: true })
  assert.equal(gizmo.enabled, false)
  ring.dispatchEvent({ type: 'objectChange' })
  ring.dispatchEvent({ type: 'dragging-changed', value: false })
  assert.equal(gizmo.enabled, true)
  assert.deepEqual(heard, ['down', 'moved', 'up'])
})

test('the ring turns in the steps the arrows snap to when it is dragged, which Snap dragging to may have changed since it showed', (t) => {
  const { gizmo, ring, move } = rig(t)
  move()
  assert.equal(ring.rotationSnap, null)
  // Snap dragging to "5 cm and 2°", chosen with the handles up, sets the arrows (StitchSession.setSnap).
  gizmo.setRotationSnap(THREE.MathUtils.degToRad(2))
  ring.dispatchEvent({ type: 'dragging-changed', value: true })
  assert.equal(ring.rotationSnap, THREE.MathUtils.degToRad(2))
  ring.dispatchEvent({ type: 'dragging-changed', value: false })
  // And Off.
  gizmo.setRotationSnap(null)
  ring.dispatchEvent({ type: 'dragging-changed', value: true })
  assert.equal(ring.rotationSnap, null)
  ring.dispatchEvent({ type: 'dragging-changed', value: false })
})

test('Move mode turns the arrows and the ring on and off as one', (t) => {
  const { gizmo, ring, handles } = rig(t)
  handles.show()
  handles.control.enabled = false
  handles.control.getHelper().visible = false
  assert.deepEqual([gizmo.enabled, ring.enabled, gizmo.getHelper().visible, ring.getHelper().visible], [false, false, false, false])
  handles.control.enabled = true
  handles.control.setSize(1.4)
  assert.deepEqual([gizmo.enabled, ring.enabled, gizmo.size, ring.size], [true, true, 1.4, 1.4])
})
