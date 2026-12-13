/**
 * The routes that keep a tag's edits once its scan went up, against the real server (spawned as the other route tests
 * do, georef_server_support.ts):
 *
 *   - POST /scans/:filename/tag-edits: a tag the phone edited or deleted after the upload reaches the scan, as the
 *     editor's object patch keyed by the tag's objectId (TAM-5, server/world/scan_tag_edit.ts);
 *   - POST /worlds/:slug/patches with `baseRevision` or If-Match: an edit made on a view that missed a newer change of
 *     the same field is refused, with that change (TAM-7, src/world/patch-revision.ts), and every stored patch is
 *     announced on /events as `world-patched`;
 *   - POST /worlds/:slug/patches/revert naming an object's patch: the editor's Undo (TAM-14, src/world/object-revert.ts);
 *   - PUT /projects/:id with If-Match or `expectedUpdatedAt`: a Place someone else saved since it was read is not
 *     written over (TAM-7).
 *
 * One server for the file: each test edits objects of its own.
 *
 *   node --test tests/unit/server/tag_crud_routes.test.ts
 */
import { after, before, test } from 'node:test'
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, readWorld, startServer, writeScan } from './georef_server_support.ts'
import type { EditPatch, Project } from '../../../src/world/types.ts'

const REQUEST_TIMEOUT_MS = 20_000
const SOFA = '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'
const LAMP = 'lamp_002'
const CHAIR = '0b1c2d3e-4f50-4617-8899-aabbccddeeff'
const DESK = 'desk_004'
const SHELF = '5d6e7f80-91a2-4b3c-8d4e-5f6a7b8c9d0e'

const PLACE: Project = {
  projectId: 'proj-1',
  name: 'Home',
  createdAt: 1,
  updatedAt: 1,
  floors: [{ floorId: 'floor-1', name: 'Ground Floor', level: 0, rooms: [] }],
}

let server: RunningServer
let scanId = ''

before(async () => {
  server = await startServer({}, {
    seed: [PLACE],
    scans: async (dir) => {
      // A scan of the default world (no Place in its sidecar), with the tags its phone exported.
      await writeScan(dir, 'kitchen', {
        capturedAt: '2026-12-04T10:00:00.000Z',
        detections: [
          { objectId: SOFA, label: 'sofa', worldPos: { x: 1, y: 0, z: 2 }, confidence: 0.9 },
          { objectId: LAMP, label: 'lamp', worldPos: { x: 3, y: 0, z: 1 } },
          { objectId: CHAIR, label: 'chair', worldPos: { x: 0, y: 0, z: 1 } },
          { objectId: DESK, label: 'desk', worldPos: { x: 2, y: 0, z: 3 } },
          { objectId: SHELF, label: 'shelf', worldPos: { x: 4, y: 0, z: 3 }, facts: { brand: 'Ikea' }, factSources: { brand: 'vision' } },
        ],
        detectionCount: 5,
      }, Date.parse('2026-12-04T10:00:00.000Z'))
    },
  })
  const row = (await readWorld(server)).scans.find((scan) => scan.filename === 'kitchen.glb')
  assert(row, `the scan is in the default world\n${server.log()}`)
  scanId = row.scanId
})

after(async () => {
  await server?.stop()
})

interface Reply {
  status: number
  text: string
  json: unknown
}

