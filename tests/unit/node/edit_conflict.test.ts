/**
 * A save refused because someone else changed the same field of the same object first (TAM-7): the editor draws their
 * value, drops its own so that no later save sends it again, and says whose change won. The pieces are
 * src/viewer/edit-conflict.ts, PendingObjectFields.drop (src/viewer/object-edits.ts), PendingSaves' 'conflict'
 * (src/viewer/editor.ts) and conflictingFields (src/world/patch-revision.ts); the 409 branch of postEditPatch and
 * takeEditRefusal in src/viewer/viewer.ts put them together. viewer.ts touches the DOM when it loads, so the sequence
 * the W3 review found is replayed here with the real classes, an editor that takes the same steps, and a server that
 * answers as the patches route does (newerConflicts, stampPatchRevision); tag_crud_wiring.test.ts pins the viewer.ts
 * lines of each step, and the Edit panel's conflict line is run from viewer.ts's own source below.
 *
 * What the editor has drawn, and the revision each save is made against, are EditBases' (src/viewer/edit-bases.ts),
 * used here as viewer.ts uses it: every world the editor takes draws the scans of the patches it has not drawn
 * (drawTakenWorld), the world-patched event reads the world only for a patch not drawn, and a staged edit is sent against
 * the revision drawn when it was staged. Three inputs that lost an edit (1 to 3) are replayed below.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/edit_conflict.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advancedBase, EditBases } from '../../../src/viewer/edit-bases.ts'
import { conflictCopy, CONFLICT_ADVICE, readRefusalReply } from '../../../src/viewer/edit-conflict.ts'
import { isEditConflictError, PendingSaves, type EditSaveState } from '../../../src/viewer/editor.ts'
import { isEmptyObjectFields, objectFieldsBody, PendingObjectFields, type ObjectFieldsPatch } from '../../../src/viewer/object-edits.ts'
import { conflictingFields, currentPatchRevision, newerConflicts, stampPatchRevision } from '../../../src/world/patch-revision.ts'
import type { EditPatch } from '../../../src/world/types.ts'

const SCAN = 'scan-a'
const TARGET = `${SCAN}:3f2b8c1e-9d4a-4e6b-8c2f-1a5d7e9b0c34:lod`
const KEY = `fields:${TARGET}`
const SERVER_SENTENCE = 'Someone else changed this object after you opened it. Their change is shown; make yours again if it still stands.'
/** The review's chair and table, in two scans, with the labels their scans give them. */
const CHAIR = `${SCAN}:6a1f0c2d-7b3e-4d5a-9e8f-0b1c2d3e4f50:lod`
const SCAN_B = 'scan-b'
const TABLE = `${SCAN_B}:9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d:lod`
const SCAN_LABELS: Record<string, string> = { [CHAIR]: 'chair', [TABLE]: 'table' }
const OBJECTS = [TARGET, CHAIR, TABLE]
const scanOf = (target: string): string => target.split(':')[0]!

interface World {
  patchRevision?: number
  editPatches: EditPatch[]
}

type Body = Partial<EditPatch> & { targetId: string; scope: EditPatch['scope'] } & ObjectFieldsPatch

/** POST /worlds/:slug/patches as far as a conflict goes (server/main.ts): refused with the newer patches and the world. */
class PatchesRoute {
  readonly world: World = { editPatches: [] }
  private failing: number | null = null

  /** The next post is answered with `status` (a 5xx: the server or the network failed) and stores nothing. */
  failNext(status: number): void {
    this.failing = status
  }

  post(body: Body & { baseRevision?: number }): { status: number; text: string } {
    if (this.failing !== null) {
      const status = this.failing
      this.failing = null
      return { status, text: '' }
    }
    const { baseRevision, ...fields } = body
    const patch = { ...fields, patchId: `p-${this.world.editPatches.length + 1}`, worldId: 'w', scanId: fields.scanId ?? SCAN, createdAt: '' } as EditPatch
    if (baseRevision !== undefined) {
      const conflicts = newerConflicts(this.world.editPatches, patch, baseRevision)
      if (conflicts.length > 0) {
        return { status: 409, text: JSON.stringify({ error: SERVER_SENTENCE, conflicts, revision: currentPatchRevision(this.world), world: this.world }) }
      }
    }
    stampPatchRevision(this.world, patch)
    this.world.editPatches.push(patch)
    return { status: 200, text: JSON.stringify({ ok: true, patch, world: this.world }) }
  }

