/**
 * The headset world editor's saves and its following of other editors' patches (src/viewer/xr-world-patches.ts, TAM-7):
 * each save carries the revision the page had drawn when the change was made, an answer that brings another editor's
 * patch draws it, a save someone else's change beat draws their change and says so, and a patch stored elsewhere is
 * read and drawn. No DOM, no WebGL: the page's scene and controllers are covered end to end by
 * tests/mock-xr-world.spec.ts. Two headset inputs, H1 and H2, against a server that refuses as the patches route
 * does, are at the end.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/xr_world_patches.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  HeadsetPatches,
  RECONNECT_MS,
  changedElsewhereCopy,
  type HeadsetPatchHost,
  type HeadsetSave,
} from '../../../src/viewer/xr-world-patches.ts'
import { EVENT } from '../../../src/shared/events.ts'
import { baseRevisionOf, newerConflicts, stampPatchRevision } from '../../../src/world/patch-revision.ts'
import type { EditPatch, WorldProject } from '../../../src/world/types.ts'

const ROOT = resolve(import.meta.dirname, '../../..')

function world(revision: number, patches: Partial<EditPatch>[] = []): WorldProject {
  return {
    worldId: 'world-1',
    shareSlug: 'living-room',
    name: 'Living room',
    things: [],
    editPatches: patches as EditPatch[],
    ...(revision > 0 ? { patchRevision: revision } : {}),
  } as unknown as WorldProject
}

function patch(patchId: string, revision: number, fields: Partial<EditPatch>): EditPatch {
  return { patchId, worldId: 'world-1', scope: 'thing', targetId: 'thing-chair', revision, createdAt: '2026-12-06T00:00:00.000Z', ...fields } as EditPatch
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

class FakeSocket {
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>()
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  emit(type: string, event: { data?: unknown } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

interface Harness {
  patches: HeadsetPatches
  held: { world: WorldProject | null }
  posted: Array<Record<string, unknown>>
  statuses: Array<{ text: string; tone: 'info' | 'error' | undefined }>
  redrawn: WorldProject[]
  loads: number
  sockets: FakeSocket[]
  socketPaths: string[]
  waits: number[]
  pending: Array<() => void>
}

type Answer = Response | Error | ((body: Record<string, unknown>) => Response | Promise<Response>)

/**
 * A page holding `start`, whose server answers each POST with the next of `answers` (a Response, an Error fetch throws,
 * or a function of the body sent) and each read of the world with the next of `reads`.
 */
function harness(start: WorldProject, answers: Answer[], reads: Array<WorldProject | Error> = []): Harness {
  const h: Harness = {
    patches: undefined as unknown as HeadsetPatches,
    held: { world: start },
    posted: [],
    statuses: [],
    redrawn: [],
    loads: 0,
    sockets: [],
    socketPaths: [],
    waits: [],
    pending: [],
  }
  const host: HeadsetPatchHost = {
    world: () => h.held.world,
    post: async (slug, body) => {
      assert.equal(slug, 'living-room')
      const parsed = JSON.parse(body) as Record<string, unknown>
      h.posted.push(parsed)
      const answer = answers.shift()
      if (!answer) throw new Error('no answer left')
      if (answer instanceof Error) throw answer
      return typeof answer === 'function' ? answer(parsed) : answer
    },
    load: async (slug) => {
      assert.equal(slug, 'living-room')
      h.loads += 1
      const read = reads.shift()
      if (!read) throw new Error('no read left')
      if (read instanceof Error) throw read
      return read
    },
    connect: async (path) => {
      h.socketPaths.push(path)
      const socket = new FakeSocket()
      h.sockets.push(socket)
      return socket as unknown as WebSocket
    },
    keep: (kept) => { h.held.world = kept },
    redraw: (drawn) => {
      h.held.world = drawn
      h.redrawn.push(drawn)
    },
    status: (text, tone) => { h.statuses.push({ text, tone }) },
    later: (run, ms) => {
      h.waits.push(ms)
      h.pending.push(run)
    },
  }
  h.patches = new HeadsetPatches(host)
  return h
}

function relabel(label: string, reverted: string[] = [], targetId = 'thing-chair'): HeadsetSave {
  return {
    body: { scope: 'thing', scanId: 'scan-a', targetId, originTargetId: 'scan-a/chair', label },
    revert: () => { reverted.push(label) },
    doneText: `Saved label ${label}.`,
  }
}

