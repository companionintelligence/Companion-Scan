// Input is a completed Scan export directory. Never write over the original
// GLBs. Only a fully verified batch is eligible for Memory publication.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { blenderJob, jobFiles, limitedFile } from '../../server/blender/worker.ts'

const [source, destination] = process.argv.slice(2)
const binary = process.env.SCAN_BLENDER_TEST_BIN
assert(source && destination && binary, 'Supply input and new output directories plus SCAN_BLENDER_TEST_BIN')
const catalog = JSON.parse(
  await readFile(new URL('../../public/simulation/environments.json', import.meta.url), 'utf8'),
)
assert.equal(catalog.length, 15)
assert.equal(new Set(catalog.map((e) => e.name)).size, 15)
await mkdir(destination, { mode: 0o700 })
const rows = []
for (const { name } of catalog) {
  assert.match(name, /^[a-z0-9_]+_4k$/)
  const src = join(source, name)
  const input = await limitedFile(join(src, 'scan.glb'))
  const metadata = await limitedFile(join(src, 'metadata.json'), 16 * 1024 * 1024)
  const sidecar = JSON.parse(metadata.toString('utf8'))
  assert.equal(sidecar.simulation.environment, name)
  const result = await blenderJob(input, { binary, editable: false })
  assert.equal(result.report.roundTrip, 'verified')
  assert.equal(result.report.objects, sidecar.detectionCount)
  assert.ok(input.equals(result.bytes), 'Restored bytes must match the canonical GLB')
  const dest = join(destination, name)
  await mkdir(dest, { mode: 0o700 })
  for (const [file, bytes] of Object.entries({ ...jobFiles(result), 'metadata.json': metadata }))
    await writeFile(join(dest, file), bytes, { mode: 0o600, flag: 'wx' })
  rows.push({ name, ...result.report })
  console.log('Verified Blender exchange', name, result.report.objects, 'objects')
}
await writeFile(join(destination, 'summary.json'), JSON.stringify(rows, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
