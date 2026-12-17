/**
 * Preloaded only by C-01's test server. Keep the real optimizer's output write in flight
 * while the test checks deletion and visibility. The first, unarmed upload runs normally.
 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const gate = join(process.env.SCANS_DIR, '..', 'hold-optimizer')
const writeFile = fs.promises.writeFile
fs.promises.writeFile = async (path, data, options) => {
  if (String(path).endsWith('.opt.glb') && fs.existsSync(gate)) {
    await writeFile(gate + '.waiting', '')
    while (fs.existsSync(gate)) await delay(20)
  }
  return writeFile(path, data, options)
}
syncBuiltinESMExports()
