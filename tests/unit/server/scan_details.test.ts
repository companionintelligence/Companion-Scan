/**
 * A scan's name and notes (TAM-9): the details route (server/world/scan_details.ts), run in process over a world held in memory,
 * and the fold that puts the log's details on the row on every read (`settleScanDetails`), which is what keeps them when a row is
 * built again from its sidecar, and when the scan's patches travel to another Place (server/world/scan_carry.ts).
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { Hono, type Context } from 'hono'
import {
  foldScanDetails,
  parseScanDetailsRequest,
  registerScanDetailsRoutes,
  scanDetailsRevision,
  SCAN_NAME_MAX_LENGTH,
  settleScanDetails,
  type ScanDetailsReply,
  type ScanDetailsRouteDeps,
} from '../../../server/world/scan_details.ts'
import { bundleScan } from '../../../server/world/scan_carry.ts'
import { nameSaved } from '../../../src/world/scan-name.ts'
import { liveScanPlacementPatches } from '../../../src/world/scan-placement.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function world(): WorldProject {
  return {
    worldId: 'world-1', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1',
    originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localFrame: { type: 'ENU_Y_UP', origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    scans: [{
      scanId: 'scan-a', projectId: 'proj-1', sessionId: null, filename: 'quest-scan-2026-12-05T22-47-24.glb', name: 'quest-scan-2026-12-05T22-47-24',
      glbUrl: '/scans/a.glb', geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, localToWorld: IDENTITY,
      accuracyM: null, geoDistanceM: null, capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready',
    } as ScanManifest],
    things: [], thingObservations: [], members: [], jobs: [], editPatches: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

function routes(held: { world: WorldProject }, role: 'viewer' | 'editor' = 'editor', extra: Partial<ScanDetailsRouteDeps> = {}) {
  const app = new Hono()
  let ids = 0
  registerScanDetailsRoutes(app, {
    findWorld: async () => structuredClone(held.world),
    access: async (c: Context, _world, wanted) => ({
      denied: wanted === 'editor' && role !== 'editor' ? c.json({ error: 'Editor access required' }, 403) : null,
      actorId: 'member-1',
    }),
    updateWorld: async (_slug, mutate) => {
      const copy = structuredClone(held.world)
      const value = mutate(copy)
      held.world = copy
      return { world: copy, value }
    },
    readTextCapped: async (request) => request.text(),
    maxBodyBytes: 64 * 1024,
    now: () => '2026-12-05T12:00:00.000Z',
    newPatchId: () => `details-${++ids}`,
    ...extra,
  })
  return app
}

const URL = '/worlds/kitchen/scans/scan-a/details'
const put = (app: Hono, body: unknown) => Promise.resolve(app.request(URL, { method: 'PUT', body: JSON.stringify(body) }))

test('a scan can be renamed and given notes, and the row says so at once', async () => {
  const held = { world: world() }
  const app = routes(held)
  const read = await (await app.request(URL)).json() as ScanDetailsReply
  assertEquals([read.revision, read.name, read.notes], [0, 'quest-scan-2026-12-05T22-47-24', null])

  const renamed = await put(app, { expectedRevision: 0, name: '  Kitchen, morning  ', notes: 'Taken with the blinds open.\n' })
  assertEquals(renamed.status, 200)
  const reply = await renamed.json() as ScanDetailsReply & { patch: EditPatch }
  assertEquals([reply.revision, reply.name, reply.notes], [1, 'Kitchen, morning', 'Taken with the blinds open.'])
  assertEquals(held.world.scans[0]!.name, 'Kitchen, morning')
  assertEquals(held.world.scans[0]!.notes, 'Taken with the blinds open.')
  // A scope-'scan' patch with no matrix: not a placement, so no undo of a move takes it back.
  const patch = held.world.editPatches[0]!
  assertEquals(patch.scope, 'scan')
  assertEquals(patch.transform, undefined)
  assertEquals(patch.scanDetails, { name: 'Kitchen, morning', notes: 'Taken with the blinds open.' })
  assertEquals(liveScanPlacementPatches(held.world.editPatches, held.world.scans[0]!).length, 0)

  // Notes cleared, the name left as it is.
  const cleared = await put(app, { expectedRevision: 1, notes: '' })
  assertEquals(cleared.status, 200)
  assertEquals(held.world.scans[0]!.name, 'Kitchen, morning')
  assertEquals(held.world.scans[0]!.notes, undefined)
})

test('a stored save takes the world\'s next patch revision, as every stored patch does (TAM-7)', async () => {
  const held = { world: { ...world(), patchRevision: 4 } }
  assertEquals((await put(routes(held), { expectedRevision: 0, name: 'Pantry' })).status, 200)
  assertEquals([held.world.editPatches.at(-1)!.revision, held.world.patchRevision], [5, 5])
})

test('a save names the revision it read: a stale one is 409 with what the scan holds, and the same save again is no conflict', async () => {
  const held = { world: world() }
  const app = routes(held)
  assertEquals((await put(app, { expectedRevision: 0, name: 'Kitchen' })).status, 200)
  const replay = await put(app, { expectedRevision: 0, name: 'Kitchen' })
  assertEquals(replay.status, 200)
  assertEquals(((await replay.json()) as { unchanged?: boolean }).unchanged, true)
  const stale = await put(app, { expectedRevision: 0, name: 'Hall' })
  assertEquals(stale.status, 409)
  assertEquals(((await stale.json()) as { current: ScanDetailsReply }).current.name, 'Kitchen')
  assertEquals(held.world.editPatches.length, 1)
  assertEquals((await put(routes(held, 'viewer'), { expectedRevision: 1, name: 'Hall' })).status, 403)
  assertEquals((await Promise.resolve(routes(held).request('/worlds/kitchen/scans/nope/details', { method: 'PUT', body: JSON.stringify({ expectedRevision: 0, name: 'x' }) }))).status, 404)
})

test('a first name in the words the scan already holds is stored as a person\'s, and the same save again is unchanged', async () => {
  // Photos the phone sent into Kitchen are stored under the room's name, the scan's own only once a person saves it (ownScanName).
  const held = { world: world() }
  held.world.scans[0] = { ...held.world.scans[0]!, name: 'Kitchen', source: 'photo-ingest' }
  const app = routes(held)
  // Notes alone give it no name, and the same notes again are no change.
  const notes = await put(app, { expectedRevision: 0, notes: null })
  assertEquals(((await notes.json()) as { unchanged?: boolean }).unchanged, true)
  const first = await put(app, { expectedRevision: 0, name: 'Kitchen' })
  assertEquals(first.status, 200)
  const reply = await first.json() as ScanDetailsReply & { unchanged?: boolean }
  assertEquals([reply.unchanged, reply.revision, reply.name], [undefined, 1, 'Kitchen'])
  assertEquals(held.world.editPatches.map((patch) => patch.scanDetails), [{ name: 'Kitchen' }])
  assert(nameSaved(held.world.editPatches, held.world.scans[0]!), 'the name is saved')
  const again = await put(app, { expectedRevision: 1, name: 'Kitchen' })
  assertEquals(((await again.json()) as { unchanged?: boolean }).unchanged, true)
  assertEquals(held.world.editPatches.length, 1)
})

test('Undo of a first name puts back the name the scan was stored under as none of its own, and the same Undo again is unchanged', async () => {
  // Photos the phone sent into Kitchen, stored under the room's name, renamed by a person and then Undo pressed.
  const held = { world: world() }
  held.world.scans[0] = { ...held.world.scans[0]!, name: 'Kitchen', source: 'photo-ingest' }
  const app = routes(held)
  assertEquals(((await (await app.request(URL)).json()) as ScanDetailsReply).own, false)
  const renamed = await (await put(app, { expectedRevision: 0, name: 'Big kitchen' })).json() as ScanDetailsReply
  assertEquals([renamed.name, renamed.own], ['Big kitchen', true])
  const undone = await put(app, { expectedRevision: 1, name: 'Kitchen', own: false })
  assertEquals(undone.status, 200)
  const reply = await undone.json() as ScanDetailsReply & { unchanged?: boolean }
  assertEquals([reply.unchanged, reply.revision, reply.name, reply.own], [undefined, 2, 'Kitchen', false])
  assertEquals(held.world.editPatches.map((patch) => patch.scanDetails), [{ name: 'Big kitchen' }, { name: 'Kitchen', own: false }])
  assertEquals(held.world.scans[0]!.name, 'Kitchen')
  assert(!nameSaved(held.world.editPatches, held.world.scans[0]!), 'no name is saved, as before the rename')
  const again = await put(app, { expectedRevision: 2, name: 'Kitchen', own: false })
  assertEquals(((await again.json()) as { unchanged?: boolean }).unchanged, true)
  // The room's name typed into the empty box after that is a person's again.
  const typed = await (await put(app, { expectedRevision: 2, name: 'Kitchen' })).json() as ScanDetailsReply
  assertEquals([typed.revision, typed.own], [3, true])
  assertEquals(held.world.editPatches.at(-1)!.scanDetails, { name: 'Kitchen' })
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, name: 'Kitchen', own: 'no' }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, notes: 'x', own: false }).ok, false)
})

test('a stored save is announced once with the patch the world holds; a scan being deleted is not found and not written', async () => {
  const held = { world: world() }
  const deleting = new Set<string>()
  const announced: Array<{ world: WorldProject; patch: EditPatch }> = []
  const app = routes(held, 'editor', {
    scanIsBeingDeleted: (filename) => deleting.has(filename),
    announcePatch: (written, patch) => announced.push({ world: written, patch }),
  })
  assertEquals((await put(app, { expectedRevision: 0, name: 'Kitchen' })).status, 200)
  assertEquals(announced.length, 1)
  assert(announced[0]!.world.editPatches.includes(announced[0]!.patch), 'the announced patch is the one stored in the world')
  // A retry of the same save and a stale one store nothing, so nothing is announced.
  assertEquals((await put(app, { expectedRevision: 0, name: 'Kitchen' })).status, 200)
  assertEquals((await put(app, { expectedRevision: 0, name: 'Hall' })).status, 409)
  assertEquals(announced.length, 1)

  // C-01: once its deletion is asked for, the scan is gone from both routes, by id and by file name.
  deleting.add('quest-scan-2026-12-05T22-47-24.glb')
  assertEquals((await app.request(URL)).status, 404)
  assertEquals((await app.request('/worlds/kitchen/scans/quest-scan-2026-12-05T22-47-24.glb/details')).status, 404)
  assertEquals((await put(app, { expectedRevision: 1, name: 'Hall' })).status, 404)
  assertEquals(held.world.editPatches.length, 1)
  assertEquals(held.world.scans[0]!.name, 'Kitchen')
  assertEquals(announced.length, 1)
})

test('a name is one line of up to 120 characters, notes are text, and nothing else is a detail', () => {
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, name: '   ' }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, name: 'a\nb' }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, name: 'x'.repeat(SCAN_NAME_MAX_LENGTH + 1) }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, notes: 'line one\n\tline two' }).ok, true)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, notes: 'bell\u0007' }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0, privacy: 'private' }).ok, false)
  assertEquals(parseScanDetailsRequest({ expectedRevision: 0 }).ok, false)
  assertEquals(parseScanDetailsRequest({ name: 'x' }).ok, false)
})

test('a row built again from its sidecar takes the log\'s details back, and they travel with the scan\'s other patches', () => {
  const w = world()
  w.editPatches.push(
    { patchId: 'd1', worldId: 'world-1', scanId: 'scan-a', targetId: w.scans[0]!.filename, scope: 'scan', scanDetails: { name: 'Kitchen', notes: 'first' }, createdAt: '' },
    { patchId: 'd2', worldId: 'world-1', scanId: 'scan-a', targetId: w.scans[0]!.filename, scope: 'scan', scanDetails: { notes: null }, createdAt: '' },
  )
  // The refresh keeps a row's name and lays the sidecar over the rest: a fresh row has the upload's name.
  w.scans[0]!.name = 'quest-scan-2026-12-05T22-47-24'
  w.scans[0]!.notes = 'stale'
  assertEquals(settleScanDetails(w), true)
  assertEquals(w.scans[0]!.name, 'Kitchen')
  assertEquals(w.scans[0]!.notes, undefined)
  assertEquals(settleScanDetails(w), false, 'and only once')
  assertEquals(scanDetailsRevision(w.editPatches, w.scans[0]!), 2)
  assertEquals(foldScanDetails(w.editPatches, w.scans[0]!), { name: 'Kitchen', notes: null })
  // Not a move by a matrix, so it goes with the scan to another Place whatever placed the scan.
  const bundle = bundleScan(w, w.scans[0]!, false)
  assert(bundle.patches.some((patch) => patch.patchId === 'd1') && bundle.patches.some((patch) => patch.patchId === 'd2'))
  assertEquals(bundle.kept.length, 0)
})
