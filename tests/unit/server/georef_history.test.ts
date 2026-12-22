/**
 * Clearing a Place's georeference, and the records it held before (G6): `applyGeoreferenceClear` and the history kept by
 * `applyGeoreferenceWrite` (server/world/georef_write.ts), the DELETE and history routes (server/world/georef_routes.ts, run in
 * process over a registry held in memory), and what a world placed under the record does once it is gone
 * (`applyPlaceGeoreference`, server/world/world_origin.ts). The whole-record PUT carries the history over (`placeFromBody`).
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { Hono } from 'hono'
import {
  applyGeoreferenceClear,
  applyGeoreferenceWrite,
  GEOREFERENCE_HISTORY_LIMIT,
  georeferenceHistoryOf,
} from '../../../server/world/georef_write.ts'
import { registerGeoreferenceRoutes } from '../../../server/world/georef_routes.ts'
import { applyPlaceGeoreference, placeFactsFor, type PlacementHost } from '../../../server/world/world_origin.ts'
import { placeFromBody } from '../../../server/wp-a-projects.ts'
import type { GeoreferenceHistoryEntry, Project, ProjectGeoreference, WorldProject } from '../../../src/world/types.ts'

const NOW = Date.parse('2026-12-05T12:00:00.000Z')

function record(lat: number, registeredAt: string): ProjectGeoreference {
  return {
    origin: { lat, lng: -0.1246, altitudeM: null, accuracyM: 3.5 },
    heightDatum: 'unknown',
    bearingDeg: 30,
    bearingAccuracyDeg: 1,
    convention: 2,
    datum: 'WGS84',
    source: 'map-click',
    registeredAt,
    anchorRef: null,
  } as ProjectGeoreference
}

function place(over: Partial<Project> = {}): Project {
  return { projectId: 'proj-1', name: 'Kitchen', createdAt: NOW - 1000, updatedAt: NOW - 1000, ...over } as Project
}

test('a write that replaces a record keeps the one it replaced, with its version, and a first write keeps nothing', () => {
  const projects = [place()]
  const first = applyGeoreferenceWrite(projects, 'proj-1', { georeference: record(51.5, '2026-12-01T10:00:00.000Z'), expectedVersion: 0 }, NOW)
  assertEquals(first.result.status, 200)
  assertEquals(projects[0]!.georeferenceHistory, undefined)
  const second = applyGeoreferenceWrite(projects, 'proj-1', { georeference: record(51.6, '2026-12-02T10:00:00.000Z'), expectedVersion: 1 }, NOW)
  assertEquals(second.result.status, 200)
  const history = georeferenceHistoryOf(projects[0]!)
  assertEquals(history.length, 1)
  assertEquals(history[0]!.georeference.origin.lat, 51.5)
  assertEquals(history[0]!.georefVersion, 1)
  assertEquals(history[0]!.reason, 'replaced')
  assertEquals(history[0]!.supersededAt, '2026-12-05T12:00:00.000Z')
  // A conflict keeps nothing: nothing was replaced.
  const stale = applyGeoreferenceWrite(projects, 'proj-1', { georeference: record(51.7, '2026-12-03T10:00:00.000Z'), expectedVersion: 1 }, NOW)
  assertEquals(stale.result.status, 409)
  assertEquals(georeferenceHistoryOf(projects[0]!).length, 1)
})

test('a clear names the version it read, keeps the record in the history and moves the version on; clearing nothing is the same clear', () => {
  const projects = [place({ georeference: record(51.5, '2026-12-01T10:00:00.000Z'), georefVersion: 3 })]
  const stale = applyGeoreferenceClear(projects, 'proj-1', { expectedVersion: 2 }, NOW)
  assertEquals(stale.result.status, 409)
  assertEquals(stale.save, false)
  assertEquals((stale.result.body as { current: { georefVersion: number } }).current.georefVersion, 3)
  assert(projects[0]!.georeference, 'a stale clear leaves the record')

  const cleared = applyGeoreferenceClear(projects, 'proj-1', { expectedVersion: 3 }, NOW)
  assertEquals(cleared.result, { status: 200, body: { georefVersion: 4, georeference: null } })
  assertEquals(cleared.save, true)
  assertEquals(projects[0]!.georeference, undefined)
  assertEquals(projects[0]!.georefVersion, 4)
  assertEquals(georeferenceHistoryOf(projects[0]!).map((entry) => [entry.georefVersion, entry.reason]), [[3, 'cleared']])

  // Sent again (a reply that never arrived): nothing to clear, and not a conflict whatever version it names.
  const again = applyGeoreferenceClear(projects, 'proj-1', { expectedVersion: 3 }, NOW)
  assertEquals(again.result, { status: 200, body: { georefVersion: 4, georeference: null, unchanged: true } })
  assertEquals(again.save, false)

  assertEquals(applyGeoreferenceClear(projects, 'proj-1', { expectedVersion: -1 }, NOW).result.status, 400)
  assertEquals(applyGeoreferenceClear(projects, 'proj-1', 'clear', NOW).result.status, 400)
  assertEquals(applyGeoreferenceClear(projects, 'proj-x', { expectedVersion: 0 }, NOW).result.status, 404)
})

test('the history keeps the newest 20, and an entry a hand edit broke is not read', () => {
  const broken = { georeference: { origin: 'nowhere' }, georefVersion: 1, supersededAt: 'x', reason: 'replaced' } as unknown as GeoreferenceHistoryEntry
  const projects = [place({ georeference: record(50, '2026-11-01T00:00:00.000Z'), georefVersion: 1, georeferenceHistory: [broken] })]
  for (let i = 1; i <= GEOREFERENCE_HISTORY_LIMIT + 5; i++) {
    const at = new Date(Date.parse('2026-11-01T00:00:00.000Z') + i * 60_000).toISOString()
    const reply = applyGeoreferenceWrite(projects, 'proj-1', { georeference: record(50 + i / 100, at), expectedVersion: i }, NOW)
    assertEquals(reply.result.status, 200)
  }
  const history = georeferenceHistoryOf(projects[0]!)
  assertEquals(history.length, GEOREFERENCE_HISTORY_LIMIT)
  // Oldest first, the newest kept: the last write replaced version 25.
  assertEquals(history.at(-1)!.georefVersion, GEOREFERENCE_HISTORY_LIMIT + 5)
  assertEquals(history[0]!.georefVersion, 6)
})

test('a whole-record PUT carries the history over and ignores the body\'s', () => {
  const entry: GeoreferenceHistoryEntry = { georeference: record(51.5, '2026-12-01T10:00:00.000Z'), georefVersion: 1, supersededAt: '2026-12-02T00:00:00.000Z', reason: 'replaced' }
  const stored = place({ georeference: record(51.6, '2026-12-02T10:00:00.000Z'), georefVersion: 2, georeferenceHistory: [entry] })
  const rebuilt = placeFromBody({ name: 'Kitchen, renamed', georeferenceHistory: [] }, 'proj-1', NOW, stored)
  assertEquals(rebuilt.georeferenceHistory, [entry])
})

/** The routes over a registry in memory, with `mutateProjects` a plain queue as server/main.ts's is. */
function routes(projects: Project[]) {
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  registerGeoreferenceRoutes(app, {
    readTextCapped: async (request) => request.text(),
    maxBodyBytes: 64 * 1024,
    mutateProjects: (mutator) => {
      const run = queue.then(() => mutator(projects)).then((outcome) => outcome.result)
      queue = run.catch(() => undefined)
      return run
    },
    loadProjects: async () => projects,
    // The editor gate is main.ts's (worldEditorDenial), held by place_write_roles.test.ts: every caller passes here.
    editorDenial: async () => null,
    scansOfPlace: async () => [],
    seedHost: { geoPoseFor: () => ({ lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }), matrixFor: () => null },
  })
  return app
}

