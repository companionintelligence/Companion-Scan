/**
 * DELETE /scans/:filename and a Thing's patches, on the real server (removeScanFromWorlds in server/main.ts, the rule
 * in server/world/scan_removal_patches.ts). A relabel of a Thing made while the kitchen scan was selected applies to the
 * Thing in the hall scan too; deleting the kitchen scan used to delete the relabel with it. It now stays, without the
 * kitchen's id in it, while the hall still sees the Thing. The kitchen's own patches go as before. Once the last scan
 * that saw the Thing is deleted too, in either order, the Thing's patch goes with it.
 */
import { assertEquals } from './assert.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { EditPatch, Thing, ThingObservation, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { glbOfLength } from './glb_header_bytes.ts'

async function upload(server: RunningServer, name: string): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(600, 7)], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify({ sessionId: `sess-${name}`, detections: [] }))
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, reply.text)
  return reply.json<{ filename: string }>().filename
}

/** Every job has finished, so the server is no longer writing the world on its own. */
async function untilJobsSettle(server: RunningServer): Promise<void> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
    if (jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`the jobs did not settle\n${server.log()}`)
}

const AT = '2026-11-28T10:00:00.000Z'

test('deleting a scan keeps a Thing\'s relabel another scan still sees, without the deleted scan in it', async () => {
  const server = await startServer()
  try {
    const kitchen = await upload(server, 'kitchen.glb')
    const hall = await upload(server, 'hall.glb')
    assertEquals((await server.get('/worlds/default')).status, 200)
    await untilJobsSettle(server)
    const k = scanIdFor(kitchen)
    const h = scanIdFor(hall)

    const file = `${server.worldsDir}/default.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
    const thing = (thingId: string): Thing => ({
      thingId, worldId: world.worldId, canonicalLabel: 'sofa', representativeTargetId: `${k}:sofa_001:lod`, position: { x: 0, y: 0, z: 0 },
      firstSeenScanId: k, lastSeenScanId: h, observationIds: [], createdAt: AT, updatedAt: AT, origin: 'matcher',
    })
    const sighting = (thingId: string, scanId: string): ThingObservation => ({
      observationId: `obs-${thingId}-${scanId}`, thingId, scanId, sessionId: null, targetId: `${scanId}:sofa_001:lod`, label: 'sofa',
      canonicalLabel: 'sofa', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 }, observedAt: null, origin: 'matcher',
    })
    const patch = (patchId: string, over: Partial<EditPatch>): EditPatch => ({ patchId, worldId: world.worldId, targetId: 'x', scope: 'object', createdAt: AT, ...over })
    world.things = [thing('thing-sofa'), thing('thing-mug')]
    world.thingObservations = [sighting('thing-sofa', k), sighting('thing-sofa', h), sighting('thing-mug', k)]
    world.editPatches = [
      patch('sofa-relabel', { scope: 'thing', scanId: k, targetId: 'thing-sofa', originTargetId: `${k}:sofa_001:lod`, label: 'Gran\'s sofa' }),
      patch('mug-relabel', { scope: 'thing', scanId: k, targetId: 'thing-mug', originTargetId: `${k}:mug_001:lod`, label: 'cup' }),
      patch('kitchen-object', { scope: 'object', scanId: k, targetId: `${k}:sofa_001:lod`, facts: { massG: 40000 } }),
      patch('hall-object', { scope: 'object', scanId: h, targetId: `${h}:sofa_001:lod`, description: 'by the door' }),
    ]
    await fs.writeFile(file, JSON.stringify(world))

    const deleted = await server.request('DELETE', `/scans/${encodeURIComponent(kitchen)}`)
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)

    const after = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
    assertEquals(after.editPatches.map((p) => p.patchId), ['sofa-relabel', 'hall-object'])
    const kept = after.editPatches[0]!
    assertEquals([kept.scope, kept.targetId, kept.label, kept.scanId, kept.originTargetId], ['thing', 'thing-sofa', 'Gran\'s sofa', undefined, undefined])
    assertEquals(JSON.stringify(after.editPatches).includes(k), false, 'no patch names the deleted scan')
    assertEquals(after.scans.map((scan) => scan.filename), [hall])
  } finally {
    await server.stop()
  }
})

test('deleting both scans that see a Thing, in either order, takes the Thing\'s patch with the last of them', async () => {
  // review C2: a deleted scan's observations stay in the world and counted as sightings, so deleting the hall and then the
  // kitchen kept the sofa's note for good; and the lamp's note, kept without the attic's id, outlived the cellar too.
  const server = await startServer()
  try {
    const [kitchen, hall, attic, cellar] = [await upload(server, 'kitchen.glb'), await upload(server, 'hall.glb'), await upload(server, 'attic.glb'), await upload(server, 'cellar.glb')]
    assertEquals((await server.get('/worlds/default')).status, 200)
    await untilJobsSettle(server)
    const [k, h, a, c] = [kitchen, hall, attic, cellar].map(scanIdFor)

    const file = `${server.worldsDir}/default.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
    const sighting = (thingId: string, scanId: string): ThingObservation => ({
      observationId: `obs-${thingId}-${scanId}`, thingId, scanId, sessionId: null, targetId: `${scanId}:${thingId.slice(6)}_001:lod`,
      label: thingId.slice(6), canonicalLabel: thingId.slice(6), confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 }, observedAt: null, origin: 'matcher',
    })
    const patch = (patchId: string, over: Partial<EditPatch>): EditPatch => ({ patchId, worldId: world.worldId, targetId: 'x', scope: 'object', createdAt: AT, ...over })
    world.thingObservations = [sighting('thing-sofa', k), sighting('thing-sofa', h), sighting('thing-lamp', a), sighting('thing-lamp', c)]
    world.editPatches = [
      patch('sofa-note', { scope: 'thing', scanId: k, targetId: 'thing-sofa', originTargetId: `${k}:sofa_001:lod`, notes: 'keys under the cushion' }),
      patch('lamp-note', { scope: 'thing', scanId: a, targetId: 'thing-lamp', originTargetId: `${a}:lamp_001:lod`, notes: 'from the old house' }),
      patch('placed', { scope: 'thing', targetId: 'thing-placed', label: 'umbrella stand' }),
      patch('world-note', { scope: 'world', targetId: 'world', notes: 'the whole house' }),
    ]
    await fs.writeFile(file, JSON.stringify(world))

    const remove = async (filename: string): Promise<string[]> => {
      const deleted = await server.request('DELETE', `/scans/${encodeURIComponent(filename)}`)
      assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)
      const after = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
      return after.editPatches.map((p) => (p.scanId ? `${p.patchId}@${p.scanId}` : p.patchId))
    }
    // The hall, then the kitchen the sofa's note was made in.
    assertEquals(await remove(hall), [`sofa-note@${k}`, `lamp-note@${a}`, 'placed', 'world-note'])
    assertEquals(await remove(kitchen), [`lamp-note@${a}`, 'placed', 'world-note'], 'no scan left sees the sofa')
    // The attic the lamp's note was made in, then the cellar.
    assertEquals(await remove(attic), ['lamp-note', 'placed', 'world-note'], 'the cellar still sees the lamp')
    assertEquals(await remove(cellar), ['placed', 'world-note'], 'no scan left sees the lamp; no scan ever saw the placed Thing')
  } finally {
    await server.stop()
  }
})