  /** The value the log resolves `field` of `target` to: the newest patch that set it. */
  value(field: 'label' | 'notes', target = TARGET): unknown {
    return this.world.editPatches.filter((patch) => patch.targetId === target && patch[field] !== undefined).at(-1)?.[field]
  }
}

/**
 * One person's editor, taking the steps viewer.ts takes: saveObjectFields, postObjectFields and postEditPatch for a save,
 * drawTakenWorld for every world it takes, redrawPatchedScans and reapplyObjectFields for what each object shows, and the
 * world-patched handler and takeRemotePatches for another editor's event.
 */
class Editor {
  /** The world the editor holds (viewer.ts's `world`). */
  world: World
  readonly bases = new EditBases()
  readonly states: EditSaveState[] = []
  readonly fields = new PendingObjectFields()
  readonly saves = new PendingSaves((state) => { this.states.push(state) })
  note = ''
  /** What each object's chip shows from the log, as its scan was last drawn. */
  private readonly drawn = new Map<string, { label: unknown; notes: unknown }>()
  private gate: Promise<void> | null = null
  private readonly route: PatchesRoute

  constructor(route: PatchesRoute) {
    this.route = route
    this.world = structuredClone(route.world)
    // loadWorldProject: every scan loads with the world's patches.
    this.bases.loaded(this.world)
    this.redraw(null)
  }

  /** What the object shows for `field`: the log's value as its scan was drawn, with what is staged on top (reapplyObjectFields). */
  shown(field: 'label' | 'notes', target = TARGET): unknown {
    const staged = this.fields.get(`fields:${target}`)?.[field]
    return staged !== undefined ? staged : this.drawn.get(target)?.[field]
  }

  /** Holds this editor's next post until the function it returns is called: the save is out meanwhile. */
  hold(): () => void {
    let release!: () => void
    this.gate = new Promise<void>((resolve) => { release = resolve })
    return () => {
      this.gate = null
      release()
    }
  }

  /** The world-patched event (viewer.ts's handler): the world is read again for a patch not drawn. Says whether it was. */
  heard(patchId: string, scanId: string): boolean {
    if (this.bases.isDrawn(patchId)) return false
    this.takeRemotePatches([scanId])
    return true
  }

  /** takeRemotePatches: reads the world again and draws it, with the scans the events named. */
  takeRemotePatches(scans: Array<string | null> = []): void {
    this.take(this.route.world, null, scans)
  }

  saveObjectFields(fields: ObjectFieldsPatch, target = TARGET): Promise<boolean> {
    const key = `fields:${target}`
    // applyObjectFields: the change is on the object at once, and stays there once it is saved.
    const now = this.drawn.get(target) ?? { label: undefined, notes: undefined }
    this.drawn.set(target, { label: fields.label !== undefined ? fields.label : now.label, notes: fields.notes !== undefined ? fields.notes : now.notes })
    this.fields.stage(key, fields)
    this.bases.stage(key)
    return this.saves.save(key, () => this.postObjectFields(target))
  }

  /** redrawPatchedScans: the objects of `scanId` (null: every scan) show the held world's values again. */
  private redraw(scanId: string | null): void {
    for (const target of OBJECTS) {
      if (scanId && scanOf(target) !== scanId) continue
      const latest = (field: 'label' | 'notes'): unknown =>
        this.world.editPatches.filter((patch) => patch.targetId === target && patch[field] !== undefined).at(-1)?.[field]
      this.drawn.set(target, { label: latest('label') ?? SCAN_LABELS[target], notes: latest('notes') })
    }
  }

  /** drawTakenWorld: holds `world`, draws the scans of its patches not drawn (and `scans`), then counts it all drawn. */
  private take(world: World, own: EditPatch | null, scans: Array<string | null> = []): void {
    this.world = structuredClone(world)
    const redraw = new Set<string | null>(scans)
    for (const scanId of this.bases.undrawnScans(this.world, own)) redraw.add(scanId)
    if (redraw.has(null)) this.redraw(null)
    else for (const scanId of redraw) this.redraw(scanId)
    this.bases.drew(this.world, own)
  }

