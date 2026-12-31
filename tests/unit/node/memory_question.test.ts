/**
 * The question before a Place's scans go to Companion Memory (src/ui/fp/memory-keep.ts) against what a push sends
 * (server/memory_push.ts). A person says yes to these words, so a part they don't name fails here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { Document, NodeIO } from '@gltf-transform/core'
import { makeTempDir } from '../../../server/fs_util.ts'
import { pushScanToMemory } from '../../../server/memory_push.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { memoryQuestion } from '../../../src/ui/fp/memory-keep.ts'
import { noObjectEdits } from '../../../src/shared/scan-object-edits.ts'
import type { ScanManifest } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeHistory } from '../../support/fake-dom.ts'

const HOST = { projectId: 'home', placeName: 'Home', serverName: 'beta-red', request: async () => null }

/** The question as a person reads it. */
function question(): string {
  const doc = new FakeDocument()
  const history = new FakeHistory()
  void memoryQuestion(asDocument(doc), HOST, createBackStack(history, history))
  return doc.getElementById('memory-ask-sheet')!.textContent
}

/** What each part of the event is in the question's words. */
const NAMED: Record<string, RegExp> = {
  glb_file_id: /3D model/,
  splat: /photo-real 3D made from your photos/i,
  room: /names|rooms/i,
  floor_plan: /floor plan/i,
  notes: /notes/,
  location: /address and place on the map/i,
  geo_pose: /place on the map/,
  spatial_frame: /place on the map/,
  detected_labels: /things/i,
  objects: /things/i,
  mesh_objects: /things with all details, such as worth/i,
}
/** What tells nobody anything of the home: ids, versions, counts, and what the numbers are measured in. */
const PLAIN = ['scan_id', 'edit_revision', 'scan_replacements', 'session_id', 'glb_filename', 'file_ids', 'point_count', 'detection_count', 'mesh_object_frame']

/** A scan of the scanner before crops were files of their own, holding a thing its owner has since removed. */
async function oldGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const scene = doc.createScene()
  scene.addChild(doc.createNode('camera-path'))
  scene.addChild(doc.createNode('diary_001').setExtras({ thumbnailDataUrl: 'data:image/jpeg;base64,/9j/4AAQ' }))
  return await new NodeIO().writeBinary(doc)
}

test('the question names everything a push sends, and says whose Memory it goes to', async (t) => {
  const dir = await makeTempDir()
  t.after(() => fs.rm(dir, { recursive: true }))
  await fs.writeFile(`${dir}/kitchen.glb`, await oldGlb())
  await fs.writeFile(`${dir}/kitchen.sog`, 'splat')
  await fs.writeFile(`${dir}/kitchen.json`, JSON.stringify({ detections: [
    { label: 'safe', objectId: 'safe_001', worldPos: { x: 1, y: 0, z: 0 }, facts: { estimatedValue: 900, currency: 'USD' }, fields: { serial: { type: 'string', value: 'SN-1' } } },
    { label: 'diary', objectId: 'diary_001', worldPos: { x: 2, y: 0, z: 0 } },
  ] }))
  await fs.writeFile(`${dir}/kitchen.floor-plan.json`, JSON.stringify({
    units: 'm', frame: 'scan', upAxis: 'y', walls: [], openings: [], floorAreaM2: 12,
    rooms: [{ areaM2: 12, polygon: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
  }))
  const files: string[] = []
  const events: { title: string; occurred_at: string; payload: Record<string, any> }[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
  const geoPose = { lat: 51.5, lng: -0.1, bearing: 10, accuracyM: 5, address: '1 Some St', displayAddress: '1 Some St, Town' }
  await pushScanToMemory(
    { enabled: true, baseUrl: 'http://memory.invalid', token: 't', sourceSystem: 'companion-scan', timeoutMs: 1000, maxUploadBytes: 1e6 },
    { scanId: 'scan-1', filename: 'kitchen.glb', name: 'Kitchen', notes: 'Key under the mat', sessionId: 's', capturedAt: '2026-11-20T10:00:00.000Z', geoPose } as unknown as ScanManifest,
    {
      scansDir: dir,
      room: { areaId: 'kitchen', name: 'Kitchen' },
      place: { georeference: null, georefVersion: 0 },
      edits: { ...noObjectEdits(), byKey: new Map([['diary_001', { hidden: true }]]) },
      fetch: async (input, init) => {
        if (String(input).endsWith('/files/upload')) {
          for (const file of (init!.body as FormData).getAll('files') as File[]) files.push(`${file.name} ${Buffer.from(await file.arrayBuffer()).toString('latin1')}`)
          return Response.json([{ id: `file-${files.length}` }])
        }
        if (String(input).endsWith('/v1/events')) events.push(...JSON.parse(String(init?.body)).events)
        return Response.json({ ingested: 1, duplicate: 0, rejected: [] })
      },
    },
  )
  const { payload, title } = events[0]!
  const said = question()

  // What is inside the files and the things: the walk's path, a thing removed since, an old scan's pictures, a worth, a field of one's own.
  assert.deepEqual(files.map((file) => file.split(' ')[0]), ['kitchen.glb', 'kitchen.sog'])
  for (const held of [/camera-path/, /diary_001/, /data:image\/jpeg/]) assert.match(files[0]!, held)
  assert.doesNotMatch(JSON.stringify(payload['mesh_objects']), /diary/)
  assert.deepEqual([payload['mesh_objects'][0].current_value, payload['mesh_objects'][0].fields.serial.value], [900, 'SN-1'])
  assert.match(title, /1 Some St/)
  const unsaid = Object.entries(payload).filter(([part, value]) => value !== null && !PLAIN.includes(part) && !NAMED[part]?.test(said)).map(([part]) => part)
  for (const [part, words] of [
    ['the scan\'s own name', /names/], ['the walk\'s path', /path you walked/], ['things removed since', /things you removed/],
    ['pictures inside an old 3D model', /small photos of things, in older scans/i], ['when it was scanned', /notes and time/],
  ] as const) if (!words.test(said)) unsaid.push(part)
  assert.deepEqual(unsaid, [], `sent, and not named in: ${said}`)

  // The server has one Memory for all who use it, and can't know that it is the reader's.
  assert.match(said, /Memory connected to beta-red/)
  assert.match(said, /Its owner gets/)
  assert.doesNotMatch(said, /your (Companion )?(Memory|AI)|photos stay/i)
  assert.match(said, /Turn it off in Share/)
  assert.match(said, /Memory keeps what it has/)
})
