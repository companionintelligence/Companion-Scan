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
 * The gate in front of one world's routes while the session guard is on (server/main.ts `worldRouteGate`) asks `holds`
 * about the one world a request names, so a token of no member is refused there before the route looks for the world.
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
  /**
   * Whether the file of the world `slug` (a safe slug) lists one of `tokens` among its members' tokens: a stat of that one
   * file, and a read only when it changed since it was last read. False when there is no such file. A token that was
   * revoked or has expired still counts, as in `worldsHolding`: the route's own member check refuses it.
   */
  holds(slug: string, tokens: readonly string[]): Promise<boolean>
}

export function createWorldTokenIndex(deps: WorldTokenIndexDeps): WorldTokenIndex {
  const readText = deps.read ?? ((path: string) => fs.readFile(path, 'utf8'))
  const byFile = new Map<string, { stamp: string; tokens: ReadonlySet<string> }>()

  /**
   * One world file, or null when it is not a world (one broken file is no reason to fail the rest). `settled` is false
   * when the file could not be read at all (too many open files, an I/O error): that says nothing of what it holds, so
   * its tokens are not kept and the next request reads it again. A file that was read and is not a world stays so until
   * its stat changes.
   */
  async function readWorld(path: string): Promise<{ world: WorldProject | null; settled: boolean }> {
    let text: string
    try {
      text = await readText(path)
    } catch {
      return { world: null, settled: false }
    }
    try {
      const world = JSON.parse(text) as WorldProject
      return { world: world && Array.isArray(world.scans) && Array.isArray(world.members) ? world : null, settled: true }
    } catch {
      return { world: null, settled: true }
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
        const read = await readWorld(path)
        world = read.world
        kept = { stamp, tokens: new Set(world ? world.members.map((member) => member.token) : []) }
        if (read.settled) byFile.set(entry.name, kept)
        else byFile.delete(entry.name)
      }
      const held = kept.tokens
      if (!tokens.some((token) => held.has(token))) continue
      world ??= (await readWorld(path)).world
      if (world) worlds.push(world)
    }
    for (const name of byFile.keys()) if (!listed.has(name)) byFile.delete(name)
    return worlds
  }

  async function holds(slug: string, tokens: readonly string[]): Promise<boolean> {
    if (tokens.length === 0) return false
    const name = `${slug}.json`
    const path = join(deps.worldsDir, name)
    const stat = await fs.stat(path).catch(() => null)
    if (!stat?.isFile()) return false
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`
    let kept = byFile.get(name)
    if (kept?.stamp !== stamp) {
      const read = await readWorld(path)
      kept = { stamp, tokens: new Set(read.world ? read.world.members.map((member) => member.token) : []) }
      if (read.settled) byFile.set(name, kept)
      else byFile.delete(name)
    }
    const held = kept.tokens
    return tokens.some((token) => held.has(token))
  }

  return { worldsHolding, holds }
}