function move(x: number, reverted: string[] = [], targetId = 'thing-chair'): HeadsetSave {
  return {
    body: { scope: 'thing', scanId: 'scan-a', targetId, transform: { position: { x, y: 0, z: 0 } } },
    revert: () => { reverted.push(`move ${x}`) },
    doneText: `Saved position.`,
  }
}

const saved = (body: Record<string, unknown>, revision: number, answered: WorldProject): Response =>
  json(200, { ok: true, patch: { ...body, patchId: `own-${revision}`, revision }, revision, world: answered })

// ── the revision every save carries ──────────────────────────────────────────

test('a save carries the revision of the patch log the page holds, as the desktop editor sends it', async () => {
  const h = harness(world(4), [(body) => saved(body, 5, world(5))])
  h.patches.save(relabel('table'))
  await h.patches.idle()
  assert.deepEqual(h.posted, [{
    scope: 'thing', scanId: 'scan-a', targetId: 'thing-chair', originTargetId: 'scan-a/chair', label: 'table', baseRevision: 4,
  }])
  assert.deepEqual(h.statuses, [{ text: 'Saved label table.', tone: undefined }])
  assert.equal(h.held.world?.patchRevision, 5, 'the answered world is held')
  assert.deepEqual(h.redrawn, [], 'a saved change is on screen already: nothing is drawn again')
})

test('a world whose log has no revised patch yet is revision 0', async () => {
  const h = harness(world(0), [(body) => saved(body, 1, world(1))])
  h.patches.save(relabel('table'))
  await h.patches.idle()
  assert.equal(h.posted[0]?.['baseRevision'], 0)
})

test('saves go out one at a time, in order, each against the revision drawn when it was made, moved on by the page\'s own', async () => {
  // Both were made on revision 2. The earlier one's answer is the page's own patch with nothing between, so the save that
  // waited behind it moves on to 3 (advancedBase, src/viewer/edit-bases.ts): the page is not refused for its own change.
  const h = harness(world(2), [(body) => saved(body, 3, world(3)), (body) => saved(body, 4, world(4))])
  h.patches.save(relabel('table'))
  h.patches.save(move(0.5))
  await h.patches.idle()
  assert.deepEqual(h.posted.map((body) => [body['label'] ?? 'move', body['baseRevision']]), [['table', 2], ['move', 3]])
})

// ── a save someone else's change beat ────────────────────────────────────────

test('a 409 naming conflicts draws the world it answered with and says it was changed elsewhere and reloaded', async () => {
  const theirs = patch('elsewhere', 3, { label: 'desk' })
  const now = world(3, [theirs])
  const reverted: string[] = []
  const h = harness(world(2), [json(409, { error: 'Someone else changed this object after you opened it.', conflicts: [theirs], revision: 3, world: now })])
  h.patches.save(relabel('table', reverted))
  await h.patches.idle()
  assert.deepEqual(h.redrawn, [now], 'the world as it is now is drawn')
  assert.deepEqual(reverted, [], 'their value is drawn: nothing is reverted to the value before')
  assert.equal(h.statuses.length, 1)
  assert.equal(h.statuses[0]?.tone, 'error')
  assert.match(h.statuses[0]!.text, /^Not saved: changed elsewhere, reloaded\. /)
  assert.equal(h.statuses[0]!.text, changedElsewhereCopy(['label'], [theirs], 'Someone else changed this object after you opened it.'))
  assert.match(h.statuses[0]!.text, /Someone else renamed it to “desk” first\./)
  assert.equal(h.loads, 0, 'the answer carried the world: it is not read again')
})

