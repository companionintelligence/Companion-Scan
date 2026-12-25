/**
 * A thing's page takes what its scan's checks found on it (objectDoubts), the same findings the scan page counts as
 * "things to check", so a thing opened from that pill says what to check.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const guessed = { code: 'object-position-guessed', severity: 'warning', evidence: {}, suggestion: 'Its place was guessed. Move it to where it stands, or scan that spot again.' }
const unlinked = { code: 'object-not-linked', severity: 'info', evidence: {}, suggestion: 'It is not linked across scans yet. Run Understand to link it.' }

const thingDoubts = new Function('guessed', 'unlinked', `
  const items = [{ id: 'sofa', scanId: 'kitchen', source: 'detection' }, { id: 'lamp', scanId: 'kitchen', source: 'detection' }]
  const inventoryItems = (scanId) => items.filter((item) => item.scanId === scanId)
  const itemTargetId = (item) => item.id
  const stableObjectId = (node) => node.id
  // The checks file a Thing seen in the hall and the kitchen under the kitchen.
  const filed = [{ key: 'kitchen:sofa', scanId: 'kitchen' }, { key: 'kitchen:lamp', scanId: 'kitchen' }, { key: 'kitchen:thing-tv', scanId: 'kitchen' }]
  const found = { 'kitchen:sofa': [guessed, unlinked], 'kitchen:lamp': [], 'kitchen:thing-tv': [guessed] }
  const healthObjects = () => ({ objects: filed })
  const objectDoubts = (scanId) => filed.filter((one) => one.scanId === scanId).map((one) => ({ key: one.key, findings: found[one.key] }))
  ${viewerFunction('thingDoubts')}
  return thingDoubts`)(guessed, unlinked) as (scan: unknown, node: unknown, row: unknown) => typeof guessed[]

test('a thing picked in 3D or from the list gets its own warnings but not the ones only for information', () => {
  const scan = { scanId: 'kitchen' }
  assert.deepEqual(thingDoubts(scan, { id: 'sofa' }, null), [guessed])
  assert.deepEqual(thingDoubts(scan, null, { item: { id: 'sofa', scanId: 'kitchen' } }), [guessed])
  assert.deepEqual(thingDoubts(scan, { id: 'lamp' }, null), [])
  assert.deepEqual(thingDoubts(null, { id: 'sofa' }, null), [])
  assert.deepEqual(thingDoubts(scan, { id: 'chair' }, null), [], 'one not in the list has none')
})

test('a Thing whose row or node is in another of its scans gets what the checks found under the scan they file it in', () => {
  assert.deepEqual(thingDoubts({ scanId: 'hall' }, { id: 'hall-tv' }, { item: { id: 'thing-tv', scanId: 'hall' } }), [guessed])
})

test('the thing page passes them on', () => {
  assert.match(viewerFunction('thingPage'), /doubts: thingDoubts\(scan, node, row\)/)
})
