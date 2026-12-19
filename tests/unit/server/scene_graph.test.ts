import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identityMatrix } from '../../../src/world/geo.ts'
import type { WorldProject, ScanManifest } from '../../../src/world/types.ts'
import {
  buildSceneGraph,
  editSceneGraph,
  pruneSceneGraph,
  sceneNeighbors,
  querySceneGraph,
  resolveSceneBinding,
  SceneGraphError,
  type SceneTag,
} from '../../../server/scene_graph/graph.ts'

const scan = (scanId: string, day: number) =>
  ({
    scanId,
    filename: scanId + '.glb',
    capturedAt: '2026-12-0' + day + 'T12:00:00.000Z',
    placementSource: 'place-frame',
    calibrationFrameId: 'frame-1',
    localToWorld: identityMatrix(),
    scaleKind: 'metric',
  }) as ScanManifest

const observation = (objectId: string, label: string, x: number, y = 0, scanId = 'scan-a') => ({
  objectId,
  label,
  scanId,
  scanPosition: { x, y, z: 0 },
  confidence: 0.83,
  derivedBy: 'grounded-sam2',
  thingId: 'injected',
  reviewRequired: false,
  imageBytes: 'never',
  sessionId: 'never',
})

function fixture() {
  const a = scan('scan-a', 1),
    b = scan('scan-b', 2)
  b.localToWorld[12] = 10
  const world = {
    worldId: 'lab',
    projectId: 'project-lab',
    scans: [a, b],
    things: [],
    thingObservations: [],
    editPatches: [],
  } as unknown as WorldProject
  const tags: SceneTag[] = [
    observation('display', 'Monitor', 2, 2),
    observation('table', 'desk', 2, 1),
    observation('screen', 'monitor', 1.3, 2),
    observation('handle', 'handle', 1, 1),
    observation('display', 'monitor', -7, 2, 'scan-b'),
  ]
  function read() {
    return buildSceneGraph(world, tags)
  }
  function apply(patch: unknown) {
    const graph = read()
    world.sceneGraph = editSceneGraph(graph, world.sceneGraph, {
      expectedVersion: graph.version,
      expectedRevision: graph.revision,
      ...(patch as object),
    })
    return read()
  }
  function id(objectId: string, scanId = 'scan-a') {
    return read().nodes.find((n) => n.observations.some((o) => o.objectId === objectId && o.scanId === scanId))!.id
  }
  function confirm(objectId: string, scanId = 'scan-a') {
    const key = id(objectId, scanId)
    apply({ op: 'confirm', id: key })
    return key
  }
  return { a, b, world, tags, read, apply, id, confirm }
}
const error = (status: number) => (e: unknown) => e instanceof SceneGraphError && e.status === status
const dashboard = (id: string) => ({
  op: 'annotate',
  id,
  kind: 'dashboard',
  title: 'Office',
  offset: { x: 0, y: 0.4, z: 0 },
})
const edge = (id: string, to: string, relation = 'on') => ({
  op: 'relate',
  id,
  to,
  relation,
  evidence: 'Checked at desk',
})

test('matching labels and injected GLB identities remain candidates until reviewed', () => {
  const { world, tags, read, apply, id } = fixture()
  const first = read(),
    screen = id('display')
  assert.equal(first.nodes.length, 5)
  assert.equal(first.total, 5)
  assert(first.nodes.every((n) => !n.thingId && n.reviewRequired))
  assert.doesNotMatch(JSON.stringify(first), /injected|never|sessionId/)
  assert.equal(id('display'), screen)
  assert.notEqual(screen, id('display', 'scan-b'))
  assert.throws(() => apply(dashboard(screen)), error(422))
  const label = 'Work monitor'
  const confirmed = apply({ op: 'confirm', id: screen, label })
  assert.equal(querySceneGraph(confirmed, { label: 'work' }).nodes[0]?.id, screen)
  assert.equal(resolveSceneBinding(world.sceneGraph, 'scan-a', 'display')?.thingId, screen)
  const saved = JSON.parse(JSON.stringify(world)) as WorldProject
  assert.deepEqual(buildSceneGraph(saved, tags.slice().reverse()), confirmed)
  assert.equal(querySceneGraph(first, { scanId: 'scan-a', label: 'monitor', limit: 1 }).total, 2)
  assert.equal(first.revision, 0)
})

