/** Read-only IFC export. No sidecar writes, no network and no implicit install at request time. */
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { makeTempDir, readBytes } from './fs_util.ts'
import { REPO_ROOT } from './repo-root.ts'
import { runWithDeadline } from './run_with_deadline.ts'
import { REPO_WORKER } from './subprocess.ts'

const worker = fileURLToPath(new URL('scripts/floor_plan_ifc.py', REPO_ROOT))
const problem = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } })
const missingRuntime = () => problem(503, 'Run npm run setup:scan-tags on the server.')

export async function floorPlanIfc(base: string): Promise<Response> {
  const path = base + '.floor-plan.json'
  const [plan, scan] = await Promise.all([path, base + '.glb'].map(p => fs.lstat(p).catch(() => null)))
  if (!scan?.isFile() || !plan?.isFile() || plan.mtimeMs < scan.mtimeMs) return problem(404, 'Generate a floor plan for this scan first.')
  if (plan.size > 8 << 20) return problem(413, 'Plan too large.')
  const python = await locateTool(runnerToolLookup('scan-tags-python'))
  if (!python.found || !python.path) return missingRuntime()
  const dir = await makeTempDir({ prefix: 'scan-ifc-' })
  try {
    const output = dir + '/room.ifc'
    const result = await runWithDeadline(python.path, {
      ...REPO_WORKER, args: [worker, path, output], stdout: 'piped', stderr: 'piped',
    }, 90_000)
    if (result.timeoutReason) return problem(504, 'IFC export timed out.')
    if (result.code === 78) return missingRuntime()
    if (result.code === 65) return problem(422, 'IFC needs a metric scan-frame plan with valid walls and heights.')
    if (result.code !== 0) return problem(500, 'IFC generation failed. Check setup:scan-tags.')
    return new Response(await readBytes(output), { headers: {
      'Content-Type': 'application/x-step', 'Content-Disposition': 'attachment; filename="floor-plan.ifc"',
      'Cache-Control': 'private, no-store',
    } })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
