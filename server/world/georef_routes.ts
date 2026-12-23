/**
 * The Place georeference routes, registered onto the server's app: `PUT /projects/:id/georeference` and
 * `GET /projects/:id/georeference-seed` (ADR 0015).
 *
 * Node-API-free like the rest of server/world/ (ADR 0004): the one thing here that is not a plain function, the Hono app, is a
 * type, and everything server/main.ts owns (the Places registry and its mutation queue, the size-capped body reader, the stored
 * scans and the sidecar readers) is handed in. It is `registerMemoryPush`'s shape (server/memory_push.ts), and the routes are
 * behind the guard every `/projects` path is behind: server/main.ts registers that guard before it calls this. The two writes
 * also ask for an editor of the Place's own world (`editorDenial`, main.ts's `worldEditorDenial`) before the body is read: a
 * viewer, commenter or scanner token is a 403. With strict world auth on, a request with no token is a 401.
 *
 *  - `PUT`: the body is `{ georeference, expectedVersion }`, accepted only when `expectedVersion` is the version the Place holds
 *    (200 `{ georefVersion, georeference }`), else 409 `{ current }` and nothing changes, and 400 carries the validator's reasons
 *    (`applyGeoreferenceWrite`, ./georef_write.ts). The scans of the Place's world are placed again the next time it is read.
 *  - `DELETE`: takes the record away, `{ expectedVersion }` in the body or `?expectedVersion=` in the query, under the same rule
 *    (`applyGeoreferenceClear`): 200 `{ georefVersion, georeference: null }`, 409 `{ current }`. The record is kept in the Place's
 *    history, and the world keeps its placements and stops saying its scans are on the map.
 *  - `GET .../georeference/history`: what the Place holds now and the records it held before, oldest first (G6).
 *  - `GET .../georeference-seed`: what the Place's scans say together about where it is and which way it faces, the compass
 *    estimate the Place location panel offers. Read-only and approximate (./georef_seed.ts): it writes nothing, and a record made
 *    from it is not confirmed.
 */
import type { Context, Hono } from 'hono'
import type { Project } from '../../src/world/types.ts'
import { placeGeorefVersion } from '../../src/world/georef.ts'
import { applyGeoreferenceClear, applyGeoreferenceWrite, georeferenceHistoryOf } from './georef_write.ts'
import { georeferenceSeedFromScans, type SeedHost, type SeedScan } from './georef_seed.ts'

export interface GeoreferenceRouteDeps {
  /** Reads a request body as text, or null when it is longer than `maxBytes`. */
  readTextCapped: (request: Request, maxBytes: number) => Promise<string | null>
  /** The longest body the write accepts, bytes: a Place's, as the whole-record PUT's. */
  maxBodyBytes: number
  /** The Places registry's mutation queue: the read and the write are one step. */
  mutateProjects: <T>(mutator: (projects: Project[]) => { result: T; save: boolean } | Promise<{ result: T; save: boolean }>) => Promise<T>
  loadProjects: () => Promise<Project[]>
  /** The refusal, or null, for a caller that would change the Place `projectId`: it must be an editor of the Place's world. */
  editorDenial: (c: Context, projectId: string) => Promise<Response | null>
  /** The stored scans whose sidecar names this Place. */
  scansOfPlace: (projectId: string) => Promise<SeedScan[]>
  seedHost: SeedHost
}

export function registerGeoreferenceRoutes(app: Hono, deps: GeoreferenceRouteDeps): void {
  app.put('/projects/:id/georeference', async (c) => {
    const denied = await deps.editorDenial(c, c.req.param('id'))
    if (denied) return denied
    const raw = await deps.readTextCapped(c.req.raw, deps.maxBodyBytes)
    if (raw === null) return c.json({ error: 'Place is too large' }, 413)
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
    } catch { /* handled below */ }
    if (!parsed) return c.json({ error: 'Invalid JSON' }, 400)
    const reply = await deps.mutateProjects((projects) => applyGeoreferenceWrite(projects, c.req.param('id'), parsed, Date.now()))
    return c.json(reply.body, reply.status)
  })

  app.delete('/projects/:id/georeference', async (c) => {
    const denied = await deps.editorDenial(c, c.req.param('id'))
    if (denied) return denied
    const raw = await deps.readTextCapped(c.req.raw, deps.maxBodyBytes)
    if (raw === null) return c.json({ error: 'Place is too large' }, 413)
    let parsed: unknown = null
    if (raw.trim().length > 0) {
      try {
        parsed = JSON.parse(raw)
      } catch { /* handled below */ }
      if (!parsed) return c.json({ error: 'Invalid JSON' }, 400)
    } else {
      // A client that cannot send a body with a DELETE names the version in the query. Anything that is not digits is not one.
      const query = c.req.query('expectedVersion')
      parsed = { expectedVersion: query !== undefined && /^\d+$/.test(query) ? Number(query) : query }
    }
    const reply = await deps.mutateProjects((projects) => applyGeoreferenceClear(projects, c.req.param('id'), parsed, Date.now()))
    return c.json(reply.body, reply.status)
  })

  app.get('/projects/:id/georeference/history', async (c) => {
    const projectId = c.req.param('id')
    const project = (await deps.loadProjects()).find((item) => item.projectId === projectId)
    if (!project) return c.json({ error: 'Not found' }, 404)
    return c.json({
      projectId,
      georefVersion: placeGeorefVersion(project),
      georeference: project.georeference ?? null,
      history: georeferenceHistoryOf(project),
    })
  })

  app.get('/projects/:id/georeference-seed', async (c) => {
    const projectId = c.req.param('id')
    const project = (await deps.loadProjects()).find((item) => item.projectId === projectId)
    if (!project) return c.json({ error: 'Not found' }, 404)
    return c.json(georeferenceSeedFromScans(project, await deps.scansOfPlace(projectId), deps.seedHost))
  })
}