  private async postObjectFields(target: string): Promise<void> {
    const key = `fields:${target}`
    const staged = this.fields.get(key)
    if (!staged || isEmptyObjectFields(staged)) return
    const body = objectFieldsBody(staged)
    try {
      await this.postEditPatch({ scope: 'object', scanId: scanOf(target), targetId: target, ...body } as Body, this.bases.baseOf(key))
    } catch (error) {
      if (isEditConflictError(error) && !isEmptyObjectFields(this.fields.get(key))) void this.saves.save(key, () => this.postObjectFields(target))
      if (isEmptyObjectFields(this.fields.get(key))) this.bases.forget(key)
      throw error
    }
    this.fields.settle(key, body)
    if (isEmptyObjectFields(this.fields.get(key))) this.bases.forget(key)
  }

  private async postEditPatch(body: Body, base?: number): Promise<void> {
    if (this.gate) await this.gate
    const response = this.route.post({ ...body, baseRevision: base ?? this.bases.revision })
    if (response.status === 409) {
      const reply = readRefusalReply(response.text)
      const fields = reply.conflicts.length > 0 ? conflictingFields(body, reply.conflicts) : null
      if (fields) this.fields.drop(`fields:${body.originTargetId ?? body.targetId}`, fields)
      if (reply.world) this.take(reply.world as unknown as World, null, [body.scanId ?? null])
      if (fields) {
        this.note = conflictCopy(fields, reply.conflicts, reply.error)
        throw Object.assign(new Error(this.note), { status: 409, conflict: true })
      }
      throw Object.assign(new Error(`409 ${response.text}`), { status: 409 })
    }
    if (response.status !== 200) throw Object.assign(new Error(String(response.status)), { status: response.status })
    const payload = JSON.parse(response.text) as { patch: EditPatch; world: World }
    this.take(payload.world, payload.patch)
  }
}

/** Resolves once nothing is queued or posting: a save sent again from inside a run finishes after the run's own answer. */
async function drained(saves: PendingSaves): Promise<void> {
  while (saves.inFlight) await new Promise((resolve) => setImmediate(resolve))
}

/** Lets every promise that can settle now settle. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Runs `work` with console.error silenced: PendingSaves logs every save that did not go through. */
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const error = console.error
  console.error = () => {}
  try {
    return await work()
  } finally {
    console.error = error
  }
}

test('W3: a refused rename is not drawn again, and the next save of the object does not write over the other person\'s', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)

  assert.equal(await b.saveObjectFields({ label: 'Couch' }), true)
  // A renames before the world-patched event reaches it, so it still holds revision 0.
  assert.equal(await quietly(() => a.saveObjectFields({ label: 'Sofa' })), false, 'the rename is refused')
  assert.equal(a.shown('label'), 'Couch', 'the other person\'s value is shown, not the refused one')
  assert.equal(a.fields.get(KEY), undefined, 'nothing refused is left staged')
  assert.equal(a.saves.pendingCount, 0, 'and nothing waits to be sent again')
  assert.equal(a.states.at(-1), 'conflict')
  assert.equal(a.note, `Someone else renamed it to “Couch” first. ${CONFLICT_ADVICE}`)

  // The sequence that wrote over B's change: A edits the notes of the same object next.
  assert.equal(await a.saveObjectFields({ notes: 'by the window' }), true)
  assert.equal(route.value('label'), 'Couch', 'B\'s rename stands')
  assert.equal(route.value('notes'), 'by the window')
  assert.equal(route.world.editPatches.some((patch) => patch.label === 'Sofa'), false, 'the refused value was never stored')
  assert.equal(a.states.at(-1), 'saved')

  // Having seen "Couch", A may still want "Sofa": made again, it is stored, over a value A saw.
  assert.equal(await a.saveObjectFields({ label: 'Sofa' }), true)
  assert.equal(route.value('label'), 'Sofa')
})

test('the rest of a refused save is this person\'s own change, and is sent again on its own', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)
  await b.saveObjectFields({ label: 'Couch' })

  a.fields.stage(KEY, { label: 'Sofa' })
  assert.equal(await quietly(() => a.saveObjectFields({ notes: 'by the window', facts: { brand: 'Ikea' } })), false)
  await drained(a.saves)
  assert.equal(route.value('label'), 'Couch')
  assert.equal(route.value('notes'), 'by the window', 'the notes did not conflict, and were saved')
  assert.equal(route.world.editPatches.at(-1)?.facts?.brand, 'Ikea')
  assert.equal(a.saves.pendingCount, 0)
  assert.equal(a.fields.get(KEY), undefined)
  assert.deepEqual(a.states.slice(-1), ['conflict'], 'the drain after the resend says the conflict')
})