test('waiting saves that write a refused field of the same Thing are dropped with it; the others still go', async () => {
  const theirs = patch('elsewhere', 3, { label: 'desk' })
  const reverted: string[] = []
  const ownMove = patch('own-4', 4, { transform: { position: { x: 0.5, y: 0, z: 0 } } })
  const h = harness(world(2), [
    json(409, { conflicts: [theirs], revision: 3, world: world(3, [theirs]) }),
    (body) => saved(body, 4, world(4, [theirs, ownMove])),
    (body) => saved(body, 5, world(5, [theirs, ownMove])),
  ])
  h.patches.save(relabel('table', reverted))
  h.patches.save(relabel('sofa', reverted))
  h.patches.save(move(0.5, reverted))
  h.patches.save(relabel('lamp', reverted, 'thing-lamp'))
  await h.patches.idle()
  // "sofa" was chosen on top of the refused "table": it is not sent. The move of the chair and the lamp's label are,
  // against revision 2, the one they were made on: their label (3) was drawn after them, and lies under the page's own
  // move (4), so nothing moves them on. Neither writes the label, so neither is refused for it.
  assert.deepEqual(h.posted.map((body) => [body['targetId'], body['label'] ?? 'move', body['baseRevision']]), [
    ['thing-chair', 'table', 2],
    ['thing-chair', 'move', 2],
    ['thing-lamp', 'lamp', 2],
  ])
  assert.deepEqual(reverted, [])
})

test('a 409 naming conflicts with no world in it reads the world again', async () => {
  const theirs = patch('elsewhere', 3, { transform: { position: { x: 1, y: 0, z: 0 } } })
  const now = world(3, [theirs])
  const h = harness(world(2), [json(409, { conflicts: [theirs] })], [now])
  h.patches.save(move(0.5))
  await h.patches.idle()
  assert.equal(h.loads, 1)
  assert.deepEqual(h.redrawn, [now])
  assert.match(h.statuses[0]!.text, /changed elsewhere, reloaded\. Someone else moved it first\./)
})

test('when that read fails too, the change is reverted and the person is told', async () => {
  const theirs = patch('elsewhere', 3, { label: 'desk' })
  const reverted: string[] = []
  const h = harness(world(2), [json(409, { conflicts: [theirs] })], [new Error('offline')])
  h.patches.save(relabel('table', reverted))
  h.patches.save(relabel('sofa', reverted))
  await h.patches.idle()
  assert.deepEqual(reverted, ['sofa', 'table'], 'the dropped save first, then the refused one: back to the label before both')
  assert.match(h.statuses.at(-1)!.text, /^Not saved: changed elsewhere, and reading it again failed \(offline\), so the change was reverted\.$/)
  assert.equal(h.posted.length, 1)
})

test('a 409 that names no conflict, any other refusal and a failed request revert the change, as before', async () => {
  const reverted: string[] = []
  const h = harness(world(2), [json(409, { error: 'Undo the later change first.' }), json(403, { error: 'editor role required' }), new TypeError('Failed to fetch')])
  h.patches.save(relabel('table', reverted))
  h.patches.save(relabel('sofa', reverted))
  h.patches.save(relabel('lamp', reverted))
  await h.patches.idle()
  assert.deepEqual(reverted, ['table', 'sofa', 'lamp'])
  assert.deepEqual(h.statuses.map((status) => [status.text, status.tone]), [
    ['Not saved, so the change was reverted: the Scan server answered 409.', 'error'],
    ['Not saved, so the change was reverted: the Scan server answered 403.', 'error'],
    ['Not saved, so the change was reverted: Failed to fetch.', 'error'],
  ])
  assert.deepEqual(h.redrawn, [])
})

test('unsaved names the fields of a Thing that saves not answered yet change', async () => {
  const answers: Array<(response: Response) => void> = []
  const later = (): Promise<Response> => new Promise<Response>((resolve) => { answers.push(resolve) })
  const h = harness(world(2), [later, later])
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([...h.patches.unsaved('thing-chair')], [])
  h.patches.save(relabel('table'))
  h.patches.save(move(0.5))
  assert.deepEqual([...h.patches.unsaved('thing-chair')].sort(), ['label', 'transform'])
  assert.deepEqual([...h.patches.unsaved('thing-lamp')], [])
  await settle()
  answers.shift()!(saved(h.posted[0]!, 3, world(3)))
  await settle()
  assert.deepEqual([...h.patches.unsaved('thing-chair')], ['transform'], 'the answered save no longer counts')
  answers.shift()!(saved(h.posted[1]!, 4, world(4)))
  await h.patches.idle()
  assert.deepEqual([...h.patches.unsaved('thing-chair')], [])
})

// ── other editors' patches ───────────────────────────────────────────────────

