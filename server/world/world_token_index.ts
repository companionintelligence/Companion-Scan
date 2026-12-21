/**
 * Which world files hold a token, for a check that has to find the worlds a token opens without being told which:
 * `GET /sessions/:id/keyframes/:file` (server/main.ts `keyframeDenial`). It used to read and parse every world file for
 * every request, so a made-up `?token=` cost the server the whole worlds folder before its 401, as often as anyone liked.
 *
 * Each file's member tokens are kept here with what the file was when they were read: its inode, size and modification
 * time. A file is read again only once one of those changed, which a write by rename (`writeWorldUnlocked`) and an edit
 * in place both do. A token no world holds then costs a listing of the folder and a stat of each file but no read. A
 * world that holds one of the tokens is read whole, as it is on disk at that moment, so the caller decides on the file and
 * never on what is kept here: a token that was revoked or has expired is still in the set. The caller's member check
 * refuses it as before.
 *
 * Node-API only (no Hono, no main.ts), so a test can import it; `read` is the one seam, so a test can count the reads.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { WorldProject } from '../../src/world/types.ts'

export interface WorldTokenIndexDeps {
  worldsDir: string
  /** Reads one world file's text. */
  read?: (path: string) => Promise<string>
}

export interface WorldTokenIndex {
  /** The worlds whose file lists one of `tokens` among its members' tokens, each as its file holds it now. */
  worldsHolding(tokens: readonly string[]): Promise<WorldProject[]>
}

export function createWorldTokenIndex(deps: WorldTokenIndexDeps): WorldTokenIndex {
  const readText = deps.read ?? ((path: string) => fs.readFile(path, 'utf8'))
  const byFile = new Map<string, { stamp: string; tokens: ReadonlySet<string> }>()

  /** One world file, or null when it cannot be read or is not a world (one broken file is no reason to fail the rest). */
  async function readWorld(path: string): Promise<WorldProject | null> {
    try {
      const world = JSON.parse(await readText(path)) as WorldProject
      return world && Array.isArray(world.scans) && Array.isArray(world.members) ? world : null
    } catch {
      return null
    }
  }

  async function worldsHolding(tokens: readonly string[]): Promise<WorldProject[]> {
    if (tokens.length === 0) return []
    let entries
    try {
      entries = await fs.readdir(deps.worldsDir, { withFileTypes: true })
    } catch {
      return [] // no worlds folder yet
    }
    const listed = new Set<string>()
    const worlds: WorldProject[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      listed.add(entry.name)
      const path = join(deps.worldsDir, entry.name)
      const stat = await fs.stat(path).catch(() => null)
      if (!stat) continue
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`
      let kept = byFile.get(entry.name)
      let world: WorldProject | null | undefined
      if (kept?.stamp !== stamp) {
        world = await readWorld(path)
        kept = { stamp, tokens: new Set(world ? world.members.map((member) => member.token) : []) }
        byFile.set(entry.name, kept)
      }
      const held = kept.tokens
      if (!tokens.some((token) => held.has(token))) continue
      world ??= await readWorld(path)
      if (world) worlds.push(world)
    }
    for (const name of byFile.keys()) if (!listed.has(name)) byFile.delete(name)
    return worlds
  }

  return { worldsHolding }
}