test('another editor\'s change to another field is no conflict, and a 409 without conflicts stays a refusal kept pending', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)
  await b.saveObjectFields({ notes: 'B\'s note' })
  assert.equal(await a.saveObjectFields({ label: 'Sofa' }), true, 'a rename over a newer note is stored')

  // A stale placement (server/register/place_register.ts) is a 409 with no conflicts: not a conflict.
  const saves = new PendingSaves(() => {})
  const stale = Object.assign(new Error('409 {"error":"stale"}'), { status: 409 })
  assert.equal(await quietly(() => saves.save('transform:scan', async () => { throw stale })), false)
  assert.equal(isEditConflictError(stale), false)
  assert.equal(saves.refusedCount, 1)
  assert.equal(saves.pendingCount, 1)
})

test('PendingSaves drops an edit refused for a conflict, reports it once the queue drains, and then forgets it', async () => {
  const states: EditSaveState[] = []
  const saves = new PendingSaves((state) => { states.push(state) })
  const conflict = Object.assign(new Error('Someone else renamed it first.'), { status: 409, conflict: true })
  assert.equal(await quietly(() => saves.save('fields:x', async () => { throw conflict })), false)
  assert.deepEqual(states, ['saving', 'conflict'])
  assert.deepEqual([saves.pendingCount, saves.refusedCount, saves.inFlight], [0, 0, false])

  // A conflict next to an edit that is still pending: the conflict is said, and the pending edit still counts.
  states.length = 0
  const offline = new Error('offline')
  const first = quietly(() => saves.save('fields:y', async () => { throw offline }))
  const second = quietly(() => saves.save('fields:x', async () => { throw conflict }))
  assert.deepEqual(await Promise.all([first, second]), [false, false])
  assert.deepEqual(states.at(-1), 'conflict')
  assert.equal(saves.pendingCount, 1)

  // Said once: the next drain reports what is there then.
  assert.equal(await quietly(() => saves.save(null)), false)
  assert.equal(states.at(-1), 'failed')
  assert.equal(await saves.save('fields:y', async () => {}), true)
  assert.equal(states.at(-1), 'saved')

  // A Place switch while a conflict was being found: the run belongs to the scene that was left, and says nothing.
  states.length = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const dropped = quietly(() => saves.save('fields:z', async () => {
    await held
    throw conflict
  }))
  saves.clear()
  release()
  assert.equal(await dropped, false)
  assert.equal(states.includes('conflict'), false)
})

test('a fields patch drops exactly the refused fields, facts by key, and forgets an object with nothing left', () => {
  const fields = new PendingObjectFields()
  fields.stage(KEY, { label: 'Sofa', notes: 'by the window', facts: { brand: 'Ikea', massG: 1200 } })
  assert.deepEqual(fields.drop(KEY, ['label', 'facts.brand', 'visible', 'transform']), { notes: 'by the window', facts: { massG: 1200 } })
  assert.deepEqual(fields.drop(KEY, ['facts.massG']), { notes: 'by the window' })
  assert.equal(fields.drop(KEY, ['notes']), undefined)
  assert.equal(fields.get(KEY), undefined)
  assert.equal(fields.size, 0)
  assert.equal(fields.drop('fields:none', ['label']), undefined)
})

test('G24: a refused typed field is dropped by its key, whose value won is said, and the object\'s other fields are sent again', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)
  assert.equal(await b.saveObjectFields({ fields: { Serial: { type: 'string', value: 'SN-1' } } }), true)

  // A changes the same field, spelled its own way, next to another field of its own, before B's event reaches it.
  a.fields.stage(KEY, { fields: { Shelf: { type: 'integer', value: 3 } } })
  assert.equal(await quietly(() => a.saveObjectFields({ fields: { serial: { type: 'string', value: 'SN-2' } } })), false)
  await drained(a.saves)
  assert.equal(a.note, `Someone else changed its Serial to “SN-1” first. ${CONFLICT_ADVICE}`)
  assert.deepEqual(route.world.editPatches.map((patch) => patch.fields), [
    { Serial: { type: 'string', value: 'SN-1' } },
    { Shelf: { type: 'integer', value: 3 } },
  ], 'B\'s value stands, and A\'s other field was sent on its own')
  assert.equal(a.fields.get(KEY), undefined)
  assert.equal(a.saves.pendingCount, 0)

  const later = { patchId: 'p-9', worldId: 'w', targetId: TARGET, scope: 'object', createdAt: '', revision: 9, fields: { BOXED: null, Shelf: { type: 'integer', value: 4 } } } as EditPatch
  assert.equal(conflictCopy(['fields.shelf', 'fields.boxed'], [later]), `Someone else cleared its BOXED and changed its Shelf first. ${CONFLICT_ADVICE}`,
    'named as they spelled it; a number is shown, not quoted')
})

