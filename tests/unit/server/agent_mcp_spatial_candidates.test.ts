import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { triangulateSightings } from '../../../src/shared/triangulate-sightings.ts'
import { identityMatrix, composeYUpTransform } from '../../../src/world/geo.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import type { ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import { photoProposals, spatialMap } from '../../../server/agent_mcp/spatial_map.ts'
import { readPhotoCandidates } from '../../../server/agent_mcp/spatial_candidates.ts'
import { chairWalk, writePhotoFixture } from './spatial_candidate_fixture.ts'

test('four views of one chair give one low confidence proposal with exact evidence and a nonzero uncertainty', () => {
  const { frames, tags } = chairWalk()
  const items = triangulateSightings(frames, tags)
  assert.equal(items.length, 1)
  const [chair] = items
  assert.deepEqual(
    chair!.observations.map((o) => o.frameIndex),
    [1, 3, 5, 7],
  )
  assert.ok(Math.abs(chair!.position.y - 0.7) < 0.001)
  assert.ok(Math.abs(chair!.position.z + 3) < 0.001)
  assert.ok(chair!.uncertaintyM > 0.03 && chair!.uncertaintyM < 0.45)
  assert.ok(chair!.reprojectionErrorPx < 1e-8)
  const box = tags[1]!.detections[0]!.bbox
  box[0] += 0.011
  box[2] += 0.011
  const [noisy] = triangulateSightings(frames, tags)
  assert.ok(noisy && noisy.reprojectionErrorPx > 5)
  assert.ok(noisy.uncertaintyM > chair!.uncertaintyM)
})

test('adjacent chairs retain separate identity when detection order alternates. Ambiguous boxes produce no proposals', () => {
  const { frames, tags } = chairWalk([-0.4, 0.4])
  const items = triangulateSightings(frames, tags)
  assert.equal(items.length, 2)
  assert.deepEqual(
    items.map((p) => Math.round(p.position.x * 100)),
    [-40, 40],
  )
  assert.deepEqual(
    items[0]!.observations.map((o) => o.detectionIndex),
    [0, 1, 0, 1],
  )
  assert.deepEqual(
    items[1]!.observations.map((o) => o.detectionIndex),
    [1, 0, 1, 0],
  )
  const ambiguous = chairWalk([-0.02, 0.02])
  assert.deepEqual(triangulateSightings(ambiguous.frames, ambiguous.tags), [])
  const duplicate = chairWalk()
  duplicate.tags[1]!.detections.push(duplicate.tags[1]!.detections[0]!)
  assert.deepEqual(triangulateSightings(duplicate.frames, duplicate.tags), [])
})

test('rotation alone, two viewpoints, short translation, absent calibration, mixed epochs and duplicate indices abstain', () => {
  const { frames, tags } = chairWalk()
  for (const path of [
    [0, 0, 0, 0],
    [-0.5, -0.5, 0.5, 0.5],
    [0, 0.04, 0.08, 0.12],
  ]) {
    const w = chairWalk([0], path)
    if (path[0] === path[3])
      w.frames.forEach((frame, i) => {
        const a = 0.06 * i
        frame.pose.rotation = { x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }
      })
    assert.deepEqual(triangulateSightings(w.frames, w.tags), [])
  }
  assert.deepEqual(triangulateSightings(frames.slice(0, 2), tags), [])
  assert.deepEqual(triangulateSightings([...frames, frames[0]!], tags), [])
  assert.deepEqual(triangulateSightings(frames, [...tags, tags[0]!]), [])
  assert.deepEqual(
    triangulateSightings(
      frames.map((f) => ({ ...f, posed: false })),
      tags,
    ),
    [],
  )
  assert.deepEqual(
    triangulateSightings(
      frames.map((f) => ({ ...f, intrinsics: { ...f.intrinsics, fx: undefined } })),
      tags,
    ),
    [],
  )
  frames[3]!.epoch = 1
  assert.deepEqual(triangulateSightings(frames, tags), [])
})

const scan = {
  scanId: 'walk',
  projectId: 'apt',
  name: 'Sim',
  filename: 'sess-test.glb',
  sessionId: 'sess-test',
  localToWorld: identityMatrix(),
  scaleKind: 'metric',
} as ScanManifest