/** One request with the headers given: what `send` cannot set (If-Match, another content type). */
async function request(method: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(`${server.base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch { /* not JSON */ }
    return { status: res.status, text, json }
  } finally {
    clearTimeout(timer)
  }
}

const patchOf = (reply: Reply): EditPatch => (reply.json as { patch: EditPatch }).patch

async function storedPatches(): Promise<EditPatch[]> {
  return (await readWorld(server)).editPatches
}

/** The `world-patched` messages /events sends, from when it is opened. */
async function listen(): Promise<{ until(patchId: string): Promise<Record<string, unknown> | null>; close(): void }> {
  const ws = new WebSocket(`${server.base.replace(/^http/, 'ws')}/events`)
  const messages: Array<Record<string, unknown>> = []
  ws.onmessage = (event) => {
    try {
      messages.push(JSON.parse(String(event.data)) as Record<string, unknown>)
    } catch { /* not JSON */ }
  }
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('the socket did not open'))
  })
  return {
    until: async (patchId) => {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const found = messages.find((message) => message['type'] === 'world-patched' && message['patchId'] === patchId)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return null
    },
    close: () => ws.close(),
  }
}

test('a tag edited on the phone after the upload is stored as the editor\'s object patch, keyed by its objectId', async () => {
  const events = await listen()
  try {
    const reply = await server.send('POST', '/scans/kitchen.glb/tag-edits', { objectId: SOFA, label: ' Couch ', facts: { brand: 'Acme' } })
    assertEquals(reply.status, 200, reply.text)
    const patch = patchOf(reply)
    assertEquals(patch.targetId, `${scanId}:${SOFA}:lod`)
    assertEquals(patch.scanId, scanId)
    assertEquals(patch.scope, 'object')
    assertEquals(patch.label, 'Couch')
    assertEquals(patch.facts, { brand: 'Acme' })
    assertEquals(patch.actorId, 'scanner')
    assert(typeof patch.revision === 'number' && patch.revision > 0, 'it is stored at a revision, as every patch is')
    assert((await storedPatches()).some((stored) => stored.patchId === patch.patchId), 'it is in the world the editor reads')
    // An open editor is told, so it draws the new label without a reload.
    const told = await events.until(patch.patchId)
    assert(told, 'the patch is announced on /events')
    assertEquals(told['targetId'], patch.targetId)
    assertEquals(told['revision'], patch.revision)

    // A tag deleted on the phone is the editor's Delete: a hide.
    const hide = await server.send('POST', '/scans/kitchen.glb/tag-edits', { objectId: LAMP, visible: false })
    assertEquals(hide.status, 200, hide.text)
    assertEquals(patchOf(hide).visible, false)
    assertEquals(patchOf(hide).targetId, `${scanId}:${LAMP}:lod`)
  } finally {
    events.close()
  }
})

test('a scan\'s name and notes, saved by their own route, are announced on /events as every stored patch is', async () => {
  const events = await listen()
  try {
    const reply = await server.send('PUT', `/worlds/default/scans/${scanId}/details`, { expectedRevision: 0, notes: 'South side' })
    assertEquals(reply.status, 200, reply.text)
    const patch = patchOf(reply)
    const told = await events.until(patch.patchId)
    assert(told, 'the save is announced on /events')
    assertEquals([told['scanId'], told['targetId'], told['revision']], [scanId, 'kitchen.glb', patch.revision])
  } finally {
    events.close()
  }
})

test('a tag edit for a tag the scan does not hold, or that is not a tag edit, is refused and stores nothing', async () => {
  const before = (await storedPatches()).length
  const cases: Array<[Record<string, unknown>, number]> = [
    [{ objectId: 'chair_009', label: 'Chair' }, 404],
    [{ objectId: SOFA, transform: { position: { x: 0, y: 0, z: 0 } } }, 400],
    [{ objectId: SOFA, create: { kind: 'object', origin: 'user' }, label: 'Plant' }, 400],
    [{ objectId: SOFA, label: 'x'.repeat(81) }, 400],
    [{ objectId: SOFA, label: '   ' }, 400],
    [{ objectId: SOFA, visible: 'no' }, 400],
    [{ objectId: SOFA, fields: { brand: { type: 'string', value: 'Acme' } } }, 400],
    [{ objectId: SOFA }, 400],
    [{ label: 'Couch' }, 400],
  ]
  for (const [body, status] of cases) {
    const reply = await server.send('POST', '/scans/kitchen.glb/tag-edits', body)
    assertEquals(reply.status, status, `${JSON.stringify(body).slice(0, 80)}: ${reply.text}`)
  }
  // A 404 says which: the phone stops sending a tag only to a scan that is gone or does not hold it.
  const gone = await server.send('POST', '/scans/elsewhere.glb/tag-edits', { objectId: SOFA, label: 'Couch' })
  assertEquals(gone.status, 404)
  assertEquals((gone.json as Record<string, unknown>)['code'], 'scan-not-found')
  const notHeld = await server.send('POST', '/scans/kitchen.glb/tag-edits', { objectId: 'chair_009', label: 'Chair' })
  assertEquals((notHeld.json as Record<string, unknown>)['code'], 'tag-not-in-scan')
  assertEquals((await server.send('POST', '/scans/..%2Fkitchen.glb/tag-edits', { objectId: SOFA, label: 'Couch' })).status, 400)
  assertEquals((await request('POST', '/scans/kitchen.glb/tag-edits', 'label=Couch', { 'Content-Type': 'text/plain' })).status, 415)
  assertEquals((await storedPatches()).length, before)
})

test('a fact the phone cleared that the tag went up with stays in the scan, and the answer says so (TAM-5)', async () => {
  const before = (await storedPatches()).length
  // Nothing else to change: refused, so the phone does not say the removal was saved.
  const only = await server.send('POST', '/scans/kitchen.glb/tag-edits', { objectId: SHELF, facts: { brand: null } })
  assertEquals(only.status, 409, only.text)
  assertEquals((only.json as Record<string, unknown>)['code'], 'fact-in-scan')
  assertEquals((only.json as Record<string, unknown>)['kept'], ['brand'])
  assertEquals((await storedPatches()).length, before)
  // With a rename: the rename is stored, the brand is not touched, and the answer names it.
  const renamed = await server.send('POST', '/scans/kitchen.glb/tag-edits', { objectId: SHELF, label: 'Bookcase', facts: { brand: null } })
  assertEquals(renamed.status, 200, renamed.text)
  assertEquals((renamed.json as Record<string, unknown>)['kept'], ['brand'])
  assertEquals(patchOf(renamed).label, 'Bookcase')
  assertEquals('facts' in patchOf(renamed), false)
})

test('an edit made on a view that missed a newer change of the same field is refused with that change; another field is not', async () => {
  const targetId = `${scanId}:${DESK}:lod`
  const first = await server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Writing desk' })
  assertEquals(first.status, 200, first.text)
  const seen = (first.json as { revision: number }).revision
  assertEquals(patchOf(first).revision, seen)

  // Someone else renames the desk after this editor read revision `seen`.
  const theirs = await server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Standing desk', baseRevision: seen })
  assertEquals(theirs.status, 200, theirs.text)

  const before = (await storedPatches()).length
  const mine = await server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Oak desk', baseRevision: seen })
  assertEquals(mine.status, 409, mine.text)
  const conflict = mine.json as { error: string; conflicts: EditPatch[]; revision: number; world: { editPatches: EditPatch[] } }
  assertEquals(conflict.conflicts.map((patch) => patch.label), ['Standing desk'])
  assertEquals(conflict.revision, patchOf(theirs).revision)
  assert(conflict.world.editPatches.some((patch) => patch.label === 'Standing desk'), 'the editor gets the world to show the newer label')
  assertEquals((await storedPatches()).length, before, 'nothing was stored')

  // A note on the same desk from the same stale view changes another field: it is no conflict.
  const note = await server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, notes: 'by the window', baseRevision: seen })
  assertEquals(note.status, 200, note.text)

  // The header form of the same check, as the georeference writes send theirs.
  const stale = await request('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Oak desk' }, { 'If-Match': `"${seen}"` })
  assertEquals(stale.status, 409, stale.text)
  const current = await request('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Oak desk' }, { 'If-Match': `"${conflict.revision}"` })
  assertEquals(current.status, 200, current.text)
  assertEquals((await request('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'x' }, { 'If-Match': '"soon"' })).status, 400)
  // A writer that names no revision (an older editor, the offline queue) is not checked, as before.
  const blind = await server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, label: 'Desk' })
  assertEquals(blind.status, 200, blind.text)
})

test('Undo takes back an object\'s rename, its Delete and its first move, each once, and refuses a later-changed edit', async () => {
  const targetId = `${scanId}:${CHAIR}:lod`
  const post = (body: Record<string, unknown>) => server.send('POST', '/worlds/default/patches', { scope: 'object', scanId, targetId, ...body })
  const undo = (body: Record<string, unknown>) => server.send('POST', '/worlds/default/patches/revert', body)

  const rename = patchOf(await post({ label: 'Armchair' }))
  const undone = await undo({ patchId: rename.patchId })
  assertEquals(undone.status, 200, undone.text)
  const record = patchOf(undone)
  assertEquals(record.revertsPatchId, rename.patchId)
  assertEquals(record.targetId, targetId)
  assertEquals(record.label, null, 'the first rename goes back to the scan\'s own label')
  assertEquals((undone.json as { reverted: string }).reverted, rename.patchId)
  assertEquals((await undo({ patchId: rename.patchId })).status, 409, 'an edit is undone once')

  const hide = patchOf(await post({ visible: false }))
  const shown = await undo({ patchId: hide.patchId })
  assertEquals(shown.status, 200, shown.text)
  assertEquals(patchOf(shown).visible, true, 'the editor\'s Delete is undone by showing the chair again')

  const move = patchOf(await post({ transform: { position: { x: 0.5, y: 0, z: 1 } } }))
  // The place the chair had in its scan is the editor's to send: without it a first move is not undone.
  assertEquals((await undo({ patchId: move.patchId })).status, 409)
  assertEquals((await undo({ patchId: move.patchId, transform: { matrix: [1, 2, 3] } })).status, 400)
  const back = await undo({ patchId: move.patchId, transform: { position: { x: 0, y: 0, z: 1 } } })
  assertEquals(back.status, 200, back.text)
  assertEquals(patchOf(back).transform?.position, { x: 0, y: 0, z: 1 })

  // A note changed again after the first note: the first is not undone over the second.
  const firstNote = patchOf(await post({ notes: 'wobbly' }))
  await post({ notes: 'fixed' })
  assertEquals((await undo({ patchId: firstNote.patchId })).status, 409)
  assertEquals((await undo({ patchId: 'patch-nowhere' })).status, 409, 'an unknown edit is no move to undo either')
})

test('a Place someone else saved since it was read is not written over: 409 with the Place as it is now', async () => {
  const first = await request('PUT', '/projects/proj-1', { ...PLACE, name: 'Home (edited)' }, { 'If-Match': '"1"' })
  assertEquals(first.status, 200, first.text)
  const saved = first.json as Project
  assert(saved.updatedAt !== 1, 'the save moved updatedAt')

  const stale = await request('PUT', '/projects/proj-1', { ...PLACE, name: 'Home (mine)' }, { 'If-Match': '"1"' })
  assertEquals(stale.status, 409, stale.text)
  assertEquals((stale.json as { current: Project }).current.name, 'Home (edited)')

  const named = await request('PUT', '/projects/proj-1', { ...saved, name: 'Home (mine)', expectedUpdatedAt: saved.updatedAt })
  assertEquals(named.status, 200, named.text)
  assertEquals((named.json as Project).name, 'Home (mine)')
  assertEquals('expectedUpdatedAt' in (named.json as Record<string, unknown>), false, 'the check is not stored with the Place')
  // The body field is what the editors and the phone send (a shell's page is on another origin, and CORS admits no
  // If-Match), so a stale one is refused the same way.
  const staleBody = await request('PUT', '/projects/proj-1', { ...saved, name: 'Home (late)', expectedUpdatedAt: saved.updatedAt })
  assertEquals(staleBody.status, 409, staleBody.text)
  assertEquals((staleBody.json as { current: Project }).current.name, 'Home (mine)')

  // A writer that names no version (an older client) replaces the record, as before.
  assertEquals((await request('PUT', '/projects/proj-1', { ...PLACE, name: 'Home (blind)' })).status, 200)
  assertEquals((await request('PUT', '/projects/proj-1', PLACE, { 'If-Match': '"soon"' })).status, 400)
})