test('the refusal is read for its conflicts and world, and the copy names whose value won', () => {
  const couch = { patchId: 'p-1', worldId: 'w', targetId: TARGET, scope: 'object', createdAt: '', label: 'Couch', revision: 1 } as EditPatch
  const reply = readRefusalReply(JSON.stringify({ error: SERVER_SENTENCE, conflicts: [couch, 'not a patch'], revision: 1, world: { editPatches: [couch] } }))
  assert.deepEqual(reply.conflicts, [couch])
  assert.equal(reply.error, SERVER_SENTENCE)
  assert.ok(reply.world)
  assert.deepEqual(readRefusalReply('{"error":"stale"}'), { error: 'stale', conflicts: [], world: null })
  assert.deepEqual(readRefusalReply('<html>'), { error: null, conflicts: [], world: null })

  const newer = { ...couch, patchId: 'p-2', label: 'Settee', revision: 2 }
  assert.equal(conflictCopy(['label'], [couch, newer]), `Someone else renamed it to “Settee” first. ${CONFLICT_ADVICE}`, 'the newest value is the one shown')
  assert.equal(
    conflictCopy(['notes', 'facts.brand', 'label'], [{ ...couch, label: null, notes: 'x'.repeat(80), facts: { brand: 'Ikea' } } as EditPatch]),
    `Someone else put its name back to the scan's, changed its notes to “${'x'.repeat(59)}…” and changed its brand to “Ikea” first. ${CONFLICT_ADVICE}`,
  )
  assert.equal(conflictCopy(['transform', 'facts.massG'], [{ ...couch, transform: { matrix: [] }, facts: { massG: 1200 } } as unknown as EditPatch]),
    `Someone else changed its mass and moved it first. ${CONFLICT_ADVICE}`, 'a number is shown, not quoted')
  assert.equal(conflictCopy(['visible'], [{ ...couch, visible: false }]), `Someone else hid it first. ${CONFLICT_ADVICE}`)
  assert.equal(conflictCopy([], [], SERVER_SENTENCE), SERVER_SENTENCE)
})

// ─── The revision a save is made against (inputs 1 to 3) ──────────────────────────────────────────────

test('input 1: an answer that brings another editor\'s rename draws it, before the person edits that object', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)
  // Sign-in on: A's socket is refused, so no event tells A of B's rename (R1).
  assert.equal(await b.saveObjectFields({ label: 'armchair' }, CHAIR), true)
  assert.equal(a.shown('label', CHAIR), 'chair')
  // A renames the table (R2). The answer holds R1 too: it is drawn before the answer is taken.
  assert.equal(await a.saveObjectFields({ label: 'desk' }, TABLE), true)
  assert.equal(a.shown('label', TABLE), 'desk')
  assert.equal(a.shown('label', CHAIR), 'armchair', 'the chair is drawn as B left it before A edits it')
  assert.equal(a.bases.revision, 2, 'and the revision A edits on next is one A has drawn')
  assert.equal(a.heard('p-1', SCAN), false, 'B\'s event, arriving late, is not read again: it is drawn')
})

