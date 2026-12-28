// The viewer installs DOM handlers at import time. Exercise the actual host callbacks with real Three matrices.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as THREE from 'three'
import { UnsavedTracker } from '../../../src/viewer/stitch-session.ts'

const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function context() {
  const root = new THREE.Group()
  const tracker = new UnsavedTracker()
  tracker.track(root)
  return {
    root, tracker,
    stitch: {
      isUnsaved: (node: THREE.Object3D) => tracker.isDirty(node),
      markSaved: (node: THREE.Object3D, matrix?: number[]) => matrix ? tracker.markSavedAs(node, matrix) : tracker.markSaved(node),
    },
  }
}

test('an applied registration becomes the saved position, preserving a later local drag', async () => {
  const { root, tracker, stitch } = context()
  const hostCode = viewer.slice(viewer.indexOf('const registerProposalHost ='), viewer.indexOf('function renderPlacesPanel'))
  const calls: unknown[][] = []
  const host = new Function('loadedScans', 'stitch', 'postEditPatch', 'applyMatrix', 'updateTransformReadout',
    stripTypeScriptTypes('let worldGen = 10, selectedTransformTarget = null\n' + hostCode) + '\nreturn registerProposalHost')(
    new Map([['a', { root }]]), stitch, async (...args: unknown[]) => { calls.push(args) },
    (node: THREE.Object3D, matrix: number[]) => node.position.setFromMatrixPosition(new THREE.Matrix4().fromArray(matrix)),
    () => {},
  )
  const proposed = new THREE.Matrix4().makeTranslation(2, 0, 0).toArray()
  const body = { scanId: 'a' }
  await host.postPatch(body)
  host.moveScan('a', proposed)
  assert.equal(root.position.x, 2)
  assert.equal(tracker.isDirty(root), false)
  assert.deepEqual(calls, [[body, undefined, true]])
  await host.postPatch(body)
  root.position.x = 4
  host.moveScan('a', new THREE.Matrix4().makeTranslation(3, 0, 0).toArray())
  assert.equal(tracker.baselineOf(root)?.[12], 3)
  assert.equal(root.position.x, 4)
  assert.equal(tracker.isDirty(root), true)
  await assert.rejects(host.postPatch(body), /save or discard/i)
  assert.equal(calls.length, 2)
})

test('a linked visit follows a saved Thing after undo without creating a second pending move', () => {
  const { root, tracker, stitch } = context()
  const node = new THREE.Group()
  root.add(node)
  tracker.track(node)
  const from = viewer.indexOf('function standMovedThings(')
  const body = viewer.slice(from, viewer.indexOf('\n}\n', from) + 3)
  const stand = new Function('stitch', 'objectNodesOf', 'standAt', stripTypeScriptTypes(`
    const objectKey = () => 'a', stableObjectId = () => 'a', movedTo = () => null, anchorOf = () => null
    const noteSavedPlaces = () => {}, stoodFrom = new WeakMap()
    ${body}
  `) + '\nreturn standMovedThings')(stitch, () => [node],
    (target: THREE.Object3D, _: unknown, x: number) => { target.position.x = x })
  const follow = (position: number) => stand(root, {}, { objects: new Map([['a', { thingId: 'desk', position }]]) }, 'desk')
  for (const x of [2, 1, 3]) {
    follow(x)
    assert.equal(node.position.x, x)
    assert.equal(tracker.isDirty(node), false)
  }
  node.rotation.y = 0.6
  follow(4)
  assert.equal(tracker.isDirty(node), true)
  assert.equal(node.position.x, 3)
})
