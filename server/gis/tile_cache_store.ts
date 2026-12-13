/**
 * The tile proxy's disk (server/gis/tile_proxy.ts): one flat folder, TILE_CACHE_DIR, default `.runtime/tile-cache`, which
 * Vite's file server refuses and git ignores like the rest of `.runtime/`. The proxy names every file from a tile it checked
 * (digits, a dot, digits, an image extension), so no name here comes from a request. A write goes to a temporary file
 * first and is renamed into place, so a crash leaves a `.tmp` file, which the proxy removes, and never half a tile.
 *
 * The folder holds which map tiles were looked at through this server, so roughly where: docs/operations/PRIVACY.md says so.
 */
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import type { TileCacheStore } from './tile_proxy.ts'

export function fileTileCacheStore(dir: string): TileCacheStore {
  let made = false
  return {
    async list() {
      let names: string[]
      try {
        names = await fs.readdir(dir)
      } catch {
        return []
      }
      const found: Array<{ name: string; bytes: number }> = []
      for (const name of names) {
        try {
          const stat = await fs.stat(join(dir, name))
          if (stat.isFile()) found.push({ name, bytes: stat.size })
        } catch { /* gone since the listing */ }
      }
      return found
    },
    async read(name) {
      try {
        return new Uint8Array(await fs.readFile(join(dir, name)))
      } catch {
        return null
      }
    },
    async write(name, bytes) {
      if (!made) {
        await fs.mkdir(dir, { recursive: true })
        made = true
      }
      const temporary = join(dir, `${name}.${process.pid}.tmp`)
      await fs.writeFile(temporary, bytes)
      await fs.rename(temporary, join(dir, name))
    },
    async remove(name) {
      await fs.rm(join(dir, name), { force: true })
    },
  }
}