const patched = (patchId: string, revision: number, worldId = 'world-1'): { data: string } => ({
  data: JSON.stringify({ type: EVENT.WORLD_PATCHED, worldId, slug: 'living-room', patchId, scanId: 'scan-a', targetId: 'thing-chair', revision }),
})

test('the page follows its own world on /events, and draws a patch another editor stored', async () => {
  const theirs = patch('elsewhere', 3, { label: 'desk' })
  const now = world(3, [theirs])
  const h = harness(world(2), [], [now])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(h.sockets.length, 1)
  h.sockets[0]!.emit('message', patched('elsewhere', 3))
  await h.patches.reloaded()
  assert.equal(h.loads, 1)
  assert.deepEqual(h.redrawn, [now])
  assert.deepEqual(h.statuses, [], 'drawing another editor\'s change does not take over the status line')
})

test('the socket asks for this world only, once however often it is followed', async () => {
  const h = harness(world(2), [])
  h.patches.follow('living-room')
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(h.socketPaths, ['/events?world=living-room'])
})

test('this page\'s own patch, other worlds, other events and unreadable messages are not read again', async () => {
  const h = harness(world(2), [(body) => saved(body, 3, world(3))], [])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  const socket = h.sockets[0]!
  // The server announces the patch before it answers the save: the event waits for the answer, which names it.
  h.patches.save(relabel('table'))
  socket.emit('message', patched('own-3', 3))
  await h.patches.idle()
  socket.emit('message', patched('elsewhere', 9, 'world-2'))
  socket.emit('message', { data: JSON.stringify({ type: EVENT.SCAN_ADDED, filename: 'a.glb' }) })
  socket.emit('message', { data: 'not json' })
  socket.emit('message', patched('own-3', 3))
  await h.patches.reloaded()
  assert.equal(h.loads, 0)
  assert.deepEqual(h.redrawn, [])
})

test('another editor\'s patch heard while a save is out is read once the save is answered', async () => {
  // Stored after this page's save (5 after 4), so the save's answer does not hold it.
  const theirs = patch('elsewhere', 5, { label: 'desk' })
  const after = world(5, [theirs])
  const h = harness(world(2), [(body) => saved(body, 4, world(4))], [after])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  h.patches.save(move(0.5))
  h.sockets[0]!.emit('message', patched('elsewhere', 5))
  assert.equal(h.loads, 0, 'not while the save is out')
  await h.patches.idle()
  await h.patches.reloaded()
  assert.equal(h.loads, 1)
  assert.deepEqual(h.redrawn, [after])
})

test('another editor\'s patch a save\'s answer brings is drawn from it, and its event is not read again', async () => {
  const theirs = patch('elsewhere', 3, { label: 'desk' })
  const answered = world(4, [theirs])
  const h = harness(world(2), [(body) => saved(body, 4, answered)], [])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  h.patches.save(move(0.5))
  h.sockets[0]!.emit('message', patched('elsewhere', 3))
  await h.patches.idle()
  await h.patches.reloaded()
  assert.deepEqual(h.redrawn, [answered], 'drawn, not only kept')
  assert.equal(h.loads, 0, 'the answer held it')
  assert.equal(h.patches.revision(), 4)
})

test('a grip begun before another editor\'s move was drawn is sent against the revision drawn when it began', async () => {
  // xr-world.ts leaves the gripped marker where the hand has it while other patches are drawn: the person never saw theirs.
  const theirs = patch('elsewhere', 3, { transform: { position: { x: 1, y: 0, z: 0 } } })
  const h = harness(world(2), [json(409, { conflicts: [theirs], revision: 3, world: world(3, [theirs]) })], [world(3, [theirs])])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  const begun = h.patches.revision()
  h.sockets[0]!.emit('message', patched('elsewhere', 3))
  await h.patches.reloaded()
  assert.equal(h.patches.revision(), 3, 'drawn while the grip is held')
  h.patches.save({ ...move(0.5), base: begun })
  await h.patches.idle()
  assert.equal(h.posted[0]?.['baseRevision'], 2)
  assert.match(h.statuses.at(-1)!.text, /changed elsewhere, reloaded\. Someone else moved it first\./)
})

