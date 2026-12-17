/**
 * The client side of the Scan contract as the steel thread checks its requests: the fixtures' own examples fit their own
 * fields (scripts/lib/steel-thread/contract.ts, the rules of tests/unit/server/scan_contract.test.ts), and a request that
 * breaks a rule is refused with the field named. No network, no clock.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/steel_thread_contract.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contractProblems, type Fields, type Json, shapeProblems, valueProblems, valuesAt } from '../../../scripts/lib/steel-thread/contract.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FIXTURES = join(ROOT, 'tests', 'fixtures', 'scan-contract')

interface Call {
  request?: { body: string; fields?: Fields; example?: Json; parts?: Record<string, unknown> }
  reply: { status: number[]; fields?: Fields; example?: Json; values?: Record<string, Json[]> }
}

const read = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))

const keyframeMeta = read('keyframe-meta.json') as unknown as { fields: Fields; values: Record<string, Json[]>; example: Json }
const sidecar = read('scan-sidecar.json') as unknown as { fields: Fields; values: Record<string, Json[]>; example: Json }
const finalize = read('session-finalize.json') as unknown as Call
const sessionRead = read('session-read.json') as unknown as Call
const scanUpload = read('scan-upload.json') as unknown as Call
const keyframeUpload = read('keyframe-upload.json') as unknown as Call

test('the examples in the contract fit the fields the contract lists for them', () => {
  assert.deepEqual(contractProblems(keyframeMeta.example, keyframeMeta.fields, true, keyframeMeta.values), [])
  assert.deepEqual(contractProblems(sidecar.example, sidecar.fields, true, sidecar.values), [])
  assert.deepEqual(contractProblems(finalize.request!.example, finalize.request!.fields!, true), [])
  assert.deepEqual(contractProblems(finalize.reply.example, finalize.reply.fields!, false), [])
  assert.deepEqual(contractProblems(sessionRead.reply.example, sessionRead.reply.fields!, false), [])
  assert.deepEqual(contractProblems(scanUpload.reply.example, scanUpload.reply.fields!, false), [])
  assert.deepEqual(contractProblems(keyframeUpload.reply.example, keyframeUpload.reply.fields!, false), [])
})

test('a request field the contract does not list is refused when the request is closed, and a reply may carry more', () => {
  const fields: Fields = { index: 'integer' }
  assert.deepEqual(shapeProblems({ index: 1, extra: true }, fields, true), ['extra is not in the contract'])
  assert.deepEqual(shapeProblems({ index: 1, extra: true }, fields, false), [])
})

test('a required field that is missing, or of the wrong type, is named', () => {
  const fields: Fields = { index: 'integer', name: 'string', depth: 'string?' }
  assert.deepEqual(shapeProblems({ name: 'x' }, fields, true), ['index is missing'])
  assert.deepEqual(shapeProblems({ index: 1.5, name: 'x' }, fields, true), ['index is number, and the contract says integer'])
  assert.deepEqual(shapeProblems({ index: 1, name: 'x', depth: null }, fields, true), ['depth is null, and the contract says string'])
})

test('a nested object is checked field by field, and an element of a list is checked against its own fields', () => {
  const fields: Fields = { pose: 'object', 'pose.x': 'number', 'list': 'array', 'list[]': 'object', 'list[].id': 'string' }
  assert.deepEqual(shapeProblems({ pose: { x: 1 }, list: [{ id: 'a' }] }, fields, true), [])
  assert.deepEqual(shapeProblems({ pose: { x: 'one' }, list: [{ id: 2 }] }, fields, true), [
    'pose.x is string, and the contract says number',
    'list[].id is integer, and the contract says string',
  ])
})

test('a value the contract lists is refused when it is not one of them', () => {
  const values = { 'intrinsics.source': ['runtime', 'synthetic'] }
  assert.deepEqual(valueProblems({ intrinsics: { source: 'synthetic' } }, values), [])
  assert.equal(valueProblems({ intrinsics: { source: 'guess' } }, values).length, 1)
  assert.deepEqual(valuesAt({ a: [{ b: 1 }, { b: 2 }] }, 'a[].b'), [1, 2])
})

test('the steel thread refuses a sidecar that breaks the contract, naming the field', () => {
  const broken = JSON.parse(JSON.stringify(sidecar.example)) as Record<string, unknown>
  delete broken['projectTransform']
  broken['detections'] = [{ label: 'sofa', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 }, objectId: 'a' }]
  const problems = contractProblems(broken, sidecar.fields, true, sidecar.values)
  assert.ok(problems.includes('projectTransform is missing'), problems.join('; '))
  assert.ok(problems.some((problem) => problem.startsWith('detections[].worldRot is missing')), problems.join('; '))
})
