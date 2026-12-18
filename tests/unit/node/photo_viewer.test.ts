/**
 * The editor's photo over the view (src/viewer/photo-inventory.ts, wave 30 ticket 0005): the names of the things in it,
 * the picked one bright and the rest stepped back, drawn over a stand-in DOM. The picked thing's page is the right
 * panel's (picked_panel.test.ts).
 *
 * Run: node --no-warnings --test tests/unit/node/photo_viewer.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { createPhotoInventory, type PhotoInventoryHost, type PhotoObject } from '../../../src/viewer/photo-inventory.ts'
import type { FrameObservation } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'

/** Replaces one global for the duration of a test. */
function stubGlobal(t: TestContext, name: string, value: unknown): void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  })
}

/** A photo taken from the walk's start looking ahead, with a sofa and a lamp two metres in front of it. */
function photo(t: TestContext) {
  const doc = new FakeDocument()
  stubGlobal(t, 'document', asDocument(doc))
  stubGlobal(t, 'CSS', { escape: (text: string) => text })
  stubGlobal(t, 'ResizeObserver', class { observe(): void {} disconnect(): void {} })
  const root = new THREE.Group()
  const thing = (id: string, label: string, x: number): PhotoObject => {
    const node = new THREE.Object3D()
    node.position.set(x, 0, -2)
    root.add(node)
    return { node, id, label, category: null, categorySource: null, unsure: false }
  }
  const things = [thing('sofa-1', 'sofa', -0.4), thing('lamp-1', 'lamp', 0.4)]
  const frame: FrameObservation = {
    frameId: 'kf-00001', scanId: 'scan-a', rgbUrl: '/sessions/s/kf-00001.jpg', timestamp: 0,
    pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { width: 640, height: 480 }, frustum: { nearM: 0.05, farM: 6, fovYDeg: 60, aspect: 4 / 3 },
  }
  let picked: string | null = null
  const host = {
    scans: () => [{ scanId: 'scan-a', name: 'Today at 9:05', room: 'Living room', root, frames: [frame] }],
    listedScans: () => null,
    listShown: () => false,
    objects: () => things,
    photoUrl: async () => 'blob:photo',
    canEdit: () => true,
    pickedId: () => picked,
    // What the editor does with a name pressed on the photo: the thing is picked and its page opens beside the photo.
    openThing: (node) => { picked = things.find((one) => one.node === node)!.id },
    viewFrom: () => {},
    compare: () => {},
    chosen: () => {},
    frameShown: () => {},
    pointAt: () => ({ problem: 'none' }),
    addTag: async () => null,
  } satisfies PhotoInventoryHost
  const add = (tag: string): FakeElement => {
    const element = doc.createElement(tag)
    doc.body.append(element)
    return element
  }
  const viewer = add('div')
  const photos = createPhotoInventory(host, { list: add('div'), summary: add('p'), filter: add('input'), viewer } as never)
  photos.show('scan-a', 'kf-00001')
  const name = (id: string): FakeElement => viewer.querySelector(`[data-thing="${id}"]`)!
  return { doc, photos, name }
}

test('a name pressed on the photo lights up there and the other steps back', (t) => {
  const { name } = photo(t)
  assert.deepEqual([name('sofa-1').className, name('lamp-1').className].map((words) => words.includes('is-picked')), [false, false])
  name('sofa-1').click()
  assert.ok(name('sofa-1').classList.contains('is-picked'))
  assert.ok(name('lamp-1').classList.contains('is-back'))
})

test('the keyboard stays on the name it was on when the photo is drawn again', (t) => {
  const { doc, photos, name } = photo(t)
  name('lamp-1').focus()
  name('lamp-1').click()
  assert.equal(doc.activeElement, name('lamp-1'), 'on the name pressed')
  // An edit anywhere draws the photo again.
  photos.refresh()
  assert.equal(doc.activeElement, name('lamp-1'))
})
