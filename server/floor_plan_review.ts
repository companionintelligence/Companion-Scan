/** Render a corrected copy, never write back to a scan, Place or job. */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { makeTempDir, readBytes } from './fs_util.ts'
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { REPO_ROOT } from './repo-root.ts'
import { REPO_WORKER } from './subprocess.ts'
import { runWithDeadline } from './run_with_deadline.ts'
import { pascalRuntime, pascalScene } from './pascal_export.ts'
import { preparePascalPlan, type OpeningAdjustment } from '../src/shared/pascal-plan.ts'
import { reviewPlan, type PlanEdit, type ReviewPlan } from '../src/shared/floor-plan-review.ts'

const error = (status: number, message: string) =>
  Response.json({ error: message }, { status, headers: { 'Cache-Control': 'private, no-store' } })

export async function floorPlanReview(base: string, body: Record<string, unknown>): Promise<Response> {
  const { format, revision, edits } = body
  const pascal = format === 'pascal'
  if (pascal && typeof body.fit !== 'boolean') return error(400, 'Choose whether to fit openings.')
  if (!Array.isArray(edits) || (!pascal && (!edits.length || (format !== 'svg' && format !== 'dxf' && format !== 'ifc')))) {
    return error(400, 'Choose an export format and make a correction first.')
  }
  const path = base + '.floor-plan.json'
  const [source, scan] = await Promise.all([path, base + '.glb'].map(p => fs.lstat(p).catch(() => null)))
  if (!source?.isFile() || !scan?.isFile() || source.mtimeMs < scan.mtimeMs) return error(404, 'Generate the plan first.')
  if (source.size > 8 << 20) return error(413, 'Plan too large.')
  const bytes = await fs.readFile(path)
  if (revision !== createHash('sha256').update(bytes).digest('hex')) return error(409, 'The plan changed. Reopen it before editing.')
  let draft: ReviewPlan, adjustments: OpeningAdjustment[] = []
  try {
    draft = reviewPlan(JSON.parse(bytes.toString('utf8')), edits as PlanEdit[])
    if (pascal) {
      if (!pascalRuntime()) return error(503, 'Pascal export is off on this server. Use IFC4 instead.')
      const prepared = preparePascalPlan(draft, body.fit === true)
      draft = prepared.draft
      if (body.fit === true) adjustments = prepared.adjustments
    }
  } catch {
    return error(422, 'Check the plan, corners and opening positions.')
  }
  const ifc = pascal || format === 'ifc'
  const python = await locateTool(runnerToolLookup(ifc ? 'scan-tags-python' : 'lingbot-map-python'))
  if (!python.found || !python.path) return error(503, ifc ? 'Set up scan-tags on the server.' : 'Set up floor plans on the server.')
  const dir = await makeTempDir({ prefix: 'scan-plan-review-' })
  try {
    const input = dir + '/draft.json', output = dir + '/draft.' + (ifc ? 'ifc' : format)
    await fs.writeFile(input, JSON.stringify(draft))
    const args = ifc
      ? [fileURLToPath(new URL('scripts/floor_plan_ifc.py', REPO_ROOT)), input, output, ...(pascal ? ['--pascal-revision',revision] : [])]
      : [fileURLToPath(new URL('scripts/floor_plan_worker.py', REPO_ROOT)), '--from-plan', input, '--out-svg', dir + '/draft.svg',
        ...(format === 'dxf' ? ['--out-dxf', output] : [])]
    const result = await runWithDeadline(python.path, { ...REPO_WORKER, args, stdout: 'piped', stderr: 'piped' }, 90_000)
    if (result.timeoutReason) return error(504, 'The export timed out.')
    if (result.code === 65) return error(422, 'IFC needs valid metric walls and heights.')
    if (result.code !== 0) return error(500, 'Could not generate this file. Check the export tools.')
    if (pascal) return await pascalScene(dir,draft,adjustments)
    return new Response(await readBytes(output), { headers: {
      'Content-Disposition': 'attachment; filename="reviewed-plan.' + format + '"',
      'Content-Type': ifc ? 'application/x-step' : format === 'dxf' ? 'image/vnd.dxf' : 'image/svg+xml',
      'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff',
    } })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
