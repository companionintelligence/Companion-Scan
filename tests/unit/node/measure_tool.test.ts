/**
 * The editor's distance tool (src/viewer/measure.ts, MeasureTool) puts its points on scan geometry only. It used to
 * keep the first ray hit on any visible Mesh. three.js's TransformControls leave an invisible plane in the scene
 * once the move tool has been used: a Mesh whose material is hidden while the Mesh itself stays visible. Taps on open
 * floor landed on that plane, half a metre or so above the floor, so two floor points 2.35 m apart read 2.24 m. The
 * area tool already passed the plane through (isPickable, src/viewer/measure-area-tool.ts). The distance tool now uses
 * the same rule.
 *
 * The gizmo is three.js's own, with the canvas stand-in tests/unit/node/stitch_real_gizmo.test.ts uses.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/measure_tool.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { MeasureTool, distanceLabel } from '../../../src/viewer/measure.ts'
import { describeHit } from '../../../src/viewer/measure-area-tool.ts'
import type { PointScale } from '../../../src/viewer/measure-area.ts'

/** The distance label is a DOM element: a stand-in for the little of `document` the tool uses, removed after the test. */
function fakeDocument(t: TestContext): void {
  const shell = globalThis as { document?: unknown }
  const before = shell.document
  shell.document = {
    createElement: () => ({
      id: '',
      textContent: '',
      className: '',
      classList: { add() {}, remove() {} },
      style: { setProperty() {} },
      remove() {},
    }),
  }
  t.after(() => {
    if (before === undefined) delete shell.document
    else shell.document = before
  })
}

const viewport = { clientWidth: 1000, clientHeight: 800, appendChild() {} } as unknown as HTMLElement

/**
 * A scan with a floor at y = 0, seen from above and to one side. The move tool's gizmo is on a pivot 1 m up, as the
 * editor puts it on a point inside the scan (src/viewer/stitch-session.ts), so its plane stands in front of the floor.
 */
function room() {
  const camera = new THREE.PerspectiveCamera(60, 1000 / 800, 0.01, 800)
  camera.position.set(5, 4, 6)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial())
  floor.name = 'floor'
  const scan = new THREE.Group()
  scan.add(floor)
  const scene = new THREE.Scene()
  scene.add(scan)
  const canvas = {
    style: {} as Record<string, string>,
    ownerDocument: { pointerLockElement: null },
    addEventListener() {},
    removeEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  }
  const controls = new TransformControls(camera, canvas as unknown as HTMLElement)
  const pivot = new THREE.Object3D()
  pivot.position.set(0, 1, 0)
  scene.add(pivot)
  controls.attach(pivot)
  scene.add(controls.getHelper())
  scene.updateMatrixWorld(true)
  return { camera, scene, scan, controls }
}

const ndcOf = (camera: THREE.Camera, point: THREE.Vector3) => {
  const projected = point.clone().project(camera)
  return { x: projected.x, y: projected.y }
}

const underGizmo = (object: THREE.Object3D): boolean => {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if ((node as { isTransformControlsRoot?: boolean }).isTransformControlsRoot) return true
  }
  return false
}

// Floor points behind the pivot from the camera: the gizmo's plane is between the camera and them.
const A = new THREE.Vector3(-1.2, 0, -0.9)
const B = new THREE.Vector3(-1.2, 0, 1.45)

/** The rule the distance tool had: the first hit on any visible Mesh or Points not named measure-. */
const oldRule = (hit: THREE.Intersection) =>
  (hit.object instanceof THREE.Mesh || hit.object instanceof THREE.Points) && hit.object.visible && !hit.object.name.startsWith('measure-')

test('under the rule the tool had, both taps land on the gizmo plane above the floor and the distance is wrong', () => {
  const { camera, scene } = room()
  const raycaster = new THREE.Raycaster()
  const landed = [A, B].map((point) => {
    const { x, y } = ndcOf(camera, point)
    raycaster.setFromCamera(new THREE.Vector2(x, y), camera)
    const first = raycaster.intersectObjects(scene.children, true).filter(oldRule)[0]
    assert.ok(first && underGizmo(first.object), 'the test only means something while the plane is in the way')
    assert.ok(first.point.y > 0.05, 'and it meets the ray above the floor')
    return first.point
  })
  assert.ok(Math.abs(landed[0]!.distanceTo(landed[1]!) - A.distanceTo(B)) > 0.3)
})

test('two taps on the floor behind the gizmo plane measure the floor', (t) => {
  fakeDocument(t)
  const { camera, scene } = room()
  const tool = new MeasureTool(() => scene, viewport)
  tool.toggle()
  for (const point of [A, B]) {
    const { x, y } = ndcOf(camera, point)
    assert.equal(tool.handleClick(x, y, camera), true)
  }
  const distance = tool.lastDistanceM
  assert.ok(distance !== null)
  assert.ok(Math.abs(distance - A.distanceTo(B)) < 1e-6, `read ${distance}, the floor points are ${A.distanceTo(B)} apart`)
})