test('new observations join only by explicit identity and invalidate prior measured relations and state', () => {
  const { confirm, apply, read, id, world, tags } = fixture()
  const display = confirm('display'),
    desk = confirm('table')
  const relation = apply(edge(display, desk)).relations[0]!
  assert.equal(relation.distanceM, 1)
  assert.equal(relation.stale, false)
  assert.equal(relation.category, 'spatial')
  apply(dashboard(display))
  apply({ op: 'state', id: display, key: 'Power', value: 'Off' })
  apply({ op: 'state', id: display, key: 'Power', value: 'On', evidence: 'Front panel' })
  const inspect = () => querySceneGraph(read(), { id: display })
  assert.equal(inspect().nodes[0]?.state.Power, 'On')
  assert.equal(inspect().nodes[0]?.history.length, 2)
  const another = id('display', 'scan-b')
  const current = apply({ op: 'confirm', id: another, thingId: display })
  assert.equal(current.total, 4)
  const node = inspect().nodes[0]!
  assert.equal(node.position.x, 3)
  assert.equal(node.observations.length, 2)
  assert.equal(node.thingId, display)
  assert.equal(node.state.Power, undefined)
  assert(node.history.every((e) => e.stale))
  assert.equal(inspect().relations[0]?.stale, true)
  assert.equal(inspect().relations[0]?.distanceM, null)
  assert.equal(querySceneGraph(current, { relation: 'on' }).nodes.length, 0)
  const overlay = inspect().annotations[0]!
  assert.deepEqual(overlay.position, { x: 3, y: 2.4, z: 0 })
  assert.equal(overlay.stale, false)
  apply({ op: 'state', id: display, key: 'Power', value: 'Standby' })
  const single = buildSceneGraph(
    world,
    tags.filter((t) => t.scanId === 'scan-b'),
  )
  assert.equal(single.nodes[0]?.id, display)
  assert.equal(single.nodes[0]?.state.Power, 'Standby')
  assert.equal(single.relations.length, 0)
  const renewed = apply(edge(display, desk)).relations
  assert.equal(renewed.length, 1)
  assert.equal(renewed[0]?.stale, false)
  assert.equal(renewed[0]?.id, relation.id)
  assert.equal(querySceneGraph(read(), { relation: 'on' }).nodes.length, 2)
  apply({ op: 'remove', id: relation.id })
  assert.equal(read().relations.length, 0)
  apply({ op: 'remove', id: overlay.id })
  assert.equal(read().annotations.length, 0)
  assert.throws(() => apply({ op: 'remove', id: overlay.id }), error(404))
})

test('object and placement edits move overlays, frame replacement disables them, stale editors cannot overwrite', () => {
  const { a, world, apply, confirm, tags, read } = fixture()
  const display = confirm('display'),
    desk = confirm('table')
  apply(edge(display, desk))
  const previous = apply(dashboard(display))
  const version = previous.version
  world.updatedAt = 'later'
  assert.equal(read().version, version)
  tags[0]!.scanPosition = { x: 3, y: 2, z: 0 }
  const moved = read()
  assert.notEqual(moved.version, version)
  assert.equal(moved.relations[0]?.stale, true)
  assert.equal(moved.annotations[0]?.position.x, 3)
  assert.equal(moved.annotations[0]?.stale, false)
  assert.throws(() => apply({ ...dashboard(display), expectedVersion: version }), error(409))
  assert.throws(() => apply({ ...dashboard(display), expectedRevision: 0 }), error(409))
  a.localToWorld[12] = 5
  assert.equal(read().annotations[0]?.position.x, 8)
  world.georefVersion = 2
  assert.equal(read().annotations[0]?.stale, true)
  a.placementStale = true
  assert.throws(() => apply(dashboard(display)), error(409))
  assert.deepEqual(sceneNeighbors(read(), display), [])
})

