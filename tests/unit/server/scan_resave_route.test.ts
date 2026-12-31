/**
 * A scan sent again for the same capture session (TAM-1): what the Quest app does when a person edits a tag after Stop.
 *
 * The app (ScanCapture.Resave in the Unity capture package) uploads the scan again, finalizes the session naming the
 * filename the upload answered with, and when that name is not the earlier one it deletes the earlier copy. A scan's id is
 * its filename's, so before the server kept one scan per capture session that delete took the scan's editor patches, its
 * comments and everything made from it with it. These tests run that sequence against the real server, spawned as the other
 * route tests do (georef_server_support.ts), and check that what people did to the scan is still there afterwards.
 */
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, readWorld, startServer } from './georef_server_support.ts'
import { signSession } from '../../../server/portal_auth.ts'
import { MAX_CHECKED_METADATA_CHARS } from '../../../server/world/patch_validate.ts'
import type { EditPatch, ReviewComment, WorldProject } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { glbOfLength } from './glb_header_bytes.ts'

/**
 * The withdrawal contract both clients follow (tests/fixtures/scan-contract, shared byte for byte with companion-unity):
 * `status` means gone, `pending` taken on, and `restored` a delete that put back the copy a resave replaced.
 */
const WITHDRAWAL = JSON.parse(
  await fs.readFile(new URL('../../fixtures/scan-contract/withdrawal.json', import.meta.url), 'utf8'),
) as { reply: { status: number[]; pending: number[]; restored: number[] } }

/** Whether `status` is the answer withdrawal.json gives a delete that put back the copy an upload replaced. */
const isRestored = (status: number): boolean => WITHDRAWAL.reply.restored.includes(status)

const REQUEST_TIMEOUT_MS = 20_000

interface Uploaded {
  status: number
  body: { filename?: string; replaced?: boolean; error?: string }
}

/** POST /upload-scan as the Quest app sends it: the GLB bytes and the sidecar as `metadata`. */
async function upload(server: RunningServer, name: string, bytes: Uint8Array<ArrayBuffer>, sidecar: Record<string, unknown>): Promise<Uploaded> {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify(sidecar))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(`${server.base}/upload-scan`, { method: 'POST', body: form, signal: controller.signal })
    return { status: res.status, body: await res.json() as Uploaded['body'] }
  } finally {
    clearTimeout(timer)
  }
}

/** Bytes the route stores as they are (it reads only the glTF header, not the geometry), told apart by their length and fill. */
const glbBytes = (length: number, fill: number): Uint8Array<ArrayBuffer> => glbOfLength(length, fill)

/** The tag's objectId as a Quest with stable ids mints it (TagBook, a Guid in its "D" form). */
const SOFA_ID = '3f2b8c1e-9d4a-4e6b-8c2f-1a5d7e9b0c34'

/** The sidecar the Quest app sends: a resave of the same capture has the same pose and point counts. */
const sidecarOf = (sessionId: string, label: string, objectId: string = SOFA_ID, poseCount = 3): Record<string, unknown> => ({
  sessionId,
  scanName: 'Kitchen',
  capturedAt: '2026-12-04T10:00:00.000Z',
  detections: [{ objectId, label, worldPos: [1, 0, 2], confidence: 0.9 }],
  detectionCount: 1,
  pointCount: 0,
  poseCount,
})

async function openSession(server: RunningServer): Promise<string> {
  const reply = await server.send('POST', '/sessions', {})
  assertEquals(reply.status, 201, reply.text)
  return (reply.json as { sessionId: string }).sessionId
}

async function finalize(server: RunningServer, sessionId: string, glbFilename: string): Promise<void> {
  const reply = await server.send('POST', `/sessions/${sessionId}/finalize`, { glbFilename, detectionCount: 1, poseCount: 3 })
  assertEquals(reply.status, 200, reply.text)
}