test('DELETE /projects/:id/georeference takes the version from the body or the query, and the history route lists what was held', async () => {
  const projects = [place({ georeference: record(51.5, '2026-12-01T10:00:00.000Z'), georefVersion: 1 })]
  const app = routes(projects)
  const stale = await app.request('/projects/proj-1/georeference', { method: 'DELETE', body: JSON.stringify({ expectedVersion: 0 }) })
  assertEquals(stale.status, 409)
  // A client that cannot send a body with a DELETE names the version in the query.
  const cleared = await app.request('/projects/proj-1/georeference?expectedVersion=1', { method: 'DELETE' })
  assertEquals(cleared.status, 200)
  assertEquals(await cleared.json(), { georefVersion: 2, georeference: null })
  assertEquals((await app.request('/projects/proj-1/georeference?expectedVersion=one', { method: 'DELETE' })).status, 400)
  assertEquals((await app.request('/projects/proj-1/georeference', { method: 'DELETE', body: '{' })).status, 400)

  const listed = await (await app.request('/projects/proj-1/georeference/history')).json() as { georefVersion: number; georeference: unknown; history: GeoreferenceHistoryEntry[] }
  assertEquals(listed.georefVersion, 2)
  assertEquals(listed.georeference, null)
  assertEquals(listed.history.map((entry) => entry.reason), ['cleared'])
  // The record can be saved again from the history: a new version, the same location.
  const restored = await app.request('/projects/proj-1/georeference', {
    method: 'PUT',
    body: JSON.stringify({ georeference: listed.history[0]!.georeference, expectedVersion: 2 }),
  })
  assertEquals(restored.status, 200)
  assertEquals(((await restored.json()) as { georefVersion: number }).georefVersion, 3)
  assertEquals((await app.request('/projects/proj-x/georeference/history')).status, 404)
})

test('a world whose Place was cleared keeps its placements and stops saying its scans are on the map', () => {
  const projects = [place({ georeference: record(51.5, '2026-12-01T10:00:00.000Z'), georefVersion: 1 })]
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, -2, 1]
  const origin = { lat: 51.5, lng: -0.1246, altitudeM: null, bearing: null, accuracyM: 3.5 }
  const world = {
    worldId: 'w', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1', originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    georeference: projects[0]!.georeference, georefVersion: 1,
    scans: [{ scanId: 's', filename: 's.glb', name: 's', localToWorld: matrix, calibratedLocalToWorld: matrix, placementSource: 'georeference', placementUncertaintyM: 3.6 }],
    things: [], thingObservations: [], members: [], jobs: [], editPatches: [], createdAt: '', updatedAt: '',
  } as unknown as WorldProject
  const host: PlacementHost = { maxRadiusM: 250, metaFor: () => undefined, geoPoseFor: () => origin, matrixFor: () => null }
  assertEquals(applyGeoreferenceClear(projects, 'proj-1', { expectedVersion: 1 }, NOW).result.status, 200)
  assertEquals(applyPlaceGeoreference(world, placeFactsFor(projects[0]!), host), true)
  assertEquals(world.georeference, undefined)
  assertEquals(world.scans[0]!.localToWorld, matrix)
  assertEquals(world.scans[0]!.placementSource, undefined)
  // The origin stays where the record put it: the scene does not move.
  assertEquals(world.originGeoPose, origin)
})