test('geometry-only rankings respect scan frames and never imply support or functionality', () => {
  const { read, id, a, b, confirm, apply } = fixture()
  const display = id('display')
  const closest = sceneNeighbors(read(), display, 1)[0]!
  assert.equal(closest.id, id('screen'))
  assert.equal(closest.basis, 'centre-distance')
  assert(closest.reviewRequired)
  assert(Math.abs(closest.distanceM - 0.7) < 1e-8)
  assert.equal(read().relations.length, 0)
  b.placementSource = 'grid'
  assert(!sceneNeighbors(read(), display).some((n) => n.id === id('display', 'scan-b')))
  confirm('display')
  const alternate = confirm('display', 'scan-b')
  assert.throws(() => apply(edge(display, alternate, 'near')), error(422))
  assert.equal(apply(dashboard(alternate)).annotations[0]?.stale, false)
  a.scaleKind = 'arbitrary'
  assert.deepEqual(sceneNeighbors(read(), display), [])
  assert.throws(() => apply(dashboard(display)), error(422))
})

test('part hierarchy requires evidence, rejects cycles, and supports directed functional links', () => {
  const { apply, confirm, read } = fixture()
  const part = confirm('handle'),
    main = confirm('table'),
    controller = confirm('screen')
  assert.throws(() => apply(edge(part, part)), error(422))
  assert.throws(() => apply({ ...edge(part, main), evidence: '' }), error(400))
  assert.throws(() => apply(edge(part, main, 'below')), error(422))
  apply(edge(part, main, 'part-of'))
  apply(edge(main, controller, 'part-of'))
  assert.throws(() => apply(edge(controller, part, 'part-of')), error(422))
  assert.throws(() => apply(edge(controller, part, 'inside')), error(422))
  assert.throws(() => apply(edge(part, controller, 'part-of')), error(422))
  apply(edge(controller, part, 'controls'))
  const related = querySceneGraph(read(), { id: part })
  assert.deepEqual(
    related.relations.map((r) => [r.from, r.to, r.category]),
    [
      [part, main, 'part'],
      [controller, part, 'functional'],
    ],
  )
})

test('user Things have their recorded identity, transient and invalid tags cannot become persistent anchors', () => {
  const { world, tags, read, id, apply } = fixture()
  world.things = [{ thingId: 'existing', origin: 'user' }] as WorldProject['things']
  world.thingObservations = [
    { thingId: 'existing', scanId: 'scan-a', targetId: 'scan-a:table:lod' },
  ] as WorldProject['thingObservations']
  assert.equal(id('table'), 'existing')
  apply(dashboard('existing'))
  tags.push({ ...observation('animal', 'animal', 1), temporalScope: 'sighting' })
  const animal = id('animal')
  assert.throws(() => apply({ op: 'confirm', id: animal }), error(422))
  tags.push(observation('bad', 'invalid', NaN), observation('bad2', 'bad', 2, 3, 'deleted'), {
    ...observation('guess', 'guess', 1),
    placement: 'fallback',
  })
  assert.equal(read().nodes.length, 6)
  assert.throws(() => apply({ ...dashboard('existing'), title: '<script>' }), error(400))
  assert.throws(() => apply({ ...dashboard('existing'), offset: { x: 0, y: Infinity, z: 0 } }), error(400))
  assert.throws(() => apply({ op: 'state', id: 'existing', key: '__proto__', value: 'x' }), error(400))
  assert.throws(() => apply({ ...dashboard('existing'), newField: 'reject' }), error(400))
  assert.throws(() => apply({ op: 'confirm', id: 'missing' }), error(404))
})

test('prune removes state and links of lost scans, retaining identities supported by other observations', () => {
  const { confirm, apply, world, id } = fixture()
  const display = confirm('display'),
    desk = confirm('table')
  apply({ op: 'confirm', id: id('display', 'scan-b'), thingId: display })
  apply(dashboard(display))
  apply(dashboard(desk))
  apply({ op: 'state', id: desk, key: 'status', value: 'fixed' })
  apply(edge(display, desk))
  const state = world.sceneGraph!
  const after = pruneSceneGraph(state, new Set(['scan-b']))
  assert.equal(after.bindings.length, 1)
  assert.equal(after.annotations.length, 1)
  assert.equal(after.annotations[0]?.nodeId, display)
  assert.equal(after.events.length, 0)
  assert.equal(after.relations.length, 0)
  assert.equal(after.revision, state.revision + 1)
  assert.equal(pruneSceneGraph(after, new Set(['scan-b'])), after)
  assert.equal(state.annotations.length, 2)
})

