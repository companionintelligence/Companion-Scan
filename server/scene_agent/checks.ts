/** Private checklists are separate from world files, snapshots and MCP. A task
 * retains only a one-way evidence locator, intent, and manual review receipt. */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Hono } from 'hono'
import { z } from 'zod'
import { writeFileAtomically } from '../layers/scan_layers.ts'
import { isJsonContentType, readTextCapped } from '../wp-a-body.ts'
import { withWorldLock } from '../world/world_lock.ts'
import type { Dependencies } from './routes.ts'
import { savedSightings, sightingQuery } from './saved_sightings.ts'
import { checkpoint, revisitIndex, walkKey } from './revisit.ts'

const key = z.string().regex(/^[a-f0-9]{32}$/)
const intent = z.enum(['identify', 'compare', 'handoff'])
const entry = z.strictObject({
  id: key, revision: key, checkpoint: key, intent, reviewed: key.nullable(), confirmedAt: z.string().datetime().nullable(),
})
const board = z.array(entry).max(12)
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('save'), reference: key, intent }),
  z.strictObject({ action: z.enum(['confirm', 'reopen', 'remove']), id: key, version: key }),
])
const request = z.strictObject({ scanIds: sightingQuery.shape.scanIds, command })
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 32)

async function read(path: string) {
  try { return board.parse(JSON.parse(await readFile(path, 'utf8'))) }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
}

export function registerChecks(app: Hono, deps: Dependencies) {
  app.post('/worlds/:slug/scene-checks', async c => {
    c.header('Cache-Control', 'private, no-store')
    const stale = () => c.json({ error: 'The check or sighting changed. Refresh and try again.' }, 409)
    const invalid = () => c.json({ error: 'Check the selected sighting and action.' }, 400)
    const denied = () => c.json({ error: 'Sign in with editor access to check this Place.' }, 403)
    if (c.req.query('token') !== undefined) return denied()
    const owner = await deps.checkOwner(c)
    if (!owner) return denied()
    const world = await deps.findWorld(c.req.param('slug'))
    if (!world || !await deps.canEdit(c, world)) return denied()
    if (!isJsonContentType(c.req.raw.headers.get('content-type'))) return c.json({ error: 'Expected JSON.' }, 415)
    const text = await readTextCapped(c.req.raw, 16 * 1024).catch(() => '')
    if (text === null) return c.json({ error: 'Request too large.' }, 413)
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return invalid() }
    const parsed = request.safeParse(raw)
    if (!parsed.success) return invalid()
    const { scanIds, command: cmd } = parsed.data
    const dir = join(deps.worldsDir, '.scene-checks')
    const ownerKey = hash([world.worldId, world.projectId, owner])
    const file = join(dir, ownerKey + '.checks')
    try {
      const source = deps.source(c, async w => w.worldId === world.worldId &&
        w.shareSlug === world.shareSlug &&
        (scanIds !== undefined || JSON.stringify(w.scans.map(s => s.scanId)) === JSON.stringify(world.scans.map(s => s.scanId))) &&
        await deps.checkOwner(c) === owner && await deps.canEdit(c, w))
      const ids = scanIds && new Set(scanIds)
      const inputs = await source.scans(ids ? { ...world, scans: world.scans.filter(s => ids.has(s.scanId)) } : world)
      if (ids && (ids.size !== inputs.length || inputs.some(i => !ids.has(i.scan.scanId)) ||
        new Set(inputs.map(i => i.scan.scanId)).size !== ids.size)) return stale()
      const memory = savedSightings(world, inputs, await source.areas(world))
      const resolve = revisitIndex(world, memory)
      function row(item: z.infer<typeof entry>) {
        const check = resolve(item.checkpoint)
        // A confirmation binds to the evidence the person actually reviewed.
        // Another view changes the pair and reopens the check.
        const receipt = check && hash([item.checkpoint, check])
        return { ...item, review: check, receipt, version: hash([item, receipt]) }
      }
      // This synthetic key cannot collide with a slug. Don't nest the world lock,
      // since current-source validation itself may read the world.
      return await withWorldLock('checks/' + ownerKey, async () => {
        let tasks = await read(file)
        if (cmd.action === 'save') {
          const matches = memory.rows.filter(r => r.citation.reference === cmd.reference)
          if (matches.length !== 1) return stale()
          const ref = checkpoint(world, matches[0]!)
          if (!resolve(ref)) return stale()
          if (!tasks.some(i => i.checkpoint === ref && i.intent === cmd.intent)) {
            if (tasks.length >= 12) return c.json({ error: 'Remove a check before saving another.' }, 422)
            tasks.unshift({ id: randomBytes(16).toString('hex'), revision: randomBytes(16).toString('hex'), checkpoint: ref, intent: cmd.intent,
              reviewed: null, confirmedAt: null })
          }
        } else if (cmd.action !== 'list') {
          const item = tasks.find(i => i.id === cmd.id)
          if (!item) return stale()
          const { version, receipt } = row(item)
          if (version !== cmd.version) return stale()
          if (cmd.action === 'remove') tasks = tasks.filter(i => i !== item)
          else {
            if (!receipt) return stale()
            item.revision = randomBytes(16).toString('hex')
            item.reviewed = cmd.action === 'confirm' ? receipt : null
            item.confirmedAt = item.reviewed ? new Date().toISOString() : null
          }
        }
        const checks = tasks.map(row).flatMap<Record<string, unknown>>(({ id, version, checkpoint, intent, review, receipt, reviewed, confirmedAt }) => {
          // No details about a sighting that is hidden, removed or outside a selection.
          if (!review) return ids ? [] : [{ id, version, unavailable: true as const }]
          return [{ id, version, checkpoint, intent, review, confirmedAt: reviewed === receipt ? confirmedAt : null }]
        })
        const safe = await source.redact({ checks, agentAvailable: deps.agentAvailable(world), ...(scanIds && { walks: scanIds.map(id => walkKey(world, id)) }) }, [world])
        if (!await source.observationsCurrent?.(world, inputs) || await deps.checkOwner(c) !== owner) return stale()
        if (cmd.action !== 'list') {
          if (!tasks.length) await rm(file, { force: true })
          else {
            await mkdir(dir, { mode: 0o700, recursive: true })
            await writeFileAtomically(file, new TextEncoder().encode(JSON.stringify(tasks)))
          }
        }
        return c.json(safe)
      })
    } catch {
      return c.json({ error: 'Refresh the Place to check your saved items.' }, 503)
    }
  })
}
