import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { cameraEarth, workerMatch, evaluate, type QueryFrame } from '../../../server/vps/position.ts'
import { sim3FromColumnMajor } from '../../../server/register/sim3_chain.ts'
import { geodeticToEnu } from '../../../src/world/enu.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import type { Project, ProjectGeoreference } from '../../../src/world/types.ts'

const close = (a: number, b: number) => assert(Math.abs(a - b) < 1e-6, `${a} should equal ${b}`)
const identity = { x: 0, y: 0, z: 0, w: 1 }

test('query helper sends only selected camera fields and refuses a tracking reset or arbitrary units', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vps-query-'))
  try {
    const rows = await Promise.all(
      [0, 1].map(async (i) => {
        const file = 'kf-0000' + i + '.jpg'
        const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: i ? 'red' : 'blue' } })
          .jpeg()
          .toBuffer()
        await writeFile(join(dir, file), jpeg)
        return {
          file,
          epoch: 1,
          arRunId: 'run-a',
          timestamp: 330 * i,
          scaleMode: 'native-metric',
          intrinsics: { width: 32, height: 24, fx: 30, fy: 30, cx: 16, cy: 12 },
          pose: { position: { x: i, y: 0, z: 0 }, rotation: identity },
          address: 'PRIVATE',
        }
      }),
    )
    const run = async () => {
      await writeFile(join(dir, 'keyframes.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n'))
      const script = fileURLToPath(new URL('../../../scripts/vps-query.mjs', import.meta.url))
      return (
        await promisify(execFile)(process.execPath, [script, dir, ...rows.map((r) => r.file)], {
          env: { VPS_PROJECT_ID: 'demo' },
        })
      ).stdout
    }
    const result = await run()
    assert.doesNotMatch(result, /PRIVATE|arRunId|kf-0000/)
    assert.equal(JSON.parse(result).frames[1].timestampMs, 330)
    assert.equal(JSON.parse(result).projectId, 'demo')
    rows[1]!.arRunId = 'run-b'
    await assert.rejects(run, /metric frames/)
    rows[1]!.arRunId = 'run-a'
    rows[1]!.scaleMode = 'responsive-unconfigured'
    await assert.rejects(run, /metric frames/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a fitted CV map scales and rotates camera centres and preserves a rigid tracking transform', () => {
  const fit = sim3FromColumnMajor(composeYUpTransform({ x: 10, y: 3, z: 7 }, 90, 2))!
  const quality = [{ inliers: 50, matches: 70, reprojectionErrorPx: 4 }]
  const poses = [
    {
      frame_ref: { uuid: 'map-1', coord_convention: 'CV' },
      pose: { t: { x: 1, y: 1, z: -2 }, q: { x: 1, y: 0, z: 0, w: 0 } },
    },
  ]
  const a = workerMatch({ poses, quality }, fit, 'map-1')!
  close(a.position.x, 6)
  close(a.position.y, 5)
  close(a.position.z, 5)
  close(a.rotation.y, Math.SQRT1_2)
  close(a.rotation.w, Math.SQRT1_2)
  assert.equal(
    workerMatch(
      { poses: [{ ...poses[0]!, frame_ref: { uuid: 'map-1', coord_convention: 'GL' } }], quality },
      fit,
      'map-1',
    ),
    null,
  )
  assert.equal(workerMatch({ poses, quality }, fit, 'map-2'), null)
  const frames = [0, 1].map((x) => ({
    timestampMs: x * 300,
    devicePose: { position: { x, y: 0, z: 0 }, rotation: identity },
  })) as QueryFrame[]
  const b = { ...a, position: { x: 6, y: 5, z: 4 } }
  const result = evaluate(frames, [a, b])
  assert.equal(result.reason, null)
  close(result.distanceM, 0)
  close(result.trackingToReference[12]!, 6)
  close(result.trackingToReference[14]!, 5)
  close(result.trackingToReference[2]!, -1)
  assert.equal(evaluate(frames, [a, { ...b, rotation: identity }]).reason, 'disagreement')
  assert.equal(evaluate(frames, [a, { ...b, reprojectionErrorPx: 4.01 }]).reason, 'weak-match')
  assert.equal(evaluate(frames, [a, null]).reason, 'no-match')
})

test('a camera receives a GeoPose only for a matching ellipsoid-backed Place frame', () => {
  const georeference: ProjectGeoreference = {
    origin: { lat: 51.5, lng: -0.12, altitudeM: 18, accuracyM: 4 },
    heightDatum: 'ellipsoid',
    bearingDeg: 90,
    bearingAccuracyDeg: 1,
    convention: 2,
    datum: 'WGS84',
    source: 'map-click',
    registeredAt: '2026-11-17T10:00:00.000Z',
    confirmedAt: '2026-11-17T10:00:00.000Z',
    anchorRef: 'gen-a',
  }
  const place = { georeference, spatialFrame: { frameId: 'gen-a' } } as Project
  const camera = { position: { x: 0, y: 2, z: 10 }, rotation: identity }
  const { geopose } = cameraEarth(place, camera)
  assert(geopose)
  const { lat, lon, h } = geopose.position
  const at = geodeticToEnu({ lat: 51.5, lng: -0.12, altitudeM: 18 }, { lat, lng: lon, altitudeM: h })
  close(at.east, 10)
  close(at.north, 0)
  close(at.up, 2)
  close(geopose.quaternion.z, Math.SQRT1_2)
  close(geopose.quaternion.w, Math.SQRT1_2)
  assert.deepEqual(cameraEarth({ ...place, georeference: { ...georeference, anchorRef: 'gen-b' } }, camera), {})
  assert.deepEqual(
    cameraEarth(
      { ...place, georeference: { ...georeference, origin: { ...georeference.origin, altitudeM: null } } },
      camera,
    ),
    {},
  )
})