test('a hidden scan is passed through as the area tool passes it; a tap with nothing under it adds no point', (t) => {
  fakeDocument(t)
  const { camera, scene, scan, controls } = room()
  controls.detach()
  scan.visible = false
  scene.updateMatrixWorld(true)
  const tool = new MeasureTool(() => scene, viewport)
  tool.toggle()
  const { x, y } = ndcOf(camera, A)
  assert.equal(tool.handleClick(x, y, camera), true, 'the tap is still the tool\'s')
  assert.equal(tool.handleClick(x, y, camera), true)
  assert.equal(tool.lastDistanceM, null)
  assert.equal(scene.getObjectByName('measure-overlay'), undefined, 'and no marker is drawn')
})

/** A box standing over floor point `at`, so the ray to that point crosses it first. */
function boxOver(at: THREE.Vector3): THREE.Mesh {
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), new THREE.MeshBasicMaterial())
  box.position.set(at.x, 0.5, at.z)
  return box
}

/** Taps on A and B measure the floor, whatever stands over them undrawn. */
function measuresTheFloor(tool: MeasureTool, camera: THREE.Camera): void {
  for (const point of [A, B]) {
    const { x, y } = ndcOf(camera, point)
    tool.handleClick(x, y, camera)
  }
  const distance = tool.lastDistanceM
  assert.ok(distance !== null)
  assert.ok(Math.abs(distance - A.distanceTo(B)) < 1e-6, `read ${distance}, the floor points are ${A.distanceTo(B)} apart`)
}

test('it knows whether an end is on a dot: outlines and boxes are measured on their surface', (t) => {
  fakeDocument(t)
  const { camera, scene, scan, controls } = room()
  controls.detach()
  const tool = new MeasureTool(() => scene, viewport, (object) => describeHit(object, () => undefined))
  tool.toggle()
  measuresTheFloor(tool, camera)
  assert.equal(tool.onDots, false)
  tool.clear()
  scan.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([A.clone().setY(0.01)]), new THREE.PointsMaterial()))
  scene.updateMatrixWorld(true)
  const { x, y } = ndcOf(camera, A.clone().setY(0.01))
  tool.handleClick(x, y, camera)
  assert.equal(tool.onDots, true)
})

test('a detail level that is not being drawn is passed through', (t) => {
  fakeDocument(t)
  const { camera, scene, scan, controls } = room()
  controls.detach()
  // A detected object as the editor builds it: three.js draws one level at a time and hides the others on their group,
  // not on their meshes. From this camera the near level is the drawn one.
  const lod = new THREE.LOD()
  lod.addLevel(new THREE.Group(), 0)
  const standIn = new THREE.Group()
  standIn.name = 'medium-chair'
  standIn.add(boxOver(A), boxOver(B))
  lod.addLevel(standIn, 100)
  scan.add(lod)
  scene.updateMatrixWorld(true)
  lod.update(camera)
  assert.equal(standIn.visible, false, 'the test only means something while the stand-in is not drawn')

  const tool = new MeasureTool(() => scene, viewport)
  tool.toggle()
  measuresTheFloor(tool, camera)
})

test('a hidden layer is passed through', (t) => {
  fakeDocument(t)
  const { camera, scene, scan, controls } = room()
  controls.detach()
  const layer = new THREE.Group()
  layer.add(boxOver(A), boxOver(B))
  layer.visible = false
  scan.add(layer)
  scene.updateMatrixWorld(true)

  const tool = new MeasureTool(() => scene, viewport)
  tool.toggle()
  measuresTheFloor(tool, camera)
})

test('a replaced scene drops the points picked in the old one', (t) => {
  fakeDocument(t)
  const before = room()
  let scene = before.scene
  const tool = new MeasureTool(() => scene, viewport)
  tool.toggle()
  const first = ndcOf(before.camera, A)
  tool.handleClick(first.x, first.y, before.camera)

  // A Place switch: viewer.ts builds a new scene. The next tap is point 1 there, not point 2 of a pair across Places.
  const after = room()
  scene = after.scene
  const next = ndcOf(after.camera, B)
  tool.handleClick(next.x, next.y, after.camera)
  assert.equal(tool.lastDistanceM, null)
  assert.ok(after.scene.getObjectByName('measure-overlay'), 'its marker is in the scene on screen')

  // A finished measurement goes on the first frame drawn after the switch.
  const end = ndcOf(after.camera, A)
  tool.handleClick(end.x, end.y, after.camera)
  assert.ok(tool.lastDistanceM !== null)
  scene = room().scene
  tool.updateLabel(after.camera)
  assert.equal(tool.lastDistanceM, null)
  assert.equal(after.scene.getObjectByName('measure-overlay'), undefined)
})

test('the label says metres only as surely as the two scans do', () => {
  const at = (scale: PointScale, scanId: string | null = 'a') => ({ scale, scanId, standIn: false })
  assert.equal(distanceLabel(2.5, [at('metric'), at('metric', 'b')]), '2.50 m')
  assert.equal(distanceLabel(2.5, [at('metric'), at('estimated-metric')]), '≈ 2.50 m')
  for (const unrecorded of [[at('unrecorded'), at('unrecorded')], [at('metric'), at('no-scan', null)], [null, null], []]) {
    assert.equal(distanceLabel(2.5, unrecorded), '≈ 2.50 m · unit not confirmed')
  }
  for (const scale of ['arbitrary', 'reconstruction', 'resized', 'edited'] as const) {
    assert.equal(distanceLabel(2.5, [at('unrecorded'), at(scale)]), '2.50 units', scale)
  }
})
