/**
 * A Place's visual map revisions over HTTP (ADR 0018 decision 3, wave 22 ticket 0004), registered onto the server's app:
 *
 *     GET    /projects/:id/vps-maps                       200 { vpsMapsVersion, vpsMaps } | 404
 *     PUT    /projects/:id/vps-maps/:revisionId/status    { status: 'active' | 'revoked', expectedVersion }
 *     DELETE /projects/:id/vps-maps/:revisionId?expectedVersion=<n>
 *
 * The PUT's answers are `applyVpsMapStatusWrite`'s (./vps_map_write.ts) and the DELETE's are `deleteVpsMapRevision`'s
 * (./vps_map_deletion.ts). The pair copies `registerGeoreferenceRoutes` (server/world/georef_routes.ts) on purpose (ADR 0001):
 * everything server/main.ts owns is handed in, and the routes are behind the guard every `/projects` path is behind, which
 * main.ts registers before it calls this.
 *
 * ## The owner's token
 *
 * The two write routes are the first `/projects` routes that ask for a world member token, and they ask on every install, an
 * open one included. They check, in order:
 *
 *  1. the revision id's format (400);
 *  2. the Place, in the registry (404);
 *  3. an owner token of the Place's own world, `project-<projectId>`, the world `GET /projects/:id/world` reads: main.ts's
 *     `worldAccess(c, world, 'owner', { requireToken: true })`, which reads `?token=` and then the Bearer header and lets in only
 *     a member that is neither revoked nor expired (`activeMemberForToken`). No member token is a 401, on an open install too;
 *     a token that is neither a member's nor a session is a 403, and so is a member's of a lower role. A Companion session is
 *     never an owner token: with sign-in on, the `/projects` session guard runs first, so a write needs a session and the owner
 *     token both;
 *  4. the body (413, 400).
 *
 * `GET /projects/:id/vps-maps` asks for no token, as `GET /projects/:id` asks for none: a revision holds ids, a transform,
 * bounds and counts, never an image, a feature, a file path or an Earth coordinate.
 */
import type { Context, Hono } from 'hono'
import type { MemberRole, Project, WorldProject } from '../../src/world/types.ts'
import { isVpsRevisionId, placeVpsMapsVersion, vpsMapsOf } from '../../src/world/vps-maps.ts'
import { applyVpsMapStatusWrite, type VpsMapWrite } from './vps_map_write.ts'
import { deleteVpsMapRevision, type VpsMapDeletionDeps } from './vps_map_deletion.ts'

export interface VpsMapRouteDeps {
  /** Reads a request body as text, or null when it is longer than `maxBytes`. */
  readTextCapped: (request: Request, maxBytes: number) => Promise<string | null>
  /** The longest status body the PUT accepts, bytes: a Place's, as the georeference route's. */
  maxBodyBytes: number
  loadProjects: () => Promise<Project[]>
  /** The Places registry's mutation queue: a write's read and its write are one step. */
  mutateProjects: <T>(mutator: (projects: Project[]) => VpsMapWrite<T> | Promise<VpsMapWrite<T>>) => Promise<T>
  /** The Place's own world (`project-<projectId>`), as `GET /projects/:id/world` reads it: built on first read. */
  loadProjectWorld: (projectId: string) => Promise<WorldProject>
  /** main.ts's world gate: the refusal, when there is one, for a caller of a route that accepts `minimumRole` and up. */
  worldAccess: (
    c: Context,
    world: WorldProject,
    minimumRole: MemberRole,
    opts: { requireToken: true },
  ) => Promise<{ denied: Response | null }>
  /** What a deletion needs: the registry, the world file, the Places' data folder and the worker. */
  deletion: VpsMapDeletionDeps
}

/** `?expectedVersion=` as a whole number, 0 or more, or null when it is absent or not one. */
function versionParam(raw: string | undefined): number | null {
  if (raw === undefined || !/^[0-9]{1,15}$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

export function registerVpsMapRoutes(app: Hono, deps: VpsMapRouteDeps): void {
  app.get('/projects/:id/vps-maps', async (c) => {
    const place = (await deps.loadProjects()).find((item) => item.projectId === c.req.param('id'))
    if (!place) return c.json({ error: 'Not found' }, 404)
    return c.json({ vpsMapsVersion: placeVpsMapsVersion(place), vpsMaps: vpsMapsOf(place) })
  })

  /** Steps 1 to 3 of a write route (see the header): the Place and the revision it names, or the refusal to send. */
  async function ownerGate(c: Context): Promise<{ denied: Response } | { denied: null; projectId: string; revisionId: string }> {
    const projectId = c.req.param('id') ?? ''
    const revisionId = c.req.param('revisionId') ?? ''
    if (!isVpsRevisionId(revisionId)) return { denied: c.json({ error: 'Not a visual map revision id' }, 400) }
    if (!(await deps.loadProjects()).some((item) => item.projectId === projectId)) return { denied: c.json({ error: 'Not found' }, 404) }
    const { denied } = await deps.worldAccess(c, await deps.loadProjectWorld(projectId), 'owner', { requireToken: true })
    return denied ? { denied } : { denied: null, projectId, revisionId }
  }

  app.put('/projects/:id/vps-maps/:revisionId/status', async (c) => {
    const gate = await ownerGate(c)
    if (gate.denied) return gate.denied
    const raw = await deps.readTextCapped(c.req.raw, deps.maxBodyBytes)
    if (raw === null) return c.json({ error: 'The request is too large' }, 413)
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
    } catch { /* handled below */ }
    if (!parsed) return c.json({ error: 'Invalid JSON' }, 400)
    const reply = await deps.mutateProjects((projects) => applyVpsMapStatusWrite(projects, gate.projectId, gate.revisionId, parsed, Date.now()))
    return c.json(reply.body, reply.status)
  })

  app.delete('/projects/:id/vps-maps/:revisionId', async (c) => {
    const gate = await ownerGate(c)
    if (gate.denied) return gate.denied
    const expectedVersion = versionParam(c.req.query('expectedVersion'))
    if (expectedVersion === null) return c.json({ error: 'expectedVersion must be a whole number, 0 or more' }, 400)
    const reply = await deleteVpsMapRevision(deps.deletion, gate.projectId, gate.revisionId, { expectedVersion })
    return c.json(reply.body, reply.status)
  })
}
