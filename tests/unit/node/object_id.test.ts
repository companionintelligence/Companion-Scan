/**
 * The stable id of a tag (TAM-4, src/shared/object-id.ts): what it may hold, how a fresh one is made on a webview with
 * and without randomUUID, the name an older scan's node has instead, and how the editor's target id is made from it and
 * read back.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/object_id.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isObjectId,
  isStableObjectId,
  legacyObjectName,
  newObjectId,
  objectIdOfTarget,
  objectTargetId,
} from '../../../src/shared/object-id.ts'

test('an objectId is 1 to 128 letters, digits, _ . : or -: what the editor target ids and the sidecar reader accept', () => {
  assert.equal(isObjectId('Sofa_003'), true)
  assert.equal(isObjectId('8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'), true)
  assert.equal(isObjectId('a'.repeat(128)), true)
  assert.equal(isObjectId('a'.repeat(129)), false)
  assert.equal(isObjectId(''), false)
  assert.equal(isObjectId('sofa 3'), false)
  assert.equal(isObjectId('../scan'), false)
  assert.equal(isObjectId(42), false)
  assert.equal(isObjectId(undefined), false)
})

test('a fresh objectId is the webview\'s UUID when it has randomUUID', () => {
  const id = newObjectId({ randomUUID: () => '11111111-2222-4333-8444-555555555555' })
  assert.equal(id, '11111111-2222-4333-8444-555555555555')
})

test('without randomUUID a fresh objectId is the time and random bytes, still a valid id, and two are not the same', () => {
  let fill = 0
  const source = {
    getRandomValues: <T extends ArrayBufferView | null>(array: T): T => {
      const bytes = array as unknown as Uint8Array
      for (let i = 0; i < bytes.length; i++) bytes[i] = (fill + i) % 256
      fill += 1
      return array
    },
  }
  const first = newObjectId(source)
  const second = newObjectId(source)
  assert.match(first, /^obj-[0-9a-z]+-[0-9a-f]{24}$/)
  assert.equal(isObjectId(first), true)
  assert.notEqual(first, second)
  // No crypto at all (an old webview over plain HTTP): Math.random still makes one.
  assert.equal(isObjectId(newObjectId({})), true)
})

test('an older scan\'s key is the node name the exporters give: the label made safe and a three-digit place', () => {
  assert.equal(legacyObjectName('Sofa', 3), 'Sofa_003')
  assert.equal(legacyObjectName('coffee table', 12), 'coffee_table_012')
  assert.equal(legacyObjectName('  ', 1), 'Object_001')
  assert.equal(legacyObjectName('_lamp', 7), 'lamp_007')
})

test('a minted objectId is stable, a label and a place among the boxes is not (what a resave stored over a scan needs)', () => {
  assert.equal(isStableObjectId(newObjectId()), true, 'the webview\'s UUID')
  assert.equal(isStableObjectId(newObjectId({ getRandomValues: (bytes) => bytes })), true, 'the fallback without randomUUID')
  assert.equal(isStableObjectId(newObjectId({})), true, 'the fallback without crypto')
  assert.equal(isStableObjectId('8F14E45F-CEEA-467F-A0E6-8F1F2B3C4D5E'), true, 'a Guid in either case')
  assert.equal(isStableObjectId(legacyObjectName('Sofa', 3)), false)
  assert.equal(isStableObjectId('Sofa_003_2'), false, 'the Quest\'s second box of a number')
  assert.equal(isStableObjectId('8f14e45fceea467fa0e68f1f2b3c4d5e'), false, 'a Guid without its hyphens is not how either side writes one')
  assert.equal(isStableObjectId('obj-abc-0123'), false)
  assert.equal(isStableObjectId(undefined), false)
})

test('the editor\'s target id names a scan and an object, and reads back to the object only for that scan', () => {
  const targetId = objectTargetId('scan-a', '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e')
  assert.equal(targetId, 'scan-a:8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e:lod')
  assert.equal(objectIdOfTarget('scan-a', targetId), '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e')
  assert.equal(objectIdOfTarget('scan-b', targetId), null)
  // An id with colons in it (a Quest anchor id) reads back whole.
  assert.equal(objectIdOfTarget('scan-a', objectTargetId('scan-a', 'anchor:12:3')), 'anchor:12:3')
  // An object added by hand and a scan root are not tags of the scan's own.
  assert.equal(objectIdOfTarget('scan-a', 'scan-a:user-1234'), null)
  assert.equal(objectIdOfTarget('scan-a', 'scan-a.glb'), null)
  assert.equal(objectIdOfTarget('scan-a', 'scan-a::lod'), null)
})