/** What the person did to the scan between Stop and the resave: a renamed tag and a comment. */
async function editScan(server: RunningServer, scanId: string): Promise<void> {
  const patch = await server.send('POST', '/worlds/default/patches', {
    scope: 'object',
    scanId,
    targetId: `${scanId}:${SOFA_ID}:lod`,
    label: 'Couch',
  })
  assertEquals(patch.status, 200, patch.text)
  const comment = await server.send('POST', '/worlds/default/comments', { scanId, body: 'The couch is by the window.' })
  assertEquals(comment.status, 201, comment.text)
}

/** Stop, edit, resave: the Quest app's sequence, up to the delete it sends when the resave came back under another name. */
async function stopEditResave(server: RunningServer): Promise<{ sessionId: string; first: string; scanId: string; second: Uploaded }> {
  const sessionId = await openSession(server)
  const first = await upload(server, 'quest-scan.glb', glbBytes(600, 1), sidecarOf(sessionId, 'sofa'))
  assertEquals(first.status, 200, JSON.stringify(first.body))
  const firstName = first.body.filename!
  await finalize(server, sessionId, firstName)
  const row = (await readWorld(server)).scans.find((scan) => scan.filename === firstName)
  assert(row, `the world lists ${firstName}`)
  await editScan(server, row.scanId)

  // The tag edited on the headset after Stop: the scan is built and sent again for the same session.
  const second = await upload(server, 'quest-scan.glb', glbBytes(900, 2), sidecarOf(sessionId, 'armchair'))
  assertEquals(second.status, 200, JSON.stringify(second.body))
  return { sessionId, first: firstName, scanId: row.scanId, second }
}

function patchesOf(world: WorldProject, scanId: string): EditPatch[] {
  return world.editPatches.filter((patch) => patch.scanId === scanId)
}

function commentsOf(world: WorldProject, scanId: string): ReviewComment[] {
  return (world.comments ?? []).filter((comment) => comment.scanId === scanId)
}

test('a scan sent again for its capture session keeps its id, its patches and its comments through the Quest app\'s resave', async () => {
  const server = await startServer()
  try {
    const { sessionId, first, scanId, second } = await stopEditResave(server)
    const resaved = second.body.filename!
    await finalize(server, sessionId, resaved)
    // ScanCapture.Resave: "only then is the earlier copy deleted", when the name differs.
    if (resaved !== first) {
      const removed = await server.send('DELETE', `/scans/${encodeURIComponent(first)}`)
      assert(removed.status === 200 || removed.status === 202, removed.text)
    }

    const world = await readWorld(server)
    const rows = world.scans.filter((scan) => scan.scanId === scanId)
    assertEquals(rows.length, 1, `the scan keeps its id ${scanId}; the world lists ${world.scans.map((scan) => scan.scanId).join(', ')}`)
    assertEquals(patchesOf(world, scanId).map((patch) => patch.label), ['Couch'], 'the tag rename made before the resave is kept')
    assertEquals(commentsOf(world, scanId).map((comment) => comment.body), ['The couch is by the window.'], 'the comment is kept')
    assertEquals(world.scans.length, 1, 'one capture session is one scan')

    // The scan holds what was sent last: its bytes and its sidecar's detections.
    const stored = await fs.readFile(`${server.scansDir}/${rows[0]!.filename}`)
    assertEquals(stored.length, 900, 'the GLB is the one sent last')
    const sidecar = JSON.parse(await fs.readFile(`${server.scansDir}/${rows[0]!.filename.replace(/\.glb$/, '.json')}`, 'utf8')) as {
      detections: Array<{ label: string }>
      capturedAt: string
    }
    assertEquals(sidecar.detections.map((detection) => detection.label), ['armchair'])
    assertEquals(sidecar.capturedAt, '2026-12-04T10:00:00.000Z', 'the capture time is the capture\'s, not the resave\'s')
  } finally {
    await server.stop()
  }
})

