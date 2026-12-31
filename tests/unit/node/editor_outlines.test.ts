/**
 * The editor's outlines (SceneEditor's wireframe mode) and the colour of each kind of thing (src/viewer/kind-colours.ts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { kindColour, kindCss, STRUCTURE_COLOUR } from '../../../src/viewer/kind-colours.ts'
import { CV_PALETTE, labelDisplayHex } from '../../../src/shared/cv-palette.ts'

const hsl = (hex: number): { h: number, s: number, l: number } => new THREE.Color(hex).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace)

test('a kind keeps the hue the detections give it, light enough for the dark view', () => {
  for (const { label } of CV_PALETTE) {
    const [own, drawn] = [hsl(labelDisplayHex(label)), hsl(kindColour(label))]
    if (own.s > 0.1) assert.ok(Math.abs(own.h - drawn.h) < 0.03, `${label} keeps its hue`)
    assert.ok(drawn.l >= 0.6, `${label} is light enough: ${drawn.l}`)
  }
})

test('only a plant is green, and a kind nothing knows has one colour of its own', () => {
  const green = (kind: string): boolean => { const { h, s } = hsl(kindColour(kind)); return s > 0.15 && h > 0.22 && h < 0.45 }
  assert.equal(green('plant'), true)
  for (const kind of ['desk', 'chair', 'sofa', 'fridge', 'toy', 'coat rack', 'painting', 'washing machine', 'rug', 'bicycle', 'guitar']) assert.equal(green(kind), false, kind)
  assert.equal(kindColour('Coat rack'), kindColour('coat_rack'))
  assert.notEqual(kindColour('guitar'), STRUCTURE_COLOUR)
  assert.match(kindCss('plant'), /^#[0-9a-f]{6}$/)
})

test('the room itself is slate, and a floor lamp is a lamp', () => {
  for (const kind of ['wall', 'Floor', 'ceiling', 'structural', 'unknown', '', null, undefined]) assert.equal(kindColour(kind), STRUCTURE_COLOUR, String(kind))
  assert.equal(kindColour('floor lamp'), kindColour('lamp'))
})

/** A thing as the GLB has it: a solid box with the exporter's own wires and sample points under it. */
function scene() {
  const root = new THREE.Scene()
  const solid = new THREE.MeshStandardMaterial({ color: 0x123456 })
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), solid)
  box.userData = { label: 'sofa' }
  const wires = new THREE.Mesh(box.geometry, new THREE.MeshBasicMaterial({ wireframe: true }))
  const samples = new THREE.Points(box.geometry, new THREE.PointsMaterial())
  box.add(wires, samples)
  const path = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff0000 }))
  path.userData = { layerType: 'cameraPath' }
  const map = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial())
  map.userData = { overView: true }
  const cloud = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial())
  root.add(box, path, map, cloud)
  const editor = new SceneEditor()
  editor.setScene(root)
  const outlines = (): THREE.LineSegments[] => box.children.filter((child): child is THREE.LineSegments => child.userData['editorOutline'] === true)
  return { root, box, solid, wires, samples, path, map, cloud, editor, outlines }
}

test('outlines draw a thing\'s twelve edges in its colour over a see-through box, and no diagonals', () => {
  const s = scene()
  const own = [s.wires.material, s.samples.material, s.path.material, s.map.material, s.cloud.material]
  s.editor.setMode('wireframe')
  const fill = s.box.material as unknown as THREE.MeshBasicMaterial
  assert.deepEqual([fill.color.getHex(), fill.wireframe, fill.transparent, fill.depthWrite], [kindColour('sofa'), false, true, false])
  assert.equal(s.outlines().length, 1)
  const [line] = s.outlines()
  assert.equal(line!.geometry.getAttribute('position').count, 24, 'twelve edges')
  assert.equal((line!.material as THREE.LineBasicMaterial).color.getHex(), kindColour('sofa'))
  assert.deepEqual([s.wires, s.samples].map((node) => (node.material as THREE.Material).visible), [false, false], 'the exporter\'s wires and samples')
  assert.deepEqual([s.path.material, s.map.material, s.cloud.material], own.slice(2), 'the path, the map and the dots keep their look')

  s.editor.setMode('wireframe')
  assert.equal(s.outlines().length, 1, 'asked twice, drawn once')
  s.editor.setMode('solid')
  assert.equal(s.box.material, s.solid)
  assert.equal(s.outlines()[0]!.visible, false)
  assert.deepEqual([s.wires.material, s.samples.material], own.slice(0, 2))
})

test('an outline is no surface: a ray finds the thing, not its drawn edge', () => {
  const s = scene()
  s.root.remove(s.map)
  s.editor.setMode('wireframe')
  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.5, 5), new THREE.Vector3(0, 0, -1))
  assert.equal(ray.intersectObjects(s.root.children, true).some(({ object }) => object.userData['editorOutline']), false)
})

test('a stand-in that loads late is outlined too, and a root let go has its own materials to free', () => {
  const s = scene()
  s.editor.setMode('wireframe')
  const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const own = late.material
  late.userData = { label: 'lamp' }
  s.box.add(late)
  s.editor.drawLate(late)
  assert.equal((late.material as unknown as THREE.MeshBasicMaterial).color.getHex(), kindColour('lamp'))
  s.editor.release(s.box)
  assert.equal(late.material, own)
  assert.equal(s.box.material, s.solid)
})

test('a scan\'s own dense mesh is drawn as wires: its edges would take too long to find', () => {
  const s = scene()
  const dense = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 120, 120), new THREE.MeshStandardMaterial())
  s.root.add(dense)
  s.editor.setMode('wireframe')
  assert.equal((dense.material as unknown as THREE.MeshBasicMaterial).wireframe, true)
  assert.equal(dense.children.length, 0)
})
