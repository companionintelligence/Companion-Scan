#!/usr/bin/env node
// Operator tool. The HTTP endpoint never takes a path, command or Blender file from a client.
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { blenderJob, jobFiles, limitedFile } from '../server/blender/worker.ts'

const str = { type: 'string' }
const { values: v } = parseArgs({
  options: {
    input: str,
    output: str,
    blender: str,
    returned: str,
    measurement: str,
    'verify-only': { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
if (v.help || !v.input || !v.output || (v.returned && v.blender)) {
  console.log(
    'node scripts/scan-blender.mjs --input tagged.glb --output NEW_DIR [--blender /path/to/blender | --returned return.glb] [--verify-only] [--measurement input.json]',
  )
  process.exit(v.help ? 0 : 2)
}
const signal = AbortSignal.timeout(360_000)
const source = await limitedFile(v.input)
const result = await blenderJob(source, {
  binary: v.blender ?? process.env.SCAN_BLENDER_BIN,
  returned: v.returned ? await limitedFile(v.returned) : undefined,
  measurement: v.measurement ? JSON.parse((await limitedFile(v.measurement, 1024 * 1024)).toString()) : undefined,
  editable: !v['verify-only'],
  signal,
})
await fs.mkdir(v.output, { mode: 0o700 })
for (const [name, data] of Object.entries(jobFiles(result)))
  await fs.writeFile(join(v.output, name), data, { mode: 0o600, flag: 'wx' })
console.log(JSON.stringify(result.report))