test('a resave whose finalize failed is taken back by the delete the Quest app sends, and the scan is as it was', async () => {
  const server = await startServer()
  try {
    const { first, scanId, second } = await stopEditResave(server)
    // ScanCapture.Resave when the finalize is refused: "The new copy names no session yet, so it goes, and the earlier copy
    // stays as it was." The scan is not gone, so the answer is withdrawal.json's `restored`, not one it counts as gone.
    const removed = await server.send('DELETE', `/scans/${encodeURIComponent(second.body.filename!)}`)
    assert(isRestored(removed.status), `${removed.status} ${removed.text}`)
    assertEquals((removed.json as { restored?: boolean }).restored, true)

    const world = await readWorld(server)
    const row = world.scans.find((scan) => scan.scanId === scanId)
    assert(row, `the scan ${scanId} is still listed`)
    assertEquals(row.filename, first)
    assertEquals(patchesOf(world, scanId).map((patch) => patch.label), ['Couch'])
    assertEquals(commentsOf(world, scanId).length, 1)
    const stored = await fs.readFile(`${server.scansDir}/${first}`)
    assertEquals(stored.length, 600, 'the earlier copy is back')
    const sidecar = JSON.parse(await fs.readFile(`${server.scansDir}/${first.replace(/\.glb$/, '.json')}`, 'utf8')) as {
      detections: Array<{ label: string }>
    }
    assertEquals(sidecar.detections.map((detection) => detection.label), ['sofa'])

    // Asked again, the delete is a delete: the copy that came back is the scan, and it goes with what was made of it.
    const again = await server.send('DELETE', `/scans/${encodeURIComponent(first)}`)
    assertEquals(again.status, 200, again.text)
    const after = await readWorld(server)
    assertEquals(after.scans.filter((scan) => scan.scanId === scanId).length, 0)
    const left = await fs.readdir(server.scansDir, { recursive: true })
    assertEquals(left.filter((name) => String(name).includes(first.replace(/\.glb$/, ''))), [], 'no copy of the scan is left anywhere')
  } finally {
    await server.stop()
  }
})

test('a withdrawal right after a resave deletes the scan and the copy it replaced', async () => {
  const server = await startServer()
  try {
    const { sessionId, second } = await stopEditResave(server)
    const resaved = second.body.filename!
    await finalize(server, sessionId, resaved)
    // ScanCapture.WithdrawConsent sends both, and keeps each until the server confirms it (withdrawal.json's `status`).
    // Inside the window the scan's delete puts the replaced copy back (`restored`): not gone, so the client asks again.
    const scan = await server.send('DELETE', `/scans/${encodeURIComponent(resaved)}`)
    assert(isRestored(scan.status), `${scan.status} ${scan.text}`)
    const session = await server.send('DELETE', `/sessions/${sessionId}?withScans=1`)
    assertEquals(session.status, 200, session.text)
    const again = await server.send('DELETE', `/scans/${encodeURIComponent(resaved)}`)
    assert(WITHDRAWAL.reply.status.includes(again.status), `asked again, the scan is gone: ${again.status} ${again.text}`)

    const world = await readWorld(server)
    assertEquals(world.scans.length, 0, 'no scan of the withdrawn session is listed')
    const left = (await fs.readdir(server.scansDir, { recursive: true })).map(String)
    assertEquals(left.filter((name) => name.endsWith('.glb') || name.endsWith('.json')), [], `nothing of the capture is left: ${left.join(', ')}`)
  } finally {
    await server.stop()
  }
})

test('an upload naming a session that is still open, or none, is a scan of its own as before', async () => {
  const server = await startServer()
  try {
    const sessionId = await openSession(server)
    const a = await upload(server, 'phone-autosave.glb', glbBytes(600, 1), sidecarOf(sessionId, 'sofa'))
    const b = await upload(server, 'phone-autosave.glb', glbBytes(700, 3), sidecarOf(sessionId, 'sofa'))
    const c = await upload(server, 'no-session.glb', glbBytes(800, 4), { detections: [] })
    for (const reply of [a, b, c]) assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertEquals(new Set([a.body.filename, b.body.filename, c.body.filename]).size, 3)
    assertEquals(b.body.replaced, undefined)
    assertEquals((await readWorld(server)).scans.length, 3)
  } finally {
    await server.stop()
  }
})