test('duplicate GLB identities and unreviewed matcher reruns never silently move a reviewed dashboard', () => {
  const { world, apply, confirm, read, id, tags } = fixture()
  world.things = [{ thingId: 'matched', origin: 'matcher' }] as WorldProject['things']
  world.thingObservations = [
    { thingId: 'matched', scanId: 'scan-a', targetId: 'scan-a:display:lod' },
  ] as WorldProject['thingObservations']
  assert.equal(id('display'), 'matched')
  assert.throws(() => apply(dashboard('matched')), error(422))
  confirm('display')
  apply(dashboard('matched'))
  const old = read().annotations[0]!
  world.thingObservations.push({ ...world.thingObservations[0]!, scanId: 'scan-b', targetId: 'scan-b:display:lod' })
  assert.notEqual(id('display', 'scan-b'), 'matched')
  assert.equal(read().annotations[0]?.position.x, old.position.x)
  tags.push(observation('display', 'Duplicate', 99))
  assert.equal(read().annotations.length, 0)
  assert(!read().nodes.some((n) => n.id === 'matched'))
})

test('a stationary centre can still change orientation or scale and invalidate spatial evidence', () => {
  const { tags, a, confirm, apply, read } = fixture()
  const display = confirm('display'),
    desk = confirm('table')
  tags[0]!.localTransform = identityMatrix()
  const before = apply(edge(display, desk))
  const stretch = identityMatrix()
  stretch[0] = 1.2
  tags[0]!.localTransform = stretch
  const after = read()
  assert.notEqual(after.version, before.version)
  assert.equal(after.relations[0]?.stale, true)
  a.localToWorld[0] = -1
  assert(read().nodes.find((n) => n.id === display)?.stale)
  assert.deepEqual(sceneNeighbors(read(), display), [])
})

test('split restores the linked observation for review and keeps the original anchor, overlay and history', () => {
  const { confirm, apply, read, id, world, tags } = fixture()
  const original = confirm('display')
  const linked = id('display', 'scan-b')
  apply(dashboard(original))
  apply({ op: 'state', id: original, key: 'Power', value: 'On' })
  const together = apply({ op: 'confirm', id: linked, thingId: original })
  const node = together.nodes.find(n => n.id === original)!
  assert.equal(node.observations.filter(o => o.canSplit).length, 1)
  const split = { op: 'split', id: original, scanId: 'scan-b', objectId: 'display' }
  assert.throws(() => apply({ ...split, scanId: 'scan-a' }), error(422))
  assert.throws(() => apply({ ...split, objectId: 'absent' }), error(422))
  assert.throws(() => apply({ ...split, expectedVersion: 'old' }), error(409))
  const separate = apply(split)
  assert.equal(separate.total, together.total + 1)
  assert.equal(separate.annotations[0]!.nodeId, original)
  assert.equal(separate.nodes.find(n => n.id === original)!.state.Power, 'On')
  assert.equal(separate.nodes.find(n => n.id === linked)!.reviewRequired, true)
  assert.deepEqual(buildSceneGraph(JSON.parse(JSON.stringify(world)), tags.slice().reverse()), separate)
  assert.throws(() => apply(split), error(422))
  assert.equal(pruneSceneGraph(world.sceneGraph!, new Set(['scan-a'])).separated?.length, 0)
  const again = apply({ op: 'confirm', id: linked, thingId: original })
  assert.equal(again.total, together.total)
  assert.deepEqual(again.nodes.find(n => n.id === original)!.observations, node.observations)
  assert.deepEqual(world.sceneGraph?.separated, [])
  assert.equal(read().nodes.find(n => n.id === original)!.history[0]!.stale, true)
})

test('splitting an automatic match survives rematching without admitting either candidate as a fact', () => {
  const { world, apply, read, id } = fixture()
  world.things = [{ thingId: 'duplicate', origin: 'matcher' }] as WorldProject['things']
  world.thingObservations = ['scan-a', 'scan-b'].map(scanId =>
    ({ thingId: 'duplicate', scanId, targetId: scanId + ':display:lod' })) as WorldProject['thingObservations']
  assert.equal(id('display'), id('display', 'scan-b'))
  apply({ op: 'split', id: 'duplicate', scanId: 'scan-b', objectId: 'display' })
  world.thingObservations.reverse()
  assert.notEqual(id('display'), id('display', 'scan-b'))
  assert(read().nodes.every(n => n.reviewRequired))
  assert(!world.sceneGraph?.bindings.length)
})
