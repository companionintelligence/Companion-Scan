import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkRevisit, clearRgbdReference, locateInScan } from '../../../server/vps/rgbd.ts'
import { checkMarker } from '../../../server/vps/marker_check.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import type { Query, QueryFrame } from '../../../server/vps/position.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'
import type { FiducialEvidence } from '../../../src/world/fiducial-evidence.ts'
import { evidence } from './vps_marker_fixture.ts'
import type { MarkerCheck } from '../../../src/world/marker-check.ts'

const pose = (x: number) => ({ position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
const match = (x: number) => ({
  ...pose(x),
  matches: 120,
  inliers: 80,
  reprojectionErrorPx: 1,
  checks: [],
  selectedViews: 4,
})
const q: Query = {
  epoch: 2,
  frames: [0, 0.2, 0.4].map((x, i) => ({ timestampMs: 20000 + 500 * i, devicePose: pose(x) }) as QueryFrame),
}

test('RGB-D revisits keep the weak, motion and independent view gates on warm or cold solves', () => {
  const cases = [match(0), match(0.2), match(0.4)]
  const corroborated = { ...match(0.2), geometry: 'triangulated' as const, checks: [match(0.25), { ...match(7), inliers: 49 }] }
  const result = checkRevisit(q, [cases[0]!, corroborated, cases[2]!])
  assert.equal(result.reason, null)
  assert.equal(result.support[1]!.corroboratingViews, 1)
  assert.deepEqual(result.support.map(frame => frame.geometry), ['registered-depth', 'triangulated', 'registered-depth'])
  const sparse = { ...corroborated, geometry: 'wide-depth' as const, selectedViews: 2 }
  const wide = checkRevisit(q, [cases[0]!, sparse, cases[2]!])
  assert.equal(wide.reason, null)
  assert.equal(wide.support[1]!.geometry, 'wide-depth')
  assert.equal(checkRevisit(q, [cases[0]!, { ...sparse, checks: [match(7)] }, cases[2]!]).reason, 'ambiguous')
  assert.equal(checkRevisit(q, [cases[0]!, { ...corroborated, checks: [match(7)] }, cases[2]!]).reason, 'ambiguous')
  assert.equal(checkRevisit(q, [cases[0]!, { ...corroborated, inliers: 49 }, cases[2]!]).reason, 'weak-match')
  assert.equal(checkRevisit(q, [match(0), match(0.4), match(0.8)]).reason, 'disagreement')
  const drift = checkRevisit(q, [match(0), match(0.3), match(0.6)])
  assert.equal(drift.reason, null)
  assert(Math.abs(drift.distanceM - 0.2) < 1e-6)
  assert.equal(checkRevisit(q, [match(0), null, match(0.4)]).reason, 'no-match')
})

const matrix = (x = 0, yaw = 0, scale = 1) => composeYUpTransform({ x, y: 0, z: 0 }, yaw, scale)
test('marker veto requires current rigid transforms, unexpired matching scope and measured evidence', () => {
  const dest = { frame: 'place', projectId: 'p', frameId: 'f', revisionId: 'r' } as const
  const check = { ...dest, epoch: 2, timestampMs: 20000, trackingToPlace: matrix(0.1), evidence }
  const validate = (markerCheck: MarkerCheck) => checkMarker({ ...q, markerCheck }, dest, matrix())
  assert.equal(checkMarker(q, dest, matrix()).agreement, undefined)
  assert(Math.abs(validate(check).agreement!.distanceM - 0.1) < 1e-6)
  assert.equal(validate({ ...check, trackingToPlace: matrix(0.26) }).reason, 'marker-disagreement')
  assert.equal(validate({ ...check, trackingToPlace: matrix(0, 5.1) }).reason, 'marker-disagreement')
  assert.equal(validate({ ...check, trackingToPlace: matrix(0, 0, 2) }).reason, 'marker-frame')
  assert.equal(validate({ ...check, epoch: 1 }).reason, 'marker-stale')
  assert.equal(validate({ ...check, timestampMs: 9000 }).reason, 'marker-stale')
  assert.equal(validate({ ...check, revisionId: 'old' }).reason, 'marker-stale')
  assert.equal(validate({ ...check, frameId: 'old' }).reason, 'marker-stale')
  assert.equal(validate({ ...check, projectId: 'other' }).reason, 'marker-stale')
  for (const patch of [
    { identityFrames: 2 },
    { expectedTagId: null },
    { tagId: 6 },
    { scaleOffFraction: 0.08 },
    { reprojectionRmsPx: 1 },
    { durationMs: undefined },
  ]) {
    assert.equal(validate({ ...check, evidence: { ...evidence, ...patch } as FiducialEvidence }).reason, 'marker-weak')
  }
  const scene = { frame: 'scene', scanId: 's', georefVersion: 3 } as const
  const markerCheck = { ...scene, epoch: 2, timestampMs: 20000, trackingToScene: matrix(), evidence }
  assert.equal(checkMarker({ ...q, markerCheck }, scene, matrix()).reason, null)
  assert.equal(checkMarker({ ...q, markerCheck }, { ...scene, georefVersion: 4 }, matrix()).reason, 'marker-stale')
  assert.equal(checkMarker({ ...q, markerCheck }, scene, undefined).reason, 'marker-frame')
  assert.equal(validate(markerCheck).reason, 'marker-stale')
})

const { VPS_RGBD_PYTHON: python, VPS_RGBD_CASES: queries, SCAN_TAG_TEST_DIR: fixture } = process.env
test(
  'RGB-D cache hits require unchanged content and end when the owner removes the session',
  {
    skip: !fixture || !queries || !python ? 'Set the RGB-D replay fixture paths' : false,
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vps-reuse-'))
    const sessionId = 'sess-test'
    try {
      await cp(join(fixture!, 'sess-desk'), dir, { recursive: true })
      const { query } = JSON.parse(await readFile(queries!, 'utf8'))[1] as { query: Query }
      const scan = { scanId: 'desk', sessionId, placementStale: true, localToWorld: matrix() } as ScanManifest
      const world = { worldId: 'demo' } as WorldProject
      const run = async () => {
        const result = await locateInScan(python!, dir, scan, world, query, new AbortController().signal)
        assert.equal(result.outcome, 'accepted')
        assert('provenance' in result)
        return result.provenance
      }
      const first = await run()
      assert.equal(first.referenceReused, false)
      const warm = await run()
      assert.equal(warm.referenceReused, true)
      assert.equal(warm.fingerprint, first.fingerprint)
      const markerCheck: MarkerCheck = {
        frame: 'scene',
        scanId: scan.scanId,
        georefVersion: 0,
        epoch: query.epoch,
        timestampMs: query.frames.at(-1)!.timestampMs,
        trackingToScene: matrix(),
        evidence,
      }
      // A pooled visual match still cannot verify a scene transform on an unlocated scan.
      const checked = await locateInScan(
        python!,
        dir,
        scan,
        world,
        { ...query, markerCheck },
        new AbortController().signal,
      )
      assert('reason' in checked)
      assert.equal(checked.reason, 'marker-frame')
      await clearRgbdReference('unrelated')
      assert.equal((await run()).referenceReused, true)
      const file = join(dir, 'kf-00000.depth')
      const depth = await readFile(file)
      depth[0] = depth[0]! ^ 1
      await writeFile(file, depth)
      const changed = await run()
      assert.notEqual(changed.fingerprint, first.fingerprint)
      assert.equal(changed.referenceReused, false)
      await clearRgbdReference(sessionId)
      assert.equal((await run()).referenceReused, false)
      await rm(file)
      await assert.rejects(run)
    } finally {
      await clearRgbdReference(sessionId)
      await rm(dir, { recursive: true, force: true })
    }
  },
)