test('a take-back that reaches a restarted server inside the window still puts the earlier copy back, and deletes nothing', async () => {
  const server = await startServer()
  let restarted: RunningServer | null = null
  try {
    const { first, scanId, second } = await stopEditResave(server)
    assertEquals(second.body.filename, first, 'the resave was stored over the scan')
    // The server stops between the resave and the app's one take-back delete: a deploy, a crash, a reload.
    await server.stop(true)
    restarted = await startServer({}, { root: server.root })

    const removed = await restarted.send('DELETE', `/scans/${encodeURIComponent(first)}`)
    assert(isRestored(removed.status), `${removed.status} ${removed.text}`)
    assertEquals((removed.json as { restored?: boolean }).restored, true)
    const world = await readWorld(restarted)
    const row = world.scans.find((scan) => scan.scanId === scanId)
    assert(row, `the scan ${scanId} is still listed`)
    assertEquals(patchesOf(world, scanId).map((patch) => patch.label), ['Couch'])
    assertEquals(commentsOf(world, scanId).length, 1)
    assertEquals((await fs.readFile(`${restarted.scansDir}/${first}`)).length, 600, 'the earlier copy is back')

    // Asked again, the delete is a delete.
    const again = await restarted.send('DELETE', `/scans/${encodeURIComponent(first)}`)
    assertEquals(again.status, 200, again.text)
    const left = (await fs.readdir(restarted.scansDir, { recursive: true })).map(String)
    assertEquals(left.filter((name) => name.includes(first.replace(/\.glb$/, ''))), [], `no copy of the scan is left: ${left.join(', ')}`)
  } finally {
    await (restarted ?? server).stop()
  }
})

