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
import { createPhotoInventory, playGap, recordedPhoto, type PhotoInventoryHost, type PhotoObject } from '../../../src/viewer/photo-inventory.ts'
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
  const frames = [frame]
  const host = {
    scans: () => [{ scanId: 'scan-a', name: 'Today at 9:05', room: 'Living room', root, frames }],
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
  const list = add('div'), summary = add('p')
  const photos = createPhotoInventory(host, { list, summary, filter: add('input'), viewer } as never)
  photos.show('scan-a', 'kf-00001')
  const name = (id: string): FakeElement => viewer.querySelector(`[data-thing="${id}"]`)!
  return { doc, photos, name, frames, things, list, summary }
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

test('only an explicit reference to one retained frame of this scan identifies a recorded photo', t => {
  const { frames } = photo(t)
  const scan = { scanId: 'scan-a', sessionId: 'kf', frames }
  for (const data of [{ frameId:'kf-00001' }, { frameIndex:1 }, { keyframeIndex:1 }]) {
    assert.equal(recordedPhoto(scan, data), frames[0])
  }
  for (const data of [
    { captureIndex:1, captureObservations:[{captureIndex:1}] }, { frameIndex:0 }, { keyframeIndex:-1 },
    { frameIndex:1, keyframeIndex:2 }, { frameId:'old-00001', frameIndex:1 },
  ]) assert.equal(recordedPhoto(scan, data), undefined)
  assert.equal(recordedPhoto({ ...scan, scanId:'different' }, { frameId:'kf-00001' }), undefined)
  assert.equal(recordedPhoto({ ...scan, sessionId:'other' }, { frameIndex:1 }), undefined)
  frames.push({ ...frames[0]! })
  assert.equal(recordedPhoto(scan, { frameId:'kf-00001' }), undefined)
})

test('evidence stays on the recorded frame after a move and marks projected alternatives explicitly', t => {
  const { photos, frames, things, list, summary } = photo(t)
  const sofa = things[0]!
  const source = frames[0]!
  frames.push({ ...source, frameId:'kf-00002', pose: { ...source.pose, position:{ x:10,y:0,z:0 } } })
  sofa.node.position.x = 10
  sofa.node.userData['frameId'] = source.frameId
  photos.focusObject('scan-a', sofa, 'evidence')
  assert.match(summary.textContent, /Recorded photo for sofa/)
  assert.equal(list.querySelector('.photo-card')!.dataset['frameId'], 'kf-00001')
  delete sofa.node.userData['frameId']
  photos.render()
  assert.match(summary.textContent, /Possible views of sofa · Projected/)
  assert.equal(list.querySelector('.photo-card')!.dataset['frameId'], 'kf-00002')
})

test('a played walk goes four times as fast as it was walked, never too fast to see nor too slow to seem stopped', () => {
  assert.equal(playGap(2000), 500)
  assert.equal(playGap(100), 250)
  assert.equal(playGap(60_000), 700)
  for (const odd of [-5, Number.NaN, Infinity]) assert.equal(playGap(odd), 250)
})