test('a grip begun before the page\'s own save was answered moves on past it', async () => {
  const h = harness(world(2), [(body) => saved(body, 3, world(3)), (body) => saved(body, 4, world(4))])
  h.patches.save(move(0.5))
  const begun = h.patches.revision()
  await h.patches.idle()
  h.patches.save({ ...move(0.8), base: begun })
  await h.patches.idle()
  assert.deepEqual(h.posted.map((body) => body['baseRevision']), [2, 3], 'the page\'s own move lies between, and nothing else')
  assert.deepEqual(h.statuses.map((status) => status.text), ['Saved position.', 'Saved position.'])
})

test('a read that comes back older than the world a save was answered with is read again, not drawn', async () => {
  const older = world(3)
  const newer = world(5)
  const h = harness(world(4), [], [older, newer])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  h.sockets[0]!.emit('message', patched('elsewhere', 5))
  await h.patches.reloaded()
  assert.equal(h.loads, 2)
  assert.deepEqual(h.redrawn, [newer])
})

test('a closed socket opens again, waiting longer each time up to a limit; one that opens reads the world once', async () => {
  const h = harness(world(2), [], [world(2)])
  h.patches.follow('living-room')
  await new Promise((resolve) => setImmediate(resolve))
  h.sockets[0]!.emit('open')
  assert.equal(h.loads, 0, 'the first open reads nothing: the page has just read the world')
  for (let i = 0; i < 6; i++) {
    h.sockets.at(-1)!.emit('close')
    h.pending.shift()!()
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.deepEqual(h.waits, [3_000, 6_000, 12_000, 24_000, 30_000, 30_000])
  assert.equal(RECONNECT_MS.longest, 30_000)
  h.sockets.at(-1)!.emit('open')
  await h.patches.reloaded()
  assert.equal(h.loads, 1, 'patches stored while the socket was closed were not heard: the world is read once')
  h.sockets.at(-1)!.emit('close')
  assert.equal(h.waits.at(-1), 3_000, 'a socket that opened starts the waits over')
})

// ── the page uses it ─────────────────────────────────────────────────────────

test('the headset page saves through HeadsetPatches and follows its world', () => {
  const source = readFileSync(resolve(ROOT, 'src/viewer/xr-world.ts'), 'utf8')
  assert.match(source, /this\.patches\.save\(\{ body, revert, doneText, base \}\)/)
  // A grip is made on the world drawn when it began (HeadsetSave.base): a redraw while it is held leaves its marker.
  // Both ways of taking hold (a select, and a grip) stamp the grab with the revision it began on.
  assert.equal(source.match(/this\.grab = \{ hand, marker, via: '(?:select|grip)',[^\n]*base: this\.patches\.revision\(\) \}/g)?.length, 2)
  assert.match(source, /`Saved position of \$\{marker\.label\}\.`,\n\s+base,\n\s+\)/)
  assert.match(source, /if \(!unsaved\.has\('transform'\) && this\.grab\?\.marker !== marker\) this\.placeMarker/)
  assert.match(source, /this\.patches\.follow\(world\.shareSlug\)/)
  assert.match(source, /this\.patches\.unsaved\(thing\.thingId\)/)
  assert.doesNotMatch(source, /saveQueue/, 'the page keeps no queue of its own beside it')
})

// ── two headset inputs, against a server that refuses as the patches route does ────────────────────

/** POST /worlds/:slug/patches as far as the revision check goes (server/main.ts): patchIds p1, p2, ... */
function makeServer() {
  const held = world(0)
  let n = 0
  const store = (body: Record<string, unknown>): { status: number; reply: unknown } => {
    const base = baseRevisionOf(body, null)
    const incoming = body as unknown as EditPatch
    if (typeof base === 'number') {
      const conflicts = newerConflicts(held.editPatches, incoming, base)
      if (conflicts.length > 0) return { status: 409, reply: { error: 'Changed elsewhere.', conflicts, revision: 0, world: structuredClone(held) } }
    }
    const { baseRevision: _sent, ...rest } = body
    const stored = { ...rest, patchId: `p${++n}`, worldId: 'world-1', createdAt: '2026-12-06T00:00:00.000Z' } as EditPatch
    stampPatchRevision(held, stored)
    held.editPatches.push(stored)
    return { status: 200, reply: { ok: true, patch: stored, world: structuredClone(held) } }
  }
  return { world: held, store }
}