test('a client that withdraws the scan by name alone, as withdrawal.json says, is not told it is gone until it is', async () => {
  const server = await startServer()
  try {
    const { sessionId, first, second } = await stopEditResave(server)
    await finalize(server, sessionId, second.body.filename!)
    // An answer in `status` means gone; one in `pending` or `restored` is asked again, as "any other answer" is.
    const answers: number[] = []
    while (answers.length < 40) {
      const reply = await server.send('DELETE', `/scans/${encodeURIComponent(first)}`)
      answers.push(reply.status)
      if (WITHDRAWAL.reply.status.includes(reply.status)) break
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    assert(isRestored(answers[0]!), `the first delete put the earlier copy back: ${answers.join(', ')}`)
    assert(!WITHDRAWAL.reply.status.includes(answers[0]!) && !WITHDRAWAL.reply.pending.includes(answers[0]!), 'which is neither gone nor pending')
    assert(WITHDRAWAL.reply.status.includes(answers.at(-1)!), `asked again until it was gone: ${answers.join(', ')}`)
    assertEquals((await readWorld(server)).scans.length, 0, 'the scan is gone when the client is told so')
    const left = (await fs.readdir(server.scansDir, { recursive: true })).map(String)
    assertEquals(left.filter((name) => name.includes(first.replace(/\.glb$/, ''))), [], `no copy of the scan is left: ${left.join(', ')}`)
  } finally {
    await server.stop()
  }
})

test('a resave from a Quest that numbers its tags, or one carrying other geometry, is a scan of its own', async () => {
  const server = await startServer()
  try {
    // A Quest built before stable ids: its tags are keyed by label and place, which a deleted tag moves.
    const numbered = await openSession(server)
    const a = await upload(server, 'quest-scan.glb', glbBytes(600, 1), sidecarOf(numbered, 'sofa', 'sofa_001'))
    await finalize(server, numbered, a.body.filename!)
    const b = await upload(server, 'quest-scan.glb', glbBytes(900, 2), sidecarOf(numbered, 'armchair', 'sofa_001'))
    assertEquals(b.status, 200, JSON.stringify(b.body))
    assert(b.body.filename !== a.body.filename, 'stored under a name of its own')
    assertEquals(b.body.replaced, undefined)

    // The same session with more of the room in it: not the capture the scan holds.
    const grown = await openSession(server)
    const c = await upload(server, 'phone-autosave.glb', glbBytes(600, 1), sidecarOf(grown, 'sofa', SOFA_ID, 3))
    await finalize(server, grown, c.body.filename!)
    const d = await upload(server, 'phone-autosave.glb', glbBytes(900, 2), sidecarOf(grown, 'sofa', SOFA_ID, 8))
    assertEquals(d.status, 200, JSON.stringify(d.body))
    assert(d.body.filename !== c.body.filename, 'stored under a name of its own')
    assertEquals(d.body.replaced, undefined)

    assertEquals((await readWorld(server)).scans.length, 4)
    assertEquals((await fs.readFile(`${server.scansDir}/${a.body.filename}`)).length, 600, 'the earlier scans are as they were')
    assertEquals((await fs.readFile(`${server.scansDir}/${c.body.filename}`)).length, 600)
  } finally {
    await server.stop()
  }
})

// ── Things follow their scans ──

/** A second tag's objectId, as a Quest with stable ids mints it. */
const LAMP_ID = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'

/** What the Quest app sends for a capture of a sofa and a lamp, or of the sofa alone once the lamp's tag is deleted. */
const furnished = (sessionId: string, objectIds: readonly string[]): Record<string, unknown> => ({
  ...sidecarOf(sessionId, 'sofa'),
  detections: objectIds.map((objectId) => ({ objectId, label: objectId === SOFA_ID ? 'sofa' : 'lamp', worldPos: [1, 0, 2], confidence: 0.9 })),
  detectionCount: objectIds.length,
})

test('a resave that drops a tag takes what Things took from it, once the take-back window has ended', async () => {
  const first = await startServer()
  let server = first
  try {
    const sessionId = await openSession(server)
    const sent = await upload(server, 'quest-scan.glb', glbBytes(600, 1), furnished(sessionId, [SOFA_ID, LAMP_ID]))
    assertEquals(sent.status, 200, JSON.stringify(sent.body))
    const name = sent.body.filename!
    await finalize(server, sessionId, name)
    const scanId = (await readWorld(server)).scans.find((scan) => scan.filename === name)!.scanId
    await server.stop(true)

    // What a thing-correspondence run files (a Thing and its sighting for each tag), and a person's edit of the lamp's Thing.
    const worldPath = `${first.root}/worlds/default.json`
    const world = JSON.parse(await fs.readFile(worldPath, 'utf8')) as WorldProject
    const at = '2026-12-04T10:00:00.000Z'
    const filed = [['sofa', SOFA_ID], ['lamp', LAMP_ID]] as const
    world.things = filed.map(([label, objectId]) => ({
      thingId: `thing-${label}`, worldId: world.worldId, projectId: null, areaId: null, canonicalLabel: label,
      representativeTargetId: `${scanId}:${objectId}:lod`, position: { x: 1, y: 0, z: 2 }, firstSeenScanId: scanId, lastSeenScanId: scanId,
      observationIds: [`obs-${label}`], createdAt: at, updatedAt: at, origin: 'matcher',
    }))
    world.thingObservations = filed.map(([label, objectId]) => ({
      observationId: `obs-${label}`, thingId: `thing-${label}`, scanId, projectId: null, areaId: null, sessionId, targetId: `${scanId}:${objectId}:lod`,
      label, canonicalLabel: label, confidence: 0.9, worldPos: { x: 1, y: 0, z: 2 }, observedAt: at, origin: 'matcher',
    }))
    world.editPatches = [{
      patchId: 'patch-lamp', worldId: world.worldId, scanId, targetId: 'thing-lamp', scope: 'thing', label: 'Reading lamp', createdAt: at,
    }]
    await fs.writeFile(worldPath, JSON.stringify(world))

    server = await startServer({}, { root: first.root })
    // The lamp's tag is deleted on the headset and the scan sent again.
    const resent = await upload(server, 'quest-scan.glb', glbBytes(900, 2), furnished(sessionId, [SOFA_ID]))
    assertEquals([resent.body.filename, resent.body.replaced], [name, true], JSON.stringify(resent.body))
    await finalize(server, sessionId, name)
    const inWindow = await readWorld(server)
    assertEquals((inWindow.things ?? []).map((thing) => thing.thingId), ['thing-sofa', 'thing-lamp'], 'a take-back could still bring the lamp back')
    await server.stop(true)

    // The window ends while the server is down.
    const recordPath = `${first.root}/scans/.replaced/${name}.kept`
    const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as Record<string, unknown>
    await fs.writeFile(recordPath, JSON.stringify({ ...record, keptUntil: 0 }))
    server = await startServer({}, { root: first.root })
    const after = await readWorld(server)
    assertEquals((after.things ?? []).map((thing) => thing.thingId), ['thing-sofa'])
    assertEquals((after.thingObservations ?? []).map((sighting) => sighting.thingId), ['thing-sofa'])
    assertEquals(after.editPatches.filter((patch) => patch.scope === 'thing'), [], 'the lamp\'s edit goes with it')
  } finally {
    await server.stop()
  }
})

// ── Whose scan, and its photo crops ──────────────────────────────────────────

const SESSION_SECRET = 'scan-resave-route-test-secret'
/** Sign-in on, with an issuer on a port fetch refuses, so discovery fails at once and nothing leaves the machine. */
const SIGN_IN_ON: Record<string, string> = {
  PORTAL_OIDC_ENABLED: '1',
  OIDC_ISSUER_URL: 'http://127.0.0.1:9',
  PORTAL_OIDC_ALLOWED_EMAILS: 'owner@example.com,other@example.com',
  SESSION_SECRET,
}

const bearerOf = (sub: string, email: string): Promise<string> =>
  signSession({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600 }, SESSION_SECRET)

/** A GLB whose one node names a photo crop as the exporter does: `<sent name's stem>.crops/<objectId>.jpg`. */
function glbNamingCrop(objectId: string): Uint8Array<ArrayBuffer> {
  const gltf = { asset: { version: '2.0' }, nodes: [{ name: objectId, extras: { objectId, thumbnailUrl: `quest-scan.crops/${objectId}.jpg` } }] }
  let json = new TextEncoder().encode(JSON.stringify(gltf))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  json = padded
  const out = new Uint8Array(new ArrayBuffer(20 + json.length))
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, out.length, true)
  view.setUint32(12, json.length, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.set(json, 20)
  return out
}

/** A JPEG's first bytes, then `fill`: the server checks the signature and nothing else. */
const jpeg = (fill: number): Uint8Array<ArrayBuffer> => new Uint8Array([0xff, 0xd8, 0xff, fill, fill, fill])

/** POST /upload-scan with one tag's crop, signed in as `bearer`. */
async function uploadWithCrop(server: RunningServer, bearer: string, sidecar: Record<string, unknown>, crop: Uint8Array<ArrayBuffer>): Promise<Uploaded> {
  const form = new FormData()
  form.append('file', new Blob([glbNamingCrop(SOFA_ID)], { type: 'model/gltf-binary' }), 'quest-scan.glb')
  form.append('metadata', JSON.stringify(sidecar))
  form.append(`crop:${SOFA_ID}`, new Blob([crop], { type: 'image/jpeg' }), `${SOFA_ID}.jpg`)
  const res = await fetch(`${server.base}/upload-scan`, {
    method: 'POST', body: form, headers: { authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  return { status: res.status, body: await res.json() as Uploaded['body'] }
}

test('a scan sent again keeps its owner and takes the new photo crops, another account\'s upload replaces nothing, and a take-back brings the earlier picture back', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const owner = await bearerOf('portal-user-1', 'owner@example.com')
    const other = await bearerOf('portal-user-2', 'other@example.com')
    const opened = await server.send('POST', '/sessions', {}, { bearer: owner })
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json as { sessionId: string }

    const first = await uploadWithCrop(server, owner, sidecarOf(sessionId, 'sofa'), jpeg(1))
    assertEquals(first.status, 200, JSON.stringify(first.body))
    const firstName = first.body.filename!
    const stem = firstName.replace(/\.glb$/, '')
    const finalized = await server.send('POST', `/sessions/${sessionId}/finalize`, { glbFilename: firstName, detectionCount: 1, poseCount: 3 }, { bearer: owner })
    assertEquals(finalized.status, 200, finalized.text)

    const cropPath = `${server.scansDir}/${stem}.crops/${SOFA_ID}.jpg`
    const ownerOfScan = async (): Promise<unknown> => (JSON.parse(await fs.readFile(`${server.scansDir}/${stem}.json`, 'utf8')) as { owner?: unknown }).owner

    // Another account naming the same session is refused: the walk is its owner's to name (main.ts madeByAnotherAccount).
    const refused = await uploadWithCrop(server, other, sidecarOf(sessionId, 'armchair'), jpeg(2))
    assertEquals([refused.status, refused.body.error], [403, 'Only the owner of this walk can add a scan to it.'])
    // A walk whose record names no owner (one opened while sign-in was off) any account may name. Its upload is a scan of
    // its own and nothing of the first one changes.
    const walkRecord = `${server.scansDir}/sessions/${sessionId}/session.json`
    const recorded = await fs.readFile(walkRecord, 'utf8')
    const { owner: _walkOwner, ...unowned } = JSON.parse(recorded) as Record<string, unknown>
    await fs.writeFile(walkRecord, JSON.stringify(unowned))
    const foreign = await uploadWithCrop(server, other, sidecarOf(sessionId, 'armchair'), jpeg(2))
    await fs.writeFile(walkRecord, recorded)
    assertEquals(foreign.status, 200, JSON.stringify(foreign.body))
    assertEquals(foreign.body.replaced, undefined)
    assert(foreign.body.filename !== firstName, 'stored beside it')
    assertEquals(await fs.readFile(cropPath), Buffer.from(jpeg(1)), 'the first scan keeps its picture')
    assertEquals(await ownerOfScan(), { sub: 'portal-user-1', email: 'owner@example.com' })

    // The owner's resave is stored over it: the new picture, under the scan's name, and the same owner.
    const second = await uploadWithCrop(server, owner, sidecarOf(sessionId, 'armchair'), jpeg(3))
    assertEquals([second.body.filename, second.body.replaced], [firstName, true], JSON.stringify(second.body))
    assertEquals(await fs.readFile(cropPath), Buffer.from(jpeg(3)))
    const stored = await fs.readFile(`${server.scansDir}/${firstName}`)
    const json = JSON.parse(stored.subarray(20, 20 + stored.readUInt32LE(12)).toString('utf8')) as { nodes: Array<{ extras: { thumbnailUrl?: string } }> }
    assertEquals(json.nodes[0]!.extras.thumbnailUrl, `${stem}.crops/${SOFA_ID}.jpg`, 'the GLB names the crop under the scan\'s name')
    const served = await fetch(`${server.base}/scans/${stem}.crops/${SOFA_ID}.jpg`, { headers: { authorization: `Bearer ${owner}` } })
    assertEquals(new Uint8Array(await served.arrayBuffer()), jpeg(3))
    assertEquals(await ownerOfScan(), { sub: 'portal-user-1', email: 'owner@example.com' })

    // Taken back: the earlier copy, its picture with it. Deleted again: nothing of it stays, aside or not.
    const takenBack = await server.send('DELETE', `/scans/${encodeURIComponent(firstName)}`, undefined, { bearer: owner })
    assert(isRestored(takenBack.status), `${takenBack.status} ${takenBack.text}`)
    assertEquals(await fs.readFile(cropPath), Buffer.from(jpeg(1)))
    const deleted = await server.send('DELETE', `/scans/${encodeURIComponent(firstName)}`, undefined, { bearer: owner })
    assertEquals(deleted.status, 200, deleted.text)
    const left = (await fs.readdir(server.scansDir, { recursive: true })).map(String)
    assertEquals(left.filter((name) => name.includes(stem) && !name.startsWith('sessions')), [], 'no copy of the scan or its picture is left')
  } finally {
    await server.stop()
  }
})

test('resends under new names do not grow a scan\'s sidecar past the metadata bound: past it the earlier sidecar stays, its owner and Place with it', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const owner = await bearerOf('portal-user-1', 'owner@example.com')
    const place = await server.send('POST', '/projects', { name: 'Flat' }, { bearer: owner })
    assertEquals(place.status, 201, place.text)
    const { projectId } = place.json as { projectId: string }
    const opened = await server.send('POST', '/sessions', {}, { bearer: owner })
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json as { sessionId: string }

    const first = await uploadWithCrop(server, owner, { ...sidecarOf(sessionId, 'sofa'), projectId }, jpeg(1))
    assertEquals(first.status, 200, JSON.stringify(first.body))
    const firstName = first.body.filename!
    const finalized = await server.send('POST', `/sessions/${sessionId}/finalize`, { glbFilename: firstName, detectionCount: 1, poseCount: 3 }, { bearer: owner })
    assertEquals(finalized.status, 200, finalized.text)
    const sidecarText = (): Promise<string> => fs.readFile(`${server.scansDir}/${firstName.replace(/\.glb$/, '.json')}`, 'utf8')

    // Each resend is short enough to read, and carries a long field under a name the earlier copies did not use. The merge
    // keeps every field of the earlier sidecar, so two of them come to more than the bound together.
    const pad = 'x'.repeat(Math.ceil(MAX_CHECKED_METADATA_CHARS * 0.55))
    const resent = await uploadWithCrop(server, owner, { ...sidecarOf(sessionId, 'armchair'), padOne: pad }, jpeg(2))
    assertEquals([resent.status, resent.body.filename, resent.body.replaced], [200, firstName, true], JSON.stringify(resent.body))
    const once = JSON.parse(await sidecarText()) as Record<string, unknown>
    assertEquals([once['padOne'] === pad, once['replacements']], [true, 1], 'a resend within the bound is merged as before')

    const again = await uploadWithCrop(server, owner, { ...sidecarOf(sessionId, 'table'), padTwo: pad }, jpeg(3))
    assertEquals([again.status, again.body.filename, again.body.replaced], [200, firstName, true], 'answered as stored, so the phone does not send it again')
    const text = await sidecarText()
    assert(text.length <= MAX_CHECKED_METADATA_CHARS, `${text.length} characters on disk`)
    const kept = JSON.parse(text) as Record<string, unknown>
    assertEquals(kept['padTwo'], undefined, 'the resend that would pass the bound is not merged')
    assertEquals((kept['detections'] as Array<{ label: string }>)[0]?.label, 'armchair', 'the earlier sidecar stays as it was')
    assertEquals(kept['owner'], { sub: 'portal-user-1', email: 'owner@example.com' })
    assertEquals(kept['projectId'], projectId)
    assertEquals(kept['replacements'], 2, 'and still counts the resend')
  } finally {
    await server.stop()
  }
})
