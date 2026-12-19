import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Document, Primitive } from '@gltf-transform/core'
import { identityMatrix } from '../../../src/world/geo.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { collectSceneTags, projectSceneGraph } from '../../../server/scene_graph/integration.ts'
import { readScanTags, type ScanTags } from '../../../server/scan_tags.ts'
import { splatMaskLinks } from '../../../server/splat/splat_mask_match.ts'
import { composeWorldExport, readScanGlb } from '../../../server/world_export.ts'

const scan = { scanId: 'scan-1', sessionId: 'sess-1', filename: 'desk.glb', name: 'Desk',
  scaleKind: 'metric', localToWorld: identityMatrix(), placementSource: 'place-frame' } as ScanManifest
const ids = { scanId: scan.scanId, sessionId: scan.sessionId }
const headOn = { x: 0, y: 0, z: 0, w: 1 }
const sideOn = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }
const depthCentre = { x: 0.225, y: 0.5, z: -1.8 }
const boxCentre = { ...depthCentre, x: 0 }
const cells = Array.from({length: 16}, (_, i) => [4, 8 + i % 4, -38 + Math.floor(i / 4), 2])

async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'splat-mask-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const base = join(folder, 'desk')
  const rows = [0, 1].map(i => ({
    file: 'kf-0000' + i + '.jpg', epoch: 1, scaleMode: 'native-metric', arRunId: 'walk.1',
    pose: { position: { x: 0.14 * i, y: 0, z: 0 }, rotation: headOn },
    intrinsics: { fx: 60, fy: 60, cx: 32, cy: 32 }, imageSha256: String(i).repeat(64), depthSha256: 'a'.repeat(64),
  }))
  const write = (suffix: string, value: unknown) => writeFile(base + suffix, JSON.stringify(value))
  await write('.glb', {})
  await write('.json', { ...ids, frameEpochs: { mixedEpochs: false, baseEpoch: 1, currentEpoch: 1 } })
  await write('.splat.ply', {})
  await write('.splat-train.manifest.json', { status: 'ok', ...ids, tool: 'brush', poseFrame: 'capture' })
  await write('.splat-detect.manifest.json', { status: 'ok', ...ids, input: 'splat' })
  await write('.interactions.json', { objects: [{ label: 'chair', position: boxCentre,
    scale: { x: 0.25, y: 0.3, z: 0.5 }, rotation: sideOn, frames: [{ score: 0.91 }, { score: 0.89 }] }] })
  async function read() {
    const lines = rows.map(row => JSON.stringify(row))
    await writeFile(join(folder, 'keyframes.jsonl'), lines.join('\n'))
    const frames = rows.slice(0, 2).map((row, i) => ({
      file: row.file, sha256: row.imageSha256, recordSha256: createHash('sha256').update(lines[i]).digest('hex'),
      depthSha256: row.depthSha256, epoch: row.epoch, width: 64, height: 64, depthSource: 'sensor-reprojected',
      instances: [{ label: 'chair', review: [], detectorScore: 0.84, depthCoverage: 0.9, depthSamples: 60,
        areaPx: 100, bboxPx: [5,5,14,14], maskPng: 'dGVzdA==' }],
    }))
    await writeFile(join(folder, 'grounded-sam2.json'), JSON.stringify({
      ...ids, engine: 'grounded-sam2', models: {}, frames,
      objects: [{ label: 'chair', confidence: 0.84, worldPos: depthCentre, visibleSizeM: { x: 0, y: 0.25, z: 0.22 },
        cells5cm: cells, views: Object.fromEntries(frames.map(f => [f.file, 0])) }],
    }))
    return readScanTags(base, scan, folder)
  }
  return { read, rows, write }
}

async function exported(tags: ScanTags, protectId?: string) {
  const doc = new Document()
  const p = doc.createAccessor().setBuffer(doc.createBuffer()).setType('VEC3')
    .setArray(new Float32Array([0.225, 0.425, -1.875, 0, 0.5, -1.8]))
  const cloud = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', p)
  doc.createScene('scan').addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(cloud)))
  const world = {
    worldId: 'w', name: 'Lab', scans: [scan], things: [], thingObservations: [], editPatches: [],
    ...(protectId ? { sceneGraph: { revision: 1, events: [], relations: [], annotations: [],
      bindings: [{ ...ids, objectId: protectId, thingId: 'thing-manual', label: 'Desk chair', revision: 1 }] } } : {}),
  } as unknown as WorldProject
  const { bytes } = await composeWorldExport(world, new Map([[scan.scanId, doc]]),
    { onlyScanId: scan.scanId, tags: new Map([[scan.scanId, tags]]) })
  const loaded = await readScanGlb(bytes)
  const scene = projectSceneGraph(world, collectSceneTags(loaded, world))
  const nodes = loaded.getRoot().listNodes().map(n => n.getExtras()).filter(e => e.label)
  return { nodes, scene, loaded }
}

