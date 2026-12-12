/**
 * The scan audit (scripts/audit-scan-glb.mjs) on real files that carry the LiDAR depth layer: the GLB the exporter writes, the
 * file the optimize pass makes from it and that pass's LODs, and files tampered with to break what the layer promises.
 *
 * The audit's rules are pinned against constructed documents in scan_coherence.test.ts. This file is the other half: that the
 * numbers it has always reported about "the point cloud" are still the feature cloud's when the file has a second cloud, that a
 * file without the layer reports exactly what it did before, and that what the exporter and the optimizer write is something the
 * audit finds sound.
 *
 * This file is not in `tsconfig.tests.json`: it imports the server's modules, which that project's stricter rules do not accept.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_audit.test.ts
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Accessor } from '@gltf-transform/core'
import { optimizeScan } from '../../../server/pipeline.ts'
import { auditGlb } from '../../../scripts/audit-scan-glb.mjs'
import { FEATURE_POINTS, exportIo, exportScan, quietly, twoEpochCloud } from './support/lidar-fixture.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const run = promisify(execFile)

type Issue = { severity: string; message: string }
type Report = Awaited<ReturnType<typeof auditGlb>> & { lidar?: { points: number; epochs: Array<{ name: string; epoch: number; points: number }>; extent: number[] | null } }

let dir = ''
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'scan-audit-'))
})
after(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Writes `bytes` under `name` in the test's folder and audits the file, as the script does for a path. */
async function auditBytes(name: string, bytes: Uint8Array): Promise<Report> {
  const path = join(dir, name)
  await writeFile(path, bytes)
  return await auditGlb(path) as Report
}

const lidarIssues = (report: Report): Issue[] => (report.issues as Issue[]).filter((issue) => /lidar/i.test(issue.message))
const messagesOf = (issues: Issue[]): string[] => issues.map((issue) => issue.message)

test('the file the exporter writes is a sound scan to the audit, and its feature cloud is counted without the layer', async () => {
  const kept = await auditBytes('with-layer.glb', (await exportScan(twoEpochCloud())).glb)
  const plain = await auditBytes('without-layer.glb', (await exportScan()).glb)
  assert.equal(kept.readable, true)
  assert.equal(kept.counts.pointVertices, FEATURE_POINTS, 'the point vertices are the feature cloud\'s')
  assert.equal(kept.counts.pointVertices, plain.counts.pointVertices)
  assert.deepEqual(kept.pointCloudExtent, plain.pointCloudExtent, 'and so is the extent a far-reaching depth layer would have stretched')
  assert.equal(kept.counts.triangleVertices, plain.counts.triangleVertices)
  assert.deepEqual(lidarIssues(kept), [])
  // The layer adds no finding of any kind: the file's issues are the issues of the same scan without it.
  assert.deepEqual(messagesOf(kept.issues as Issue[]), messagesOf(plain.issues as Issue[]))
  assert.equal(kept.lidar?.points, 2000)
  assert.deepEqual(kept.lidar?.epochs.map((e) => [e.name, e.epoch, e.points]), [['lidar-points-e0', 0, 1000], ['lidar-points-e1', 1, 1000]])
  assert.equal(kept.lidar?.extent?.length, 3)
  assert.equal(kept.nodeTypes['lidar_depth_points'], 3, 'the group and its two epochs are counted as structure')
})

test('a file without the layer reports exactly the fields it always did', async () => {
  const plain = await auditBytes('plain.glb', (await exportScan()).glb)
  assert.equal('lidar' in plain, false)
  assert.deepEqual(Object.keys(plain.counts), ['nodes', 'meshes', 'materials', 'pointVertices', 'triangleVertices', 'detections', 'nodesWithProvenance'])
  assert.deepEqual(Object.keys(plain), [
    'source', 'readable', 'bytes', 'scene', 'capturedAt', 'sessionId', 'scanId', 'counts', 'provenanceByKey',
    'pointCloudExtent', 'extensions', 'nodeTypes', 'detections', 'issues',
  ])
  assert.equal(plain.nodeTypes['lidar_depth_points'], undefined)
})

