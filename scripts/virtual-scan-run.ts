/** A local synthetic benchmark. See docs/testing/VIRTUAL_SCAN_PATHS.md. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runColmapPoses } from '../server/colmap/colmap_poses.ts'
import { scenarios, scoreVirtualScan, writeVirtualScan, type Scenario } from './virtual-scan-paths.ts'

async function run(root: string, scenario: Scenario, solve: boolean, masks: boolean) {
  const { sessionDir, truth } = await writeVirtualScan(root, scenario, { masks })
  const countViews = (name: string) => truth.frames.filter(f => f.visible[name]?.pixels > 0).length
  const capture = { scenario, frames: truth.frames.length, dropped: truth.dropped.length,
    floorViews: countViews('floor'), ceilingViews: countViews('ceiling') }
  if (!solve) return { ...capture, status: 'generated', passed: true }

  const result = await runColmapPoses({ sessionDir, glbOutPath: join(root, scenario + '.glb') })
  const { quality, status, manifest } = result
  const model = { ...capture, status, quality: quality?.status, reasons: quality?.reasons,
    elapsedMs: manifest.timing?.elapsedMs, error: manifest.error ?? manifest.skippedReason }
  if (scenario === 'rotation-only') {
    // A missing executable, timeout, or unrelated process failure must never pass the negative control.
    const noModel = status === 'error' &&
      /failed to create any sparse model|registered no images|no registered images/i.test(manifest.error ?? '')
    return { ...model, passed: noModel || (status === 'ok' && quality?.status === 'needs-rescan') }
  }
  if (status !== 'ok' || !result.posesPath || !result.pointCloudPath || !quality) return { ...model, passed: false }
  const solved = JSON.parse(await readFile(result.posesPath, 'utf8'))
  const score = scoreVirtualScan(truth, solved, await readFile(result.pointCloudPath))
  const expectedVerdict = scenario === 'wrong-track'
    ? quality.status === 'needs-rescan' && quality.reasons.includes('tracking-path-mismatch')
    : quality.status === 'ready'
  const expectedTracking = scenario === 'tracking-reset' ? !quality.trackingPath : quality.trackingPath?.pairs === capture.frames
  // Fixture regression tolerances only. No production quality gates change here.
  const passed = expectedVerdict && expectedTracking && !score.degenerate &&
    score.registered === capture.frames && result.registeredImages === capture.frames &&
    score.centerRmsMm < 10 && score.orientationRmsDeg < 1 && score.focalErrorPct !== null && score.focalErrorPct < 1 &&
    !!score.surfaces && score.surfaces.p95Mm < 100 && score.surfaces.points >= 100 &&
    score.surfaces.points === result.pointCount && result.glbPointCount === result.pointCount && !!result.glbPath
  return { ...model, score, passed }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { solve: { type: 'boolean' }, masks: { type: 'boolean' } } })
  const [destination, scenario = 'all'] = positionals
  const selected = scenarios.filter(name => scenario === 'all' || name === scenario)
  if (!destination || positionals.length > 2 || !selected.length) {
    throw Error('Usage: node scripts/virtual-scan-run.ts <new-output-directory> [all|' + scenarios.join('|') + '] [--solve] [--masks]')
  }
  const root = resolve(destination)
  await mkdir(root, { mode: 0o700 })
  delete process.env.SCAN_COMPUTE_DIR
  const rows = []
  for (const name of selected) {
    const row = await run(root, name, values.solve ?? false, values.masks ?? false)
    rows.push(row)
    console.log(JSON.stringify(row))
    if (!row.passed) process.exitCode = 1
  }
  await writeFile(join(root, 'results.json'), JSON.stringify(rows, null, 2) + '\n')
}
