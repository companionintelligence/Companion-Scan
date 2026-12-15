/** The 3D files the agent server gives (server/agent_mcp/model_export.ts): what they hold, and what they never do. */
import { assert, assertEquals, assertRejects } from './assert.ts'
import { test } from 'node:test'

import { redactForAssist } from '../../../server/assist/assist_redaction.ts'
import { agentModel, type AgentModelOptions, AgentModelTooLarge } from '../../../server/agent_mcp/model_export.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { FIXTURE_SECRETS, glbJson, scanGlb } from './agent_mcp_glb_fixture.ts'

const SCAN = {
  scanId: 'scan-home', sessionId: 'session-home', filename: 'scan-home.glb', name: 'Home walk', capturedAt: '2026-11-10T18:00:00.000Z',
  localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 20, 1], calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
} as unknown as ScanManifest

function world(editPatches: Array<Partial<EditPatch>> = []): WorldProject {
  return { worldId: 'world-home', name: 'Home', shareSlug: 'home', scans: [SCAN], things: [], thingObservations: [], members: [], jobs: [], editPatches } as unknown as WorldProject
}

const options = (more: Partial<AgentModelOptions> = {}): AgentModelOptions => ({
  photos: false, values: false, redact: async (value) => redactForAssist(value, [], ['1 Fixture Street']), ...more,
})

async function built(more: Partial<AgentModelOptions> = {}, from = world(), placed = true) {
  const { glb, unreadable } = await agentModel(from, [{ scan: SCAN, placed, glb: await scanGlb() }], options(more))
  assertEquals(unreadable, [])
  const json = glbJson(glb)
  const extras = (json.nodes ?? []).flatMap((node) => node.extras ? [node.extras] : [])
  const modes = ((json['meshes'] ?? []) as Array<{ primitives: Array<{ mode?: number; attributes: Record<string, number> }> }>).flatMap((mesh) => mesh.primitives)
  return { glb, json, extras, objects: extras.filter((e) => 'label' in e), primitives: modes, text: JSON.stringify(json) }
}

test('the file holds shapes, labels and kinds, and nothing that says where, what it is worth or what it looked like', async () => {
  const { text, json, objects, primitives } = await built()
  for (const secret of FIXTURE_SECRETS) assert(!text.includes(secret), `${secret} is in the file`)
  for (const key of ['geo', 'description', 'estimatedValue', 'currency', 'thumbnail', 'facts', 'objectId', 'sessionId', 'scanName']) {
    assert(!text.includes(`"${key}`), `${key} is in the file`)
  }
  assertEquals([json['images'], json['textures']], [undefined, undefined], 'no pictures')
  assert(primitives.every((p) => (p.mode ?? 4) === 4 || p.mode === 0), 'surfaces and points only: the walk\'s path and the wireframes are lines')
  assert(primitives.every((p) => !('COLOR_0' in p.attributes) && !('TEXCOORD_0' in p.attributes)), 'no colours from the camera')
  // The person is left out, as from every answer.
  assertEquals(objects.map((o) => [o['label'], o['kind'], o['sizeMeasured']]), [['chair', 'chair', false], ['lamp', 'lamp', true]])
  assert(primitives.some((p) => p.mode === 0), 'the point cloud is kept')
})

test('candidate tags have a position and view count without private evidence or a collider', async () => {
  const candidate = {
    objectId: 'rgbd-fixture', worldPos: { x: 1, y: 2, z: -3 }, label: 'plant', confidence: 0.86,
    evidence: { source: 'grounded-sam2', basis: 'visible-depth',
      observations: [{ file: 'kf-00001.jpg', private: 'crop-secret' }, { file: 'kf-00002.jpg' }, { file: 'kf-00002.jpg' }] },
  }
  const { glb } = await agentModel(world(), [{ scan: { ...SCAN, scaleKind: 'metric' }, placed: false, glb: await scanGlb(),
    tags: { capture: [], candidates: [candidate, { ...candidate, label: 'person', objectId: 'rgbd-person' },
      { ...candidate, objectId: 'rgbd-animal', label: 'animal', evidence: { source: 'megadetector-sam2',
        temporalScope: 'sighting', observations: [{ file: 'kf-00003.jpg', private: 'crop-secret' }] } }],
      summary: { private: 'crop-secret' }, warnings: [] },
  }], options())
  const json = glbJson(glb)
  const plant = json.nodes?.find(n => n.extras?.label === 'plant') as { translation: number[]; extras: unknown; mesh?: number }
  assertEquals(plant.translation, [1,2,-3])
  assertEquals(plant.mesh, undefined)
  assertEquals(plant.extras, { label: 'plant', kind: 'plant', candidate: true, supportingViews: 2 })
  assertEquals(json.nodes?.find(n => n.extras?.label === 'animal')?.extras,
    { label: 'animal', kind: 'animal', candidate: true, temporalScope: 'sighting', supportingViews: 1 })
  assertEquals(json.nodes?.find(n => n.name === 'scan-1')?.extras?.scanUnits, 'm')
  assert(!/crop-secret|kf-000|rgbd-fixture|"person"|observations3D|session-home/.test(JSON.stringify(json)))
})

