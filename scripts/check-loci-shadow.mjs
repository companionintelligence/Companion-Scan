/** Offline comparison on already authorized observations. No database, writes or raw photos. */
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { exactSpatialSearch } from '../server/spatial_memory.ts'

const [fixture] = process.argv.slice(2)
if (!fixture || statSync(fixture).size > 16 * 1024 ** 2) throw Error('Supply a local replay up to 16 MiB')
const { records, queries } = JSON.parse(readFileSync(fixture, 'utf8'))
if (
  !Array.isArray(records) ||
  records.length > 8192 ||
  !Array.isArray(queries) ||
  !queries.length ||
  queries.length > 4096 ||
  queries.some((q) => !Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > 128)
)
  throw Error('Invalid replay bounds')
const start = performance.now()
const direct = queries.map((q) => exactSpatialSearch(records, q))
const exactMs = performance.now() - start
const proc = spawnSync(
  process.env.LOCI_PYTHON || 'python3',
  ['-B', fileURLToPath(new URL('./loci_shadow.py', import.meta.url))],
  {
    encoding: 'utf8',
    input: JSON.stringify({ records, queries }),
    timeout: 120_000,
    maxBuffer: 16 * 1024 ** 2,
  },
)
if (proc.error || proc.status !== 0)
  throw Error('Local LOCI worker failed. Check the pinned dependency and fixture.')
const candidates = JSON.parse(proc.stdout)
if (!Array.isArray(candidates) || candidates.length !== queries.length)
  throw Error('Incomplete candidate set')
let mismatches = 0,
  eligible = 0
const byScope = new Map()
for (const r of records) {
  if (!byScope.has(r.scope)) byScope.set(r.scope, new Map())
  byScope.get(r.scope).set(r.id, r)
}
for (const [i, q] of queries.entries()) {
  const local = byScope.get(q.scope)
  const rows = candidates[i].map((key) => local?.get(key))
  if (rows.some((r) => !r) || new Set(rows).size !== rows.length)
    throw Error('Unrecognized or repeated candidate')
  const hits = exactSpatialSearch(rows, q)
  if (JSON.stringify(hits) !== JSON.stringify(direct[i])) mismatches++
  eligible += direct[i].length
}
console.log(
  JSON.stringify(
    {
      records: records.length,
      scopes: byScope.size,
      queries: queries.length,
      eligible,
      mismatches,
      exactMs,
      shadowMsIncludingSetup: performance.now() - start - exactMs,
    },
    null,
    2,
  ),
)
if (mismatches) process.exitCode = 1
