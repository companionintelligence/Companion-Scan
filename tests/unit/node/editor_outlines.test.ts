/**
 * The editor's outlines (SceneEditor's wireframe mode) and the colour of each kind of thing (src/viewer/kind-colours.ts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { applyCompareStyle } from '../../../src/viewer/compare-style.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { kindColour, kindCss, STRUCTURE_COLOUR } from '../../../src/viewer/kind-colours.ts'
import { buildDetectBoxes } from '../../../src/viewer/splat-detect-layer.ts'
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

const fillOf = (mesh: THREE.Mesh): number => (mesh.material as THREE.Material).opacity

test('a whole scan picked keeps its light fills, and a thing picked in it stands out', () => {
  const s = scene()
  const room = new THREE.Group()
  room.userData = { scope: 'scan-root' }
  s.root.add(room)
  room.add(s.box)
  s.editor.setMode('wireframe')
  const light = fillOf(s.box)
  s.editor.selectObject(room)
  assert.equal(fillOf(s.box), light, 'as the other rooms are drawn')
  s.editor.selectObject(s.box)
  assert.ok(fillOf(s.box) > light)
  s.editor.clearSelection()
  assert.equal(fillOf(s.box), light)
})

test('the picked thing stays highlighted through a rename, a late stand-in and a switch of look', () => {
  const s = scene()
  s.editor.setMode('wireframe')
  const light = fillOf(s.box)
  s.editor.selectObject(s.box)
  const picked = fillOf(s.box)
  assert.ok(picked > light)

  s.box.userData['label'] = 'bed'
  s.editor.syncFromUserData(s.box)
  assert.equal(fillOf(s.box), picked, 'renamed')
  const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  s.box.add(late)
  s.editor.drawLate(late)
  assert.equal(fillOf(late), picked, 'its stand-in came in late')
  s.editor.setMode('wireframe')
  assert.equal(fillOf(s.box), picked, 'drawn again')

  const tint = (): number => (s.box.material as THREE.MeshStandardMaterial).emissive.getHex()
  s.editor.setMode('solid')
  assert.notEqual(tint(), 0, 'the tint of the other looks')
  s.editor.setMode('wireframe')
  s.editor.clearSelection()
  s.editor.setMode('solid')
  assert.equal(tint(), 0, 'let go of in another look, it keeps no tint')
})

/**
 * A chair as the editor holds it once loaded: `optimized` has its box in an LOD beside the exporter's wires, under the
 * labelled node, where the box edges hang on those wires. Otherwise the labelled box is itself in the LOD, with its edges.
 */
function chair(optimized: boolean) {
  const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const lod = new THREE.LOD()
  lod.addLevel(box, 8)
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial())
  edges.userData = { kindOutline: true, layerType: 'detections' }
  let top: THREE.Object3D = lod
  if (optimized) {
    top = new THREE.Group()
    top.userData = { label: 'chair' }
    const wires = new THREE.Mesh(box.geometry, new THREE.MeshBasicMaterial({ wireframe: true }))
    wires.add(edges)
    top.add(wires, lod)
  } else {
    box.userData = { label: 'chair' }
    box.add(edges)
  }
  // The object's own fields, which its edits are written to. What it was made from keeps the scan's.
  lod.userData = { label: 'chair' }
  const root = new THREE.Scene()
  root.add(top)
  const editor = new SceneEditor()
  editor.setScene(root)
  const colours = (): number[] => [box, edges].map((node) => (node.material as THREE.MeshBasicMaterial).color.getHex())
  return { root, lod, edges, editor, colours }
}

test('a renamed thing\'s box edges take its new colour with its fill, at once and when the scan is loaded again', () => {
  for (const optimized of [true, false]) {
    const { lod, editor, colours } = chair(optimized)
    editor.setMode('wireframe')
    assert.deepEqual(colours(), [kindColour('chair'), kindColour('chair')])
    lod.userData['label'] = 'plant'
    editor.syncFromUserData(lod)
    assert.deepEqual(colours(), [kindColour('plant'), kindColour('plant')], `renamed, ${optimized ? 'optimized' : 'as uploaded'}`)

    // A reload lays the saved name on the object before anything is drawn.
    const again = chair(optimized)
    again.lod.userData['label'] = 'plant'
    again.editor.setMode('wireframe')
    assert.deepEqual(again.colours(), [kindColour('plant'), kindColour('plant')], `loaded again, ${optimized ? 'optimized' : 'as uploaded'}`)
  }
})

test('an unlabelled wall beside a thing in an LOD is no such thing', () => {
  const { root, editor } = chair(false)
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial())
  root.add(wall)
  editor.setMode('wireframe')
  assert.equal((wall.material as unknown as THREE.MeshBasicMaterial).color.getHex(), STRUCTURE_COLOUR)
})

test('the compare tools\' tint goes over the box edges again after they are coloured', () => {
  const { root, edges, editor } = chair(true)
  editor.setMode('wireframe')
  applyCompareStyle(root, { tint: 0xf06292, ghost: false })
  const tinted = edges.material.color.getHex()
  assert.notEqual(tinted, kindColour('chair'))
  editor.setMode('wireframe')
  applyCompareStyle(root, { tint: 0xf06292, ghost: false })
  assert.equal(edges.material.color.getHex(), tinted)
})

test('the boxes of Detect objects keep their look: their own switch hides them', () => {
  const { group, labels } = buildDetectBoxes([{ label: 'stool', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }])
  const box = labels[0]!.object as THREE.LineSegments
  const own = box.material
  const root = new THREE.Scene()
  root.add(group)
  const editor = new SceneEditor()
  editor.setScene(root)
  for (const mode of ['wireframe', 'semantic'] as const) {
    editor.setMode(mode)
    assert.equal(box.material, own, mode)
  }
})