test('disk reader requires a good registration of the exact retained JPEGs and binds approval id to saved boxes', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'scan-proposals-'))
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  const meta = await writePhotoFixture(dir, scan)
  assert.deepEqual(await readPhotoCandidates(dir, scan, meta), [])
  await fs.writeFile(join(dir, 'session.json'), JSON.stringify({ sessionId: scan.sessionId }))
  const read = () => readPhotoCandidates(dir, scan, meta)
  const legacy = { sessionId: scan.sessionId, owner: { sub: 'owner', email: 'owned@example.invalid' } }
  await fs.writeFile(join(dir, 'session.json'), JSON.stringify(legacy))
  assert.deepEqual(await read(), [])
  await fs.writeFile(
    join(dir, 'session.json'),
    JSON.stringify({ ...legacy, registeredScanId: scan.scanId, glbFilename: scan.filename }),
  )
  const [p] = await read()
  assert.match(p!.id, /^pc-[a-f0-9]{32}$/)
  assert.deepEqual((await read())[0], p)
  assert.equal(p!.scanId, 'walk')
  assert.deepEqual(await readPhotoCandidates(dir, { ...scan, sessionId: 'wrong' }, meta), [])
  meta.frameTags[0]!.detections[0]!.confidence -= 0.01
  assert.notEqual((await read())[0]?.id, p!.id)
  const manifestPath = join(dir, 'colmap-poses.manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, quality: { degenerate: true, status: 'needs-rescan' } }))
  assert.deepEqual(await read(), [])
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  const path = join(dir, 'colmap.poses.json')
  const solved = JSON.parse(await fs.readFile(path, 'utf8'))
  await fs.writeFile(path, JSON.stringify({ ...solved, frames: solved.frames.slice(0, 2) }))
  await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, registeredImages: 2 }))
  assert.deepEqual(await read(), [])
  await fs.writeFile(path, JSON.stringify(solved))
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  await fs.writeFile(join(dir, 'kf-00001.jpg'), 'changed')
  assert.deepEqual(await read(), [])
  await fs.unlink(join(dir, 'kf-00001.jpg'))
  assert.deepEqual(await read(), [])
})

test('a proposal stays out of inventory until approved, then appears once with provenance. Hiding it prevents resurrection', async () => {
  const { frames, tags } = chairWalk()
  const id = 'pc-' + 'a'.repeat(32)
  const [p] = triangulateSightings(frames, tags)
  const input: ScanInput = { scan, meta: {}, photoTags: tags, loadPhotoCandidates: async () => [{ ...p!, scanId: scan.scanId, id }] }
  const world = {
    worldId: 'apt',
    shareSlug: 'apt',
    projectId: 'apt',
    scans: [scan],
    editPatches: [],
    things: [],
    thingObservations: [],
  } as unknown as WorldProject
  const map = () => spatialMap(world, [input], []).frames[0]!
  assert.equal(map().objects.length, 0)
  const [proposal] = await photoProposals('apt', map())
  assert.equal(proposal!.candidate.position.method, 'photo-triangulation')
  assert.equal(proposal!.candidate.position.frame, 'scan')
  assert.equal(proposal!.candidate.position.value.z, -3)
  assert.match(proposal!.candidate.observations[1]!.path, /frame=3&detection=0&revision=[a-f0-9]{32}/)
  const placed = {
    ...scan,
    calibrationStatus: 'verified',
    calibrationMethod: 'two-point-ground',
    localToWorld: composeYUpTransform({ x: 2, y: 1, z: 5 }, 0),
  } as ScanManifest
  const aligned = spatialMap({ ...world, scans: [placed] }, [{ ...input, scan: placed }], []).frames[0]!
  const [alignedProposal] = await photoProposals('apt', aligned)
  assert.equal(alignedProposal!.candidate.position.frame, 'place')
  assert.deepEqual(alignedProposal!.candidate.position.value, { x: 2, y: 1.7, z: 2 })
  const targetId = scan.scanId + ':user-' + id
  const create: EditPatch = {
    scope: 'object',
    patchId: 'approve',
    worldId: 'apt',
    scanId: scan.scanId,
    targetId,
    label: p!.label,
    transform: { position: p!.position },
    create: { kind: 'object', origin: 'user', placedFrom: 'editor-photo' },
    createdAt: '2026-12-14T12:00:00Z',
  }
  world.editPatches.push(create)
  assert.deepEqual(await photoProposals('apt', map()), [])
  const approved = map()
  assert.equal(approved.objects.length, 1)
  const { object, box } = approved.objects[0]!
  assert.equal(box, null)
  assert.equal(object.position.basis, 'user')
  assert.equal(object.position.method, 'photo-triangulation')
  assert.deepEqual(object.position.evidence, [id])
  assert.equal(object.position.confidence, 'low')
  world.editPatches.push({ ...create, patchId: 'moved', create: undefined, transform: { scanPosition: { x: 2, y: 0.7, z: -1 } } })
  assert.equal(map().objects[0]?.object.position.method, 'manual')
  world.editPatches.push({ ...create, patchId: 'hidden', create: undefined, transform: undefined, visible: false })
  assert.equal(map().objects.length, 0)
  assert.deepEqual(await photoProposals('apt', map()), [])
})