for (const socket of ['refused', 'working'] as const) {
  test(`input 2 (socket ${socket}): a save that waited behind another is sent against the revision its edit was made on`, async () => {
    const route = new PatchesRoute()
    const a = new Editor(route)
    const b = new Editor(route)
    const release = a.hold()
    const table = a.saveObjectFields({ label: 'desk' }, TABLE)
    await settled()
    // B's rename lands while A's table save is out (R1), and A renames the chair before that answer comes back.
    assert.equal(await b.saveObjectFields({ label: 'armchair' }, CHAIR), true)
    const chair = quietly(() => a.saveObjectFields({ label: 'seat' }, CHAIR))
    if (socket === 'working') {
      // The event draws B's rename under A's staged label, which is laid back on top.
      assert.equal(a.heard('p-1', SCAN), true)
      assert.equal(a.shown('label', CHAIR), 'seat')
    }
    release()
    assert.equal(await table, true, 'the table is saved (R2)')
    assert.equal(await chair, false, 'the chair is refused: it was made on R0, before B\'s rename was drawn')
    await drained(a.saves)
    assert.equal(route.value('label', CHAIR), 'armchair', 'B\'s rename is kept')
    assert.equal(route.world.editPatches.some((patch) => patch.label === 'seat'), false)
    assert.equal(a.states.at(-1), 'conflict')
    assert.equal(a.note, `Someone else renamed it to “armchair” first. ${CONFLICT_ADVICE}`)
    assert.equal(a.shown('label', CHAIR), 'armchair')
    assert.equal(a.bases.baseOf(`fields:${CHAIR}`), undefined, 'nothing is left staged, and no revision with it')
  })
}

test('input 3: a save answered with a 5xx and sent again with Save is sent against the revision its edit was made on', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const b = new Editor(route)
  route.failNext(503)
  assert.equal(await quietly(() => a.saveObjectFields({ label: 'seat' }, CHAIR)), false)
  assert.equal(a.saves.pendingCount, 1, 'kept for another try')
  assert.equal(await b.saveObjectFields({ label: 'armchair' }, CHAIR), true)
  assert.equal(a.heard('p-1', SCAN), true, 'takeRemotePatches brings B\'s rename in')
  assert.equal(a.shown('label', CHAIR), 'seat', 'under A\'s staged label')
  assert.equal(await quietly(() => a.saves.save(null)), false, 'Save')
  assert.equal(route.value('label', CHAIR), 'armchair', 'B\'s rename is kept')
  assert.equal(a.states.at(-1), 'conflict')
  assert.equal(a.note, `Someone else renamed it to “armchair” first. ${CONFLICT_ADVICE}`)
  assert.equal(a.saves.pendingCount, 0)
  assert.equal(a.shown('label', CHAIR), 'armchair')
})

test('a second save of the same field, made while the first is out, is not refused for the editor\'s own first save', async () => {
  const route = new PatchesRoute()
  const a = new Editor(route)
  const release = a.hold()
  const first = a.saveObjectFields({ label: 'Sofa' })
  await settled()
  // Staged while the first is out: the older revision stands, and the first one's answer moves it on (own, nothing between).
  const second = a.saveObjectFields({ label: 'Settee' })
  release()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.equal(route.value('label'), 'Settee')
  assert.equal(a.states.at(-1), 'saved')
})

test('advancedBase moves past the editor\'s own patches in order, and stops at another editor\'s', () => {
  const log = [
    { patchId: 'old', revision: undefined },
    { patchId: 'own-3', revision: 3 },
    { patchId: 'own-4', revision: 4 },
    { patchId: 'theirs-5', revision: 5 },
    { patchId: 'own-6', revision: 6 },
  ]
  const own = new Map([['own-3', 3], ['own-4', 4], ['own-6', 6]])
  assert.equal(advancedBase(2, log, own), 4, 'past 3 and 4, stopped by their 5')
  assert.equal(advancedBase(5, log, own), 6, 'made on 5: their patch is under it')
  assert.equal(advancedBase(6, log, own), 6)
  // Answered out of order: 4 is known before 3. Nothing moves past an own patch whose answer has not come.
  assert.equal(advancedBase(2, log, new Map([['own-4', 4]])), 2, '3 is not known as own yet')
  // The answer's world may not list the own patch: its revision is known from the answer.
  assert.equal(advancedBase(2, [], new Map([['own-3', 3]])), 3)
})