test('after the optimize pass the layer is still whole to the audit, in the full file and in each LOD', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const result = await quietly(() => optimizeScan(glb, { lodMinPoints: 100, lodVoxelsM: [0.5, 0.25], provenance: { scanId: 'scan-lidar-audit' } }))
  const optimized = await auditBytes('scan.opt.glb', result.optimized.bytes)
  assert.deepEqual(lidarIssues(optimized), [])
  assert.equal(optimized.lidar?.points, 2000, 'the optimizer keeps every point of the layer')
  assert.equal(optimized.counts.pointVertices, FEATURE_POINTS)
  assert.equal(optimized.lidar?.extent?.length, 3)
  for (const [index, lod] of result.lods.entries()) {
    const report = await auditBytes(`scan.lod${index}.glb`, lod.bytes)
    assert.deepEqual(lidarIssues(report), [], `lod ${index}`)
    assert.ok((report.lidar?.points ?? 0) > 0 && (report.lidar?.points ?? 0) < 2000, `lod ${index} holds a thinned layer, ${report.lidar?.points}`)
    assert.equal(report.lidar?.epochs.length, 2, 'every epoch survives thinning')
  }
})

test('a layer lost on the way, and a 16-bit per-point attribute, are errors on a real file', async () => {
  const { glb } = await exportScan(twoEpochCloud())

  const lost = await exportIo.readBinary(glb)
  for (const node of lost.getRoot().listNodes()) {
    if (node.getName() === 'lidar-points') {
      for (const child of node.listChildren()) child.dispose()
      node.dispose()
    }
  }
  const lostReport = await auditBytes('lost.glb', await exportIo.writeBinary(lost))
  assert.match(messagesOf(lidarIssues(lostReport)).join('\n'), /2,000 LiDAR depth points, and the file has no LiDAR node/)
  assert.equal(lostReport.lidar, undefined)

  const wide = await exportIo.readBinary(glb)
  const buffer = wide.getRoot().listBuffers()[0]!
  for (const node of wide.getRoot().listNodes()) {
    if (!/^lidar-points-e\d+$/.test(node.getName())) continue
    const prim = node.getMesh()!.listPrimitives()[0]!
    const count = prim.getAttribute('POSITION')!.getCount()
    prim.setAttribute('_EPOCH', wide.createAccessor().setType(Accessor.Type.SCALAR).setArray(new Uint16Array(count)).setBuffer(buffer))
  }
  const wideReport = await auditBytes('wide.glb', await exportIo.writeBinary(wide))
  const found = lidarIssues(wideReport).filter((issue) => issue.severity === 'error')
  assert.equal(found.length, 2)
  assert.match(found[0]!.message, /16-bit custom attribute \(_EPOCH\)/)
})

test('the script prints the layer apart from the point vertices, and its JSON carries it only for a file that has one', async () => {
  const path = join(dir, 'cli.glb')
  await writeFile(path, (await exportScan(twoEpochCloud())).glb)
  const script = join(ROOT, 'scripts/audit-scan-glb.mjs')
  const text = await run(process.execPath, [script, path]).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }))
  assert.match(text.stdout, new RegExp(`\\n\\s+${FEATURE_POINTS} point vertices`))
  assert.match(text.stdout, /\n\s+2,000 LiDAR depth points in 2 epochs · spans [\d. x]+ m \(the layer, counted apart from the point vertices above\)/)
  const json = await run(process.execPath, [script, path, '--json']).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }))
  const report = JSON.parse(json.stdout) as Report
  assert.equal(report.lidar?.points, 2000)
  assert.equal(report.counts.pointVertices, FEATURE_POINTS)

  const plainPath = join(dir, 'cli-plain.glb')
  await writeFile(plainPath, (await exportScan()).glb)
  const plain = await run(process.execPath, [script, plainPath]).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }))
  assert.equal(/LiDAR/i.test(plain.stdout), false, 'nothing about the layer for a file that has none')
})