test('a repeated visible surface and an offset, rotated splat box become one reviewable object without growing the mask', async t => {
  const tags = await (await fixture(t)).read()
  const original = structuredClone(tags)
  const { nodes, scene, loaded } = await exported(tags)
  assert.equal(nodes.length, 1)
  assert.equal(scene.nodes.length, 1)
  assert.equal(scene.nodes[0].reviewRequired, true)
  assert.equal(nodes[0].objectId, tags.candidates[0].objectId)
  assert.deepEqual(nodes[0].worldPos, depthCentre)
  assert.equal(nodes[0].confidence, 0.84)
  assert.doesNotMatch(JSON.stringify(nodes), /maskPng|dGVzdA==/)
  const observations = nodes[0].observations3D as Array<Record<string, unknown>>
  assert.equal(observations[0].viewCount, 2)
  assert.equal(observations[1].sourceObjectId, tags.candidates[1].objectId)
  assert.equal(observations[1].confidence, 0.91)
  assert.deepEqual(observations[1].association, {
    basis: 'mask-cells-5cm', maskId: tags.candidates[0].objectId, insideCells: 16, supportedCells: 16,
  })
  const pointCloud = loaded.getRoot().listNodes().find(n => n.getName() === 'point-cloud')!
  assert.deepEqual(Array.from(pointCloud.getMesh()!.listPrimitives()[0].getAttribute('_SCAN_TAG')!.getArray()!), [1, 0])
  assert.deepEqual(tags, original)
  const reviewed = await exported(tags, tags.candidates[1].objectId)
  assert.equal(reviewed.nodes.length, 2)
  assert(reviewed.scene.nodes.some(n => n.id === 'thing-manual' && n.label === 'Desk chair'))
})

test('orientation, independently seen cells, plausible dimensions and distinct instances veto bad matches', async t => {
  const original = await (await fixture(t)).read()
  for (const change of [
    (m, b) => { b.rotation = headOn },
    (m, b) => { b.size = { x: 10, y: 10, z: 10 } },
    (m, b) => { b.label = 'desk' },
    (m, b) => { b.worldPos = depthCentre; m.cells5cm = cells.map(([x, y, z]) => [x, y, z, 1]) },
    (m, b) => { b.worldPos = depthCentre; m.cells5cm = Array(16).fill(cells[0]) },
    (m, b) => { b.worldPos = depthCentre; m.cells5cm = cells.slice(0, 5) },
    (m, b) => { b.worldPos = depthCentre; m.cells5cm = undefined },
    (m, b) => { b.worldPos = depthCentre; m.cells5cm = cells.map(([x, y, z]) => [x, y, z, 3]) },
  ] as Array<(m: ScanTags['candidates'][number], b: ScanTags['candidates'][number]) => void>) {
    const tags = structuredClone(original)
    change(tags.candidates[0], tags.candidates[1])
    assert.equal((await exported(tags)).nodes.length, 2)
  }
  const [mask, box] = original.candidates
  const secondBox = { ...box, worldPos: { ...box.worldPos, x: 0.05 }, objectId: 'second-box' }
  const otherMask = { ...mask, objectId: 'second-mask', worldPos: { ...depthCentre, x: -0.225 },
    cells5cm: cells.map(([,y,z]) => [-5, y, z, 2]) }
  for (const candidates of [[mask, box, secondBox], [mask, secondBox, box], [mask, otherMask, box], [otherMask, mask, box]]) {
    assert.equal((await exported({ ...original, candidates })).nodes.length, 3)
  }
})

test('joining requires an explicit capture frame and distinct photos in one metric tracking run', async t => {
  const { read, rows, write } = await fixture(t)
  const separate = async () => assert.equal((await exported(await read())).nodes.length, 2)
  const second = structuredClone(rows[1])
  for (const patch of [
    { imageSha256: rows[0].imageSha256 }, { pose: rows[0].pose }, { epoch: 2 }, { arRunId: 'other' },
    { scaleMode: 'absolute-ready' }, { intrinsics: { ...second.intrinsics, fx: 0 } },
  ]) {
    rows[1] = { ...second, ...patch }
    await separate()
  }
  rows[1] = second
  rows.push({ ...second, file: 'kf-00002.jpg', epoch: 2 })
  await separate()
  rows.pop()
  await write('.splat-train.manifest.json', { status: 'ok', poseFrame: 'capture' })
  await separate()
  await write('.splat-train.manifest.json', { status: 'ok', poseFrame: 'capture', ...ids, otherEpochFrames: 2 })
  await separate()
  await write('.splat-detect.manifest.json', { status: 'ok', input: 'splat', ...ids, scanId: 'other' })
  const mismatch = await read()
  assert.equal(mismatch.candidates.length, 1)
  assert.match(mismatch.warnings[0], /another scan/)
})