test('values and pictures are in it only when switched on', async () => {
  const valued = await built({ values: true })
  assertEquals(valued.objects.map((o) => [o['label'], o['estimatedValue'], o['currency']]), [['chair', 450, 'USD'], ['lamp', undefined, undefined]])
  assertEquals(valued.json['images'], undefined)
  const pictured = await built({ photos: true })
  assertEquals((pictured.json['images'] as unknown[]).length, 1)
  assert(pictured.primitives.some((p) => 'COLOR_0' in p.attributes), 'vertex colours')
  assert(!pictured.text.includes('FIXTURE-CROP'), 'a picture keeps no name')
  assert(pictured.objects.every((o) => !('estimatedValue' in o)))
})

test('what a person hid or renamed is as they left it, and a scan stands where the Place puts it only when it is placed there', async () => {
  const at = '2026-11-20T00:00:00.000Z'
  const patch = (patchId: string, targetId: string, change: Partial<EditPatch>) =>
    ({ patchId, scope: 'object' as const, scanId: 'scan-home', targetId, createdAt: at, ...change })
  const edited = await built({}, world([
    patch('p1', 'chair_001', { label: 'armchair by 1 Fixture Street' }),
    patch('p2', 'lamp_003', { visible: false }),
  ]))
  assertEquals(edited.objects.map((o) => [o['label'], o['kind']]), [['armchair by [address]', 'chair']])

  const scanNode = (json: ReturnType<typeof glbJson>) => (json.nodes ?? []).find((n) => n.name === 'scan-1') as { matrix?: number[]; translation?: number[]; extras?: Record<string, unknown> }
  const placed = scanNode((await built()).json)
  assertEquals([placed.translation ?? placed.matrix?.slice(12, 15), placed.extras], [[10, 0, 20], { scan: 'scan-home', frame: 'place' }])
  const unplaced = scanNode((await built({}, world(), false)).json)
  assertEquals([unplaced.translation ?? unplaced.matrix?.slice(12, 15) ?? [0, 0, 0], unplaced.extras], [[0, 0, 0], { scan: 'scan-home', frame: 'scan' }])
})

test('a long name is cut short in the file only once it is redacted, so no part of an address is left (MCP-08)', async () => {
  const rename = (patchId: string, targetId: string, label: string) =>
    ({ patchId, scope: 'object' as const, scanId: 'scan-home', targetId, createdAt: '2026-11-20T00:00:00.000Z', label })
  // The chair's name ends in an address where a cut at 120 characters would split it.
  const { objects, text } = await built({}, world([rename('p1', 'chair_001', `${'x'.repeat(108)} 1 Fixture Street`), rename('p2', 'lamp_003', 'y'.repeat(300))]))
  assert(!text.includes('1 Fix'), 'part of the address is in the file')
  assertEquals(objects.map((o) => (o['label'] as string).slice(-12)), ['xx [address]', `${'y'.repeat(11)}\u2026`])
  assertEquals((objects[1]!['label'] as string).length, 120)
})

test('a file over the size limit leaves the point clouds out, and is refused when that is not enough', async () => {
  const full = (await built()).glb.byteLength
  const trimmed = await built({ maxBytes: full - 1 })
  assert(trimmed.primitives.every((p) => (p.mode ?? 4) !== 0), 'no points')
  assertEquals(trimmed.objects.length, 2)
  assertEquals((trimmed.json['scenes'] as Array<{ extras: Record<string, unknown> }>)[0]!.extras['pointsLeftOut'], true)
  await assertRejects(async () => agentModel(world(), [{ scan: SCAN, placed: true, glb: await scanGlb() }], options({ maxBytes: 100 })), AgentModelTooLarge)
})
