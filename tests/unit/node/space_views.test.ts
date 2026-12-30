import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { checkPublicGlb, explorePath, roomMedia } from '../../../src/viewer/space-media.ts'
import { isolateLayer, pointCutaway } from '../../../src/viewer/space-focus.ts'
import { scanGeometryBounds } from '../../../src/viewer/scan-geometry-bounds.ts'
import { mountSpaceViews, type SpaceSelection } from '../../../src/viewer/space-views.ts'
import { buildGlb } from '../server/khr_glb_fixture.ts'

test('optional imagery needs an explicit local page, private editor and unique room and scan match', () => {
  const origin = 'https://local.test'
  for (const path of [undefined, '', 'https://other.test/', '//other.test', '//local.test//other.test', '/explore.html?token=x', 'javascript:void(0)']) {
    assert.equal(explorePath(path, origin, true), null)
  }
  assert.equal(explorePath('/explore.html', origin, false), null)
  assert.equal(explorePath('/explore.html', origin, true), '/explore.html')
  const row = { key: 'A-b', slug: 'a', scanId: '1', hasVideo: true }
  for (const rooms of [[row, row], [{ ...row, key: '..' }], [{ ...row, key: 'a%2fb' }], [{ ...row, slug: 'b' }], [{ ...row, scanId: '2' }]]) {
    assert.equal(roomMedia({ rooms }, 'a', '1'), null)
  }
  assert.deepEqual(roomMedia({ rooms: [row] }, 'a', '1'), { key: 'A-b', base: '/atlas/rooms/A-b/', points: false, video: true })
})

test('the rendering loader rejects a mesh for a cloud and rejects external data', () => {
  const glb = buildGlb([{ name: 'a', attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 1, 0] }] }])
  checkPublicGlb(glb, 'points')
  assert.throws(() => checkPublicGlb(glb, 'surface'))
  const text = new TextDecoder().decode(glb.slice(20))
  const offset = text.indexOf('"buffers":[{"byteLength"')
  assert.ok(offset > 0)
  new Uint8Array(glb).set(new TextEncoder().encode('"buffers":[{"uri"       '), offset + 20)
  assert.throws(() => checkPublicGlb(glb, 'points'), /Unsupported/)
})

test('a solo point cloud restores meshes, hidden edits, original dot size and distance attenuation', () => {
  const root = new THREE.Group()
  const model = new THREE.Mesh(new THREE.BoxGeometry(3, 2, 4))
  const material = new THREE.PointsMaterial({size: 0.01, sizeAttenuation: true})
  const points = new THREE.Points(new THREE.BoxGeometry(4, 3, 6), material)
  points.visible = false
  points.userData.visualPreview = true
  root.add(points, model)
  const hidden = model.clone()
  hidden.userData.hidden = true
  hidden.visible = false
  root.add(hidden)
  const focus = isolateLayer(root, [points], 3)
  assert.equal(focus.count, 24)
  assert.equal(points.visible, true)
  assert.equal(model.visible, false)
  assert.equal(material.sizeAttenuation, false)
  focus.resize(5)
  assert.equal(material.size, 5)
  assert.deepEqual(scanGeometryBounds(root).getSize(new THREE.Vector3()).toArray(), [3, 2, 4])
  focus.cutaway(new THREE.Vector3(4, 5, 6))
  assert.equal(material.clippingPlanes?.length, 3)
  focus.restore()
  assert.equal(model.visible, true)
  assert.equal(points.visible, false)
  assert.equal(hidden.visible, false)
  assert.equal(material.size, 0.01)
  assert.equal(material.sizeAttenuation, true)
  assert.equal(material.clippingPlanes, null)
})

test('cutaway follows the eye on a translated rotated room, leaving the interior and far wall', () => {
  const root = new THREE.Group()
  root.position.set(10, 2, -5)
  root.rotation.y = Math.PI / 2
  root.add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 6)))
  const world = (x: number) => root.localToWorld(new THREE.Vector3(x, 0, 0))
  const clip = pointCutaway(root)
  const near = clip(world(6))
  assert.ok(near.some(p => p.distanceToPoint(world(2)) < 0))
  assert.ok(near.every(p => p.distanceToPoint(world(-2)) > 0))
  assert.ok(clip(world(-6)).every(p => p.distanceToPoint(world(2)) > 0))
  assert.ok(clip(world(0)).every(p => p.distanceToPoint(world(2)) > 0))
})

/** Show's Space views on a page of stand-in elements, one per id, with the scan the host says is selected. */
function spaceViewsOn(selected: () => SpaceSelection | null) {
  type Stand = Record<string, unknown> & { hidden: boolean, children: Array<{ value: string }> }
  const stand = (): Stand => {
    const element: Stand = {
      hidden: false, textContent: '', value: '', checked: false, dataset: {}, children: [],
      parentElement: { hidden: false }, contains: () => false,
      addEventListener() {}, removeAttribute() {}, setAttribute() {}, pause() {}, load() {}, close() {},
      querySelector: () => stand(),
      replaceChildren(...children: Array<{ value: string }>) { element.children = children },
    }
    return element
  }
  const elements = new Map<string, Stand>()
  const byId = (id: string) => elements.get(id) ?? elements.set(id, stand()).get(id)!
  const globals = globalThis as unknown as Record<string, unknown>
  const before = { document: globals.document, location: globals.location, Option: globals.Option }
  globals.document = { getElementById: byId, querySelector: () => null }
  globals.location = { origin: 'https://local.test' }
  globals.Option = function Option(text: string, value: string) { return { text, value } }
  const views = mountSpaceViews({
    slug: () => undefined, privateView: () => false, selected, parse: async () => new THREE.Group(),
    dispose() {}, changed() {}, motion() {},
  })
  return {
    sync() {
      views.sync()
      const visual = byId('space-visual')
      const shown = !byId('space-views').hidden && !(visual.parentElement as Stand).hidden
      return { shown, offers: visual.children.map((option) => option.value) }
    },
    restore: () => Object.assign(globals, before),
  }
}

test('One layer alone offers nothing for the scan the place opened on until someone picks it', (t) => {
  const root = new THREE.Group()
  let opening = true
  const cloud = { label: 'Point cloud', points: true, read: () => [] }
  const show = spaceViewsOn(() => ({ id: 'kitchen-1140', root, opening, choices: { cloud } }))
  t.after(show.restore)
  assert.deepEqual(show.sync(), { shown: false, offers: [''] })
  opening = false
  assert.deepEqual(show.sync(), { shown: true, offers: ['', 'cloud'] })
})