/** A page with sign-in on, opened from the world's link: /events is session-guarded, so its socket is refused. */
function page(server: ReturnType<typeof makeServer>, beforeFirstPost?: () => void) {
  const held = { world: structuredClone(server.world) as WorldProject | null }
  const statuses: string[] = []
  const redrawn: WorldProject[] = []
  /** What saves not answered yet change on the chair, at each redraw: xr-world.ts keeps them on top. */
  const unsavedAtRedraw: string[][] = []
  const posted: Array<Record<string, unknown>> = []
  let patches!: HeadsetPatches
  const host: HeadsetPatchHost = {
    world: () => held.world,
    post: async (_slug, text) => {
      if (posted.length === 0) beforeFirstPost?.()
      const body = JSON.parse(text) as Record<string, unknown>
      posted.push(body)
      const { status, reply } = server.store(body)
      return json(status, reply)
    },
    load: async () => structuredClone(server.world),
    connect: async () => { throw new Error('401') },
    keep: (kept) => { held.world = kept },
    redraw: (drawn) => {
      held.world = drawn
      redrawn.push(drawn)
      unsavedAtRedraw.push([...patches.unsaved('thing-chair')])
    },
    status: (text) => { statuses.push(text) },
    later: () => {},
  }
  patches = new HeadsetPatches(host)
  patches.follow('living-room')
  return { patches, statuses, redrawn, unsavedAtRedraw, posted }
}

const chairOf = (server: ReturnType<typeof makeServer>) =>
  server.world.editPatches.filter((stored) => stored.targetId === 'thing-chair' && stored.transform).at(-1)?.transform

const chairMove = (x: number): HeadsetSave => ({
  body: { scope: 'thing', targetId: 'thing-chair', transform: { position: { x, y: 0, z: x } } },
  revert: () => {},
  doneText: 'Saved move.',
})

const tableLabel = (label: string): HeadsetSave => ({
  body: { scope: 'thing', targetId: 'thing-table', label },
  revert: () => {},
  doneText: `Saved label ${label}.`,
})

test('baseline: a move made on a page that has not drawn another editor\'s move of the Thing is refused', async () => {
  const server = makeServer()
  const p = page(server)
  server.store(chairMove(1).body) // B, R1
  p.patches.save(chairMove(9))
  await p.patches.idle()
  assert.deepEqual(chairOf(server), { position: { x: 1, y: 0, z: 1 } })
  assert.match(p.statuses.at(-1)!, /changed elsewhere/)
})

test('H1: the answer to a save of another Thing draws another editor\'s move it brings, before the headset moves that Thing', async () => {
  const server = makeServer()
  const p = page(server)
  server.store(chairMove(1).body) // B, R1: no event reaches the page
  p.patches.save(tableLabel('desk')) // R2
  await p.patches.idle()
  assert.deepEqual(p.statuses, ['Saved label desk.'])
  assert.equal(p.redrawn.length, 1, 'the answer is drawn, not only kept')
  assert.ok(p.redrawn[0]!.editPatches.some((stored) => stored.patchId === 'p1'), 'and B\'s move is in what is drawn')
  assert.equal(p.patches.revision(), 2, 'a change made next is made on a world that shows B\'s move')
})

test('H2: a move made before another editor\'s move was drawn, waiting behind another save, is refused', async () => {
  const server = makeServer()
  // B's move lands while the headset's table save is out, and the headset's move of the chair waits behind it.
  const p = page(server, () => { server.store(chairMove(1).body) })
  p.patches.save(tableLabel('desk'))
  p.patches.save(chairMove(9))
  await p.patches.idle()
  assert.deepEqual(chairOf(server), { position: { x: 1, y: 0, z: 1 } }, 'B\'s move is kept')
  assert.deepEqual(p.posted.map((body) => [body['targetId'], body['baseRevision']]), [['thing-table', 0], ['thing-chair', 0]],
    'the move is sent against the revision it was made on: the table\'s answer (R2) does not move it past B\'s move (R1)')
  assert.equal(p.statuses[0], 'Saved label desk.')
  assert.match(p.statuses[1]!, /^Not saved: changed elsewhere, reloaded\. Someone else moved it first\./)
  assert.equal(p.redrawn.length, 2, 'the table\'s answer, which brought B\'s move, and the refusal')
  assert.deepEqual(p.unsavedAtRedraw[0], ['transform'], 'the waiting move stayed on top of the first redraw')
})
