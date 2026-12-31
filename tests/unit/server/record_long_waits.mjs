/**
 * Preloaded only by memory_keep.test.ts's server. Notes every wait of ten minutes or more, in minutes, one line each, in
 * `long-waits.txt` beside the scans folder: how often the server means to come back to something. The waits run as before.
 */
import fs from 'node:fs'
import { join } from 'node:path'

const record = join(process.env.SCANS_DIR, '..', 'long-waits.txt')
globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
  apply(wait, self, args) {
    if (args[1] >= 600_000) fs.appendFileSync(record, `${args[1] / 60_000}\n`)
    return Reflect.apply(wait, self, args)
  },
})
