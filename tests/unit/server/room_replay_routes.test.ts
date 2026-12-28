import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { visitReceipt, type Receipt } from '../../../src/viewer/visit-receipt.ts'
import type { WorldProject, WorldJob } from '../../../src/world/types.ts'
import { runThingCorrespondence, thingLikesForScan } from '../../../server/thing_match.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { builtWorldTokens, startServer, waitForJob } from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import { kitchen } from './room_replay_fixture.ts'
import type { RoomVisit } from '../../../server/room_replay.ts'

interface Event {
  source_id: string
  occurred_at: string
  payload: { room_visit: RoomVisit; room_pair_id: string; room:{area_id:string}; scan_id: string; session_id:string }
}

test('two aligned visits require an editor, current review and individual Memory receipts', async t => {
  const events: Event[] = []
  const delivered = new Set<string>()
  let interrupt = false
  let uploads = 0
  const memory = await serveFetch(async request => {
    switch (new URL(request.url).pathname) {
      case '/files/upload': return Response.json([{id:'fixture-' + (++uploads)}])
      case '/v1/events':
        const [event] = (await request.json() as {events:Event[]}).events
        events.push(event!)
        if (interrupt && event!.payload.session_id === 'walk-2') {
          return new Response('connection interrupted', {status:503})
        }
        if (delivered.has(event!.source_id)) return Response.json({duplicate:1})
        delivered.add(event!.source_id)
        return Response.json({ingested:1})
      case '/v1/ingest/finish': return Response.json({ok:true})
      default: return new Response(null, {status:404})
    }
  })
  t.after(() => memory.close())
  const {area, inputs} = kitchen()
  const server = await startServer({ CI_SERVER_URL:memory.url, CI_SERVER_TOKEN:'fixture' }, async ({scansDir, projectsFile}) => {
    await fs.writeFile(projectsFile, JSON.stringify([{projectId:'place', name:'Test', createdAt:1, updatedAt:1,
      areas:[area], floors:[], georefVersion:1,
      georeference:{origin:{lat:51.5007,lng:-0.1246,altitudeM:11.25,accuracyM:0.05}, heightDatum:'ellipsoid',
        bearingDeg:90,bearingAccuracyDeg:0.1,convention:2,datum:'WGS84',source:'survey',
        registeredAt:'2026-11-17T10:00:00.000Z', confirmedAt:'2026-11-17T11:00:00.000Z', anchorRef:'frame-1'},
      spatialFrame:{method:'two-point-ground',frameId:'frame-1'}}]))
    for (const [i, input] of inputs.entries()) {
      const base = scansDir + '/180000000000' + i + '_kitchen'
      await fs.writeFile(base + '.glb', new Uint8Array(2048))
      await fs.writeFile(base + '.json', JSON.stringify({...input.meta, simulated:false}))
    }
  })
  t.after(() => server.stop())
  const slug = 'project-place'
  const {editor, viewer} = await builtWorldTokens(server, slug)
  const path = '/worlds/' + slug + '/visit-comparison'
  const file = server.worldsDir + '/' + slug + '.json'
  const world: WorldProject = JSON.parse(await fs.readFile(file, 'utf8'))
  const scans = [...world.scans].sort((a,b) => a.filename.localeCompare(b.filename))
  assert.equal(scans.length, 2)
  const match = runThingCorrespondence(world, scans.flatMap((scan, i) =>
    thingLikesForScan(scan, readSidecarDetections(inputs[i]!.meta['detections']))))
  world.things = match.things
  world.thingObservations = match.observations
  await fs.writeFile(file, JSON.stringify(world))
  const pair = {earlierScan:scans[0]!.scanId, laterScan:scans[1]!.scanId}
  const view = await server.post(path, pair, {bearer:editor})
  const {revision} = view.json<{revision:string}>()
  assert.ok(revision, view.text)
  const selection = {...pair, revision}
  const send = (extra:object={}) => server.post(path + '/memory', {...selection, ...extra}, {bearer:editor})
  assert.equal((await server.post(path + '/memory', selection)).status, 403)
  assert.equal((await server.post(path + '/memory', selection, {bearer:viewer})).status, 403)
  assert.equal((await send({room_visit:{}})).status, 400)
  assert.equal((await send({roomReview:'f'.repeat(64)})).status, 409)
  const preview = await send()
  assert.equal(preview.status, 200, preview.text + server.log())
  assert.equal(preview.headers.get('cache-control'), 'private, no-store')
  const {roomReview,shared} = preview.json<{roomReview:string, shared:number}>()
  assert.equal(shared, 2)
  assert.equal(uploads, 0)
  assert.equal(events.length, 0)
  // Map permission is optional. Preview sends no files and discloses no coordinates.
  assert.doesNotMatch(preview.text, /51\.5007|11\.25/)
  assert.equal((await send({roomReview, includeOrigin:true})).status, 409)
  const onMap = await send({includeOrigin:true})
  assert.equal(onMap.status, 200, onMap.text + JSON.stringify(scans))
  const approved = onMap.json<{roomReview:string, originAccuracyM:number}>()
  assert.equal(approved.originAccuracyM, 0.05)
  assert.notEqual(approved.roomReview, roomReview)
  assert.equal((await send({roomReview:approved.roomReview})).status, 409)
  assert.equal(uploads, 0)
  const receipt = await send({roomReview:approved.roomReview,includeOrigin:true})
  assert.equal(receipt.status, 202, receipt.text + server.log())
  const {receipts} = receipt.json<{receipts:Receipt[]}>()
  assert.equal(receipts.length, 2)
  for (const request of receipts) {
    const job = await waitForJob(server, slug, request.jobId, {bearer:editor})
    assert.equal(visitReceipt(request,[job as WorldJob]), 'received', JSON.stringify(job) + server.log())
  }
  assert.equal(events.length, 2)
  const pairId = createHash('sha256').update(JSON.stringify(receipts.map(r => r.revision))).digest('hex')
  for (const event of events) {
    const {room_visit: visit, room_pair_id, room, scan_id, session_id} = event.payload
    assert.equal(room_pair_id, pairId)
    assert.deepEqual(visit.origin, {lat:51.5007, lon:-0.1246, heightM:11.25, accuracyM:0.05})
    assert.equal(visit.simulated, false)
    assert.equal(room.area_id, visit.areaId)
    assert.equal(scan_id, visit.scanId)
    assert.equal(session_id, visit.sessionId)
    assert.equal(event.occurred_at, visit.capturedAt)
    assert.ok(event.source_id.includes('#visit-' + visit.revision.slice(0,16)))
  }

  const again = async (onMap:boolean) => {
    const queued = await send({roomReview:onMap ? approved.roomReview : roomReview, includeOrigin:onMap})
    assert.equal(queued.status, 202, queued.text)
    const {receipts} = queued.json<{receipts:Receipt[]}>()
    return Promise.all(receipts.map(async request => {
      const job = await waitForJob(server, slug, request.jobId, {bearer:editor})
      return visitReceipt(request, [job as WorldJob])
    }))
  }
  // Repeated sends are idempotent. A dropped acknowledgement cannot release the second visit.
  for (let i = 0; i < 10; i++) assert.deepEqual(await again(true), ['already in Memory', 'already in Memory'])
  assert.equal(delivered.size, 2)
  interrupt = true
  assert.deepEqual(await again(false), ['received', 'unconfirmed'])
  assert.equal(delivered.size, 3)
  interrupt = false
  assert.deepEqual(await again(false), ['already in Memory', 'received'])
  assert.equal(delivered.size, 4)
  for (const local of events.slice(-2)) {
    assert.equal(local.payload.room_visit.origin, undefined)
    assert.notEqual(local.payload.room_pair_id, pairId)
  }
  // Reverting to map permission must supersede the local-only grant, even with unchanged scans.
  assert.deepEqual(await again(true), ['received', 'received'])
  assert.equal(delivered.size, 6)
  const base = server.scansDir + '/' + scans[0]!.filename
  await fs.appendFile(base, 'replacement')
  assert.equal((await send({roomReview})).status, 409)
})