test('EditBases: the older revision stands under a key, a stamp forgets only its own staging, and the world drawn moves on', () => {
  const bases = new EditBases()
  const patch = (patchId: string, revision: number, more: Partial<EditPatch> = {}) =>
    ({ patchId, revision, worldId: 'w', scope: 'object', targetId: TARGET, scanId: SCAN, createdAt: '', ...more }) as EditPatch
  bases.loaded({ patchRevision: 2, editPatches: [patch('p-1', 1), patch('p-2', 2)] })
  assert.equal(bases.revision, 2)
  assert.equal(bases.isDrawn('p-2'), true)
  const first = bases.stage('visibility:a')
  const world = { patchRevision: 4, editPatches: [patch('p-1', 1), patch('p-2', 2), patch('p-3', 3, { scanId: SCAN_B }), patch('p-4', 4, { scope: 'thing' })] }
  assert.deepEqual(bases.undrawnScans(world), [SCAN_B, null], 'a Thing\'s patch is drawn in every scan')
  assert.deepEqual(bases.undrawnScans(world, patch('p-3', 3)), [null], 'the answer\'s own patch draws nothing')
  bases.drew(world)
  assert.equal(bases.revision, 4)
  assert.equal(bases.isDrawn('p-4'), true)
  const second = bases.stage('visibility:a')
  assert.equal(bases.baseOf('visibility:a'), 2, 'staged again under the same key: the older revision stands')
  bases.forget('visibility:a', first)
  assert.equal(bases.baseOf('visibility:a'), 2, 'a save of the first staging does not forget the second')
  bases.forget('visibility:a', second)
  assert.equal(bases.baseOf('visibility:a'), undefined)
  bases.stage('visibility:a')
  assert.equal(bases.baseOf('visibility:a'), 4, 'staged after: the revision drawn now')
  bases.clear()
  assert.equal(bases.baseOf('visibility:a'), undefined)
  bases.drew({ patchRevision: 3, editPatches: [] })
  assert.equal(bases.revision, 4, 'a world read before the one drawn does not take the revision back')
})

// ─── The Edit panel's conflict line, run from viewer.ts's own source ───────────────────────────────────────────────────

const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function topLevelFunction(name: string): string {
  const from = viewer.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  const to = viewer.indexOf('\n}\n', from)
  return viewer.slice(from + 1, to + 3)
}

function sourceLine(start: string): string {
  const lines = viewer.split('\n').filter((line) => line.trimStart().startsWith(start))
  assert.equal(lines.length, 1, `viewer.ts has one line that starts with: ${start}`)
  return lines[0]!
}

function conflictLine(saves: PendingSaves, note: string): { text: string; className: string } {
  const line = { textContent: '', className: '' }
  const code = stripTypeScriptTypes([
    sourceLine('const RETRY_COPY'),
    sourceLine('const REFUSED_COPY'),
    topLevelFunction('refusalCopy'),
    sourceLine('let droppedEdits'),
    sourceLine('let editConflictNote'),
    topLevelFunction('showEditSaveState'),
    'editConflictNote = note',
    "showEditSaveState('conflict')",
  ].join('\n'))
  const messages: { message: string; kind: string }[] = []
  new Function('editSaves', 'document', 'note', 'DESK_ON', 'say', code)(
    saves, { getElementById: () => line }, note, true, (item: typeof messages[number]) => messages.push(item),
  )
  assert.deepEqual(messages, [{ message: line.textContent, kind: 'err' }])
  return { text: line.textContent, className: line.className }
}

test('the Edit panel says whose change won, and whether anything else is still unsaved', async () => {
  const note = `Someone else renamed it to “Couch” first. ${CONFLICT_ADVICE}`
  const saves = new PendingSaves(() => {})
  assert.deepEqual(conflictLine(saves, note), { text: `Not saved. ${note}`, className: 'ed-saved is-warn' })
  // Amber, not the red of a failed save: the page's styles are in app.css.
  const styles = readFileSync(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')
  assert.match(styles, /\.page-viewer \.ed-saved\.is-warn \{ color: var\(--warning\); \}/)
  await quietly(() => saves.save('fields:y', async () => { throw new Error('offline') }))
  assert.equal(conflictLine(saves, note).text, `Not saved. ${note} Other changes are not saved yet.`)
})

test('a world read without a patch list has no patches: it loads, draws and counts revisions', () => {
  const bare = { patchRevision: undefined } as unknown as Parameters<EditBases['loaded']>[0]
  const bases = new EditBases()
  bases.loaded(bare)
  assert.equal(bases.revision, 0)
  assert.deepEqual(bases.undrawnScans(bare), [])
  bases.drew(bare)
  assert.equal(currentPatchRevision(bare), 0)
})
