/**
 * The upload sidecar's `detections`, as every server reader takes them (server/world/sidecar_detections.ts): thing
 * correspondence, the memory push and the scene-plane floor plan. An entry is a detection when it has a label and a
 * numeric position; every other field is checked on its own and left out when it is not of its shape.
 *
 *   node --test sidecar_detections.test.ts
 */
import { assertEquals, assertFalse } from './assert.ts'
import { readFacts, readObjectBox, readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { test } from 'node:test'

const FULL = {
  label: 'sofa',
  confidence: 0.91,
  worldPos: { x: 1, y: 0.4, z: -2 },
  objectId: 'sofa_001',
  description: '  Grey three-seat sofa  ',
  facts: { name: 'grey sofa', lengthMm: 2100, massG: 45000, colors: ['grey'], condition: 'good' },
  factSources: { name: 'user', lengthMm: 'measured', massG: 'vision', colors: 'vision', condition: 'vision' },
  aiLabel: 'couch',
  labelSource: 'user',
  origin: 'scene',
  placement: 'scene-volume',
  sceneObjectId: 'volume-3',
  obb: { center: { x: 1, y: 0.4, z: -2 }, rotation: { x: 0, y: 0.38, z: 0, w: 0.92 }, size: { x: 2.1, y: 0.85, z: 0.9 }, basis: 'scene-volume' as const },
  worldRot: { x: 0, y: 0, z: 0, w: 1 },
  captureIndex: 3,
}

test('a 0.2.2 entry is read whole', () => {
  const [sofa] = readSidecarDetections([FULL])
  assertEquals(sofa, {
    label: 'sofa',
    worldPos: { x: 1, y: 0.4, z: -2 },
    confidence: 0.91,
    objectId: 'sofa_001',
    description: 'Grey three-seat sofa',
    facts: { name: 'grey sofa', condition: 'good', colors: ['grey'], lengthMm: 2100, massG: 45000 },
    factSources: { name: 'user', condition: 'vision', colors: 'vision', lengthMm: 'measured', massG: 'vision' },
    aiLabel: 'couch',
    labelSource: 'user',
    origin: 'scene',
    placement: 'scene-volume',
    sceneObjectId: 'volume-3',
    obb: FULL.obb,
    worldRot: FULL.worldRot, captureIndex: 3,
  })
})

test('capture evidence is bounded, validated and never copies whole client entries', () => {
  const view = { label: 'couch', worldPos: FULL.worldPos, captureTimestamp: 456, confidence: 0.8, bbox: [0,0,1,1] }
  const [entry] = readSidecarDetections([{ ...FULL, bbox: [1,1,0,0], observationCount: 21, reviewedByUser: true,
    captureObservations: [...Array(20).fill({ ...view, image: 'private' }), { ...view, confidence: 9 }] }])
  assertEquals(entry!.bbox, undefined)
  assertEquals(entry!.observationCount, 21)
  assertEquals(entry!.reviewedByUser, true)
  assertEquals(entry!.captureObservations, Array(15).fill(view))
})

test('an older entry is label, position and confidence; one with no label or no numeric position is no detection', () => {
  const out = readSidecarDetections([
    { label: 'lamp', worldPos: { x: 1, y: 2, z: 3 }, confidence: 0.62 },
    { label: 'chair', worldPos: { x: -0.5, y: 0, z: 1.25 } },
    { label: '', worldPos: { x: 0, y: 0, z: 0 } },
    { label: 'ghost' },
    { label: 'nan', worldPos: { x: null, y: 0, z: 0 } },
    'not an object',
    null,
  ])
  assertEquals(out, [
    { label: 'lamp', worldPos: { x: 1, y: 2, z: 3 }, confidence: 0.62 },
    { label: 'chair', worldPos: { x: -0.5, y: 0, z: 1.25 }, confidence: null },
  ])
  assertEquals(readSidecarDetections({ detections: [] }), [], 'not a list: none')
})

test('the label is kept exactly as written: the GLB node name is derived from it', () => {
  assertEquals(readSidecarDetections([{ label: ' office chair ', worldPos: { x: 0, y: 0, z: 0 } }])[0]!.label, ' office chair ')
})

test('each field of the wrong shape is left out on its own, and the entry stays', () => {
  const [sofa] = readSidecarDetections([{
    ...FULL,
    objectId: 'sofa 001; drop table',
    labelSource: 'robot',
    origin: 'mars',
    placement: 'teleport',
    obb: { ...FULL.obb, size: { x: 0, y: 1, z: 1 } },
    description: 42,
    aiLabel: '   ',
  }])
  for (const key of ['objectId', 'labelSource', 'origin', 'placement', 'obb', 'description', 'aiLabel']) {
    assertFalse(key in sofa!, `${key} is left out`)
  }
  assertEquals(sofa!.facts?.name, 'grey sofa', 'and the rest stays')
})

test('facts: each value is checked in canonical units, a bad one is dropped with its source, and an unsourced one is vision', () => {
  const read = readFacts(
    { lengthMm: -5, massG: 'heavy', colors: 'grey', name: 'sofa', heightMm: 850, condition: 'mint', composition: { wood: 0.5 } },
    { heightMm: 'measured', name: 'robot' },
  )
  assertEquals(read, {
    facts: { name: 'sofa', composition: { wood: 0.5 }, heightMm: 850 },
    sources: { name: 'vision', composition: 'vision', heightMm: 'measured' },
  })
  assertEquals(readFacts({ lengthMm: 0 }, {}), undefined, 'nothing left: none')
  assertEquals(readFacts(['x'], {}), undefined)
})

test('a box needs a centre, a turn that is not all zeros, a positive size and a known basis', () => {
  const box = FULL.obb
  assertEquals(readObjectBox(box), box)
  assertEquals(readObjectBox({ ...box, rotation: { x: 0, y: 0, z: 0, w: 0 } }), undefined)
  assertEquals(readObjectBox({ ...box, basis: 'guess' }), undefined)
  assertEquals(readObjectBox({ ...box, size: { x: 1, y: -1, z: 1 } }), undefined)
  assertEquals(readObjectBox({ ...box, center: { x: 1, y: 'a', z: 0 } }), undefined)
})

test('a Quest entry\'s own typed fields are read, each checked, and a bad one is left out on its own (TAM-6)', () => {
  const [read] = readSidecarDetections([{
    ...FULL,
    objectId: '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e',
    fields: {
      serial: { type: 'string', value: 'SN-12' },
      bought: { type: 'date', value: '2024-05-01' },
      seats: { type: 'integer', value: 2.5 },
      brand: { type: 'string', value: 'Acme' },
    },
  }])
  assertEquals(read?.objectId, '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e')
  assertEquals(read?.fields, { serial: { type: 'string', value: 'SN-12' }, bought: { type: 'date', value: '2024-05-01' } })
  const [none] = readSidecarDetections([{ ...FULL, fields: { seats: { type: 'integer', value: 'two' } } }])
  assertFalse(none && 'fields' in none)
})