test('a nearby capture marker vetoes uncertain ownership and retains the user label', async t => {
  const tags = await (await fixture(t)).read()
  tags.capture.push({
    objectId: 'captured-chair', label: 'My reading chair', aiLabel: 'chair', worldPos: boxCentre,
    labelSource: 'user', confidence: 1,
  })
  const { nodes } = await exported(tags)
  assert.equal(nodes.length, 3)
  assert(nodes.every(n => (n.observations3D as unknown[] | undefined)?.length !== 2))
  const chair = nodes.find(n => n.objectId === 'captured-chair')
  assert.equal(chair?.label, 'My reading chair')
  assert.equal(chair?.reviewedByUser, true)
})

test('oven surface cells at the half-voxel boundary survive an equivalent yaw and axis swap', async t => {
  const tags = await (await fixture(t)).read()
  const [mask, box] = tags.candidates
  box.label = mask.label = 'oven'
  // The simulated kitchen oven ends at z=0.65. Its front-face samples
  // quantize to z=0.675. All 48 cells are exactly half a cell outside.
  box.worldPos = { x: 3.96, y: 0.47, z: 0.625 }
  mask.worldPos = { x: 4.15, y: 0.45, z: 0.65 }
  mask.size = { x: 0.2, y: 0.6, z: 0 }
  mask.cells5cm = Array.from({ length: 48 }, (_, i) => [81 + i % 4, 3 + Math.floor(i / 4), 13, 2])
  const depth = 0.65 - 0.60
  const quarterTurn = { x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }
  for (const swapped of [false, true]) {
    box.rotation = swapped ? quarterTurn : headOn
    box.size = { x: swapped ? depth : 0.66, y: 0.74, z: swapped ? 0.66 : depth }
    const link = splatMaskLinks(tags.candidates).get(box.objectId)
    assert.deepEqual(link, { maskId: mask.objectId, insideCells: 48, supportedCells: 48 })
  }
  // A huge origin along X must not turn a genuine gap along Z into a hit.
  const shift = 1e12
  for (const cell of mask.cells5cm) cell[0] += shift * 20
  mask.worldPos.x += shift
  box.worldPos.x += shift
  box.worldPos.z -= 0.001
  assert.equal(splatMaskLinks(tags.candidates).size, 0)
})

test('a thin door at the same 5 cm cells as the oven cannot claim its box', async t => {
  const [mask, box] = (await (await fixture(t)).read()).candidates
  box.label = mask.label = 'oven door'
  box.worldPos = { x: 3.96, y: 0.47, z: 0.625 }
  box.size = { x: 0.05, y: 0.74, z: 0.66 }
  box.rotation = sideOn
  mask.worldPos = { x: 3.95643, y: 0.45812, z: 0.67318 }
  mask.size = { x: 0.53761, y: 0.46365, z: 0.01466 }
  mask.cells5cm = Array.from({ length: 80 }, (_, i) => [74 + i % 10, 5 + Math.floor(i / 10), 13, 2])
  // The visible extent starts at z=0.66585 while the oven ends at 0.65.
  assert.equal(splatMaskLinks([mask, box]).size, 0)
  // The door's own 3 cm box overlaps the same unrounded measurements.
  box.worldPos.z = 0.665
  box.size = { x: 0.03, y: 0.48, z: 0.56 }
  assert.equal(splatMaskLinks([mask, box]).size, 1)
})

test('parallel panels in one voxel layer link to distinct boxes while shared cells stay unassigned', async t => {
  const tags = await (await fixture(t)).read()
  const [mask, box] = tags.candidates
  box.label = mask.label = 'panel'
  mask.worldPos = { x: 3.95, y: 0.45, z: 0.656 }
  mask.size = { x: 0.49, y: 0.39, z: 0.006 }
  mask.cells5cm = Array.from({ length: 80 }, (_, i) => [74 + i % 10, 5 + Math.floor(i / 10), 13, 2])
  box.worldPos = { ...mask.worldPos }
  box.size = { x: 0.016, y: 0.48, z: 0.56 }
  box.rotation = sideOn
  const rear = { ...mask, objectId: 'rear-mask', worldPos: { ...mask.worldPos, z: 0.693 } }
  const other = { ...box, objectId: 'rear-box', worldPos: { ...rear.worldPos } }
  for (const candidates of [[mask, rear, box, other], [rear, mask, other, box]]) {
    const links = splatMaskLinks(candidates)
    assert.equal(links.get(box.objectId)?.maskId, mask.objectId)
    assert.equal(links.get(other.objectId)?.maskId, rear.objectId)
    const { nodes, loaded } = await exported({ ...tags, candidates })
    assert.equal(nodes.length, 2)
    const cloud = loaded.getRoot().listNodes().find(n => n.getName() === 'point-cloud')!
    assert.equal(cloud.getMesh()!.listPrimitives()[0].getAttribute('_SCAN_TAG'), null)
  }
  // An unverified contender or a sub-centimetre gap must still veto the join.
  assert.equal(splatMaskLinks([mask, { ...rear, canLinkMask: false }, box]).size, 0)
  assert.equal(splatMaskLinks([mask, box, { ...other, worldPos: { ...other.worldPos, z: 0.672 } }]).size, 0)
})
