import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Hono } from 'hono'
import sharp from 'sharp'
import { OBSERVATIONS_PATH as path, type FieldObservation, type ObservationReceipt } from '../../../src/shared/field-observation.ts'
import { previewOf, validObservation } from '../../../server/observations/evidence.ts'
import { registerObservations } from '../../../server/observations/routes.ts'
import { ObservationStore } from '../../../server/observations/store.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const example: FieldObservation = {
  id: '776600aa-bbff-4411-8866-123456abcdef',
  capturedAt: 100, updatedAt: 120, title: 'Kitchen valve', note: 'Inlet at left',
  room: 'Personal room', project: 'Private project',
  checklist: [{ id: 'check1', text: 'Private instructions', review: 'needed' }],
}
const item = path + '/' + example.id
const owner = { sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL }
const headers = { 'X-Scan-Owner': encodeURIComponent(owner.sub) }

test('a lost acknowledgement survives restart, routes check the current session and a different login sees no evidence', async t => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-field-'))
  const second = 'other@example.com'
  const env = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, second].join(',') }
  const mine = { bearer: await companionSession(), headers }
  const other = { bearer: await companionSession(second), headers: { 'X-Scan-Owner': encodeURIComponent('sub-' + second) } }
  let server = await startServer(env, undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await rm(appDir, { force: true, recursive: true })
  })
  assert.equal((await server.get(path, { headers })).status, 401)
  assert.equal((await server.get(path, { headers, token: mine.bearer })).status, 401)
  assert.equal((await server.post(path, example, { bearer: mine.bearer })).status, 403)
  assert.equal((await server.post(path, example, { bearer: other.bearer, headers })).status, 403)
  const initial = await server.post(path, example, mine)
  assert.equal(initial.status, 200, initial.text)
  assert.match(initial.headers.get('cache-control')!, /no-store/)
  const receipt = initial.json<ObservationReceipt>()
  assert.equal(receipt.updatedAt, example.updatedAt)
  assert.equal(receipt.id, example.id)
  await server.stop()
  server = await startServer(env, undefined, { appDir })
  assert.deepEqual((await server.post(path, example, mine)).json(), receipt)
  assert.deepEqual((await server.get(item, mine)).json(), { observation: example, receivedAt: receipt.receivedAt })
  assert.deepEqual((await server.get(path, other)).json(), { observations: [] })
  assert.equal((await server.get(item, other)).status, 404)
  assert.equal((await server.get(item + '/preview', other)).status, 404)
  assert.equal((await server.post(item + '/share', { updatedAt: 120 }, other)).status, 404)
  assert.equal((await server.request('DELETE', item + '?updatedAt=120', other)).status, 409)
  assert.equal((await server.post(path, { ...example, title: 'Second owner' }, other)).status, 200)
  assert.deepEqual((await server.get(item, mine)).json(), { observation: example, receivedAt: receipt.receivedAt })
  assert.equal((await server.post(path, { ...example, updatedAt: 110 }, mine)).status, 409)
  assert.equal((await server.post(path, { ...example, note: 'Conflicting edit' }, mine)).status, 409)
  assert.equal((await server.post(path, { ...example, capturedAt: 101, updatedAt: 150 }, mine)).status, 409)
  assert.equal((await server.request('DELETE', item, mine)).status, 400)
  assert.equal((await server.request('DELETE', item + '?updatedAt=119', mine)).status, 409)
  assert.equal((await server.get(item, mine)).status, 200)
  assert.equal((await server.request('DELETE', item + '?updatedAt=120', mine)).status, 200)
  assert.equal((await server.post(path, { ...example, updatedAt: 130 }, mine)).status, 409)
  assert.equal((await server.get(item, mine)).status, 404)
  assert.equal((await server.get(item, other)).status, 200)
})

test('delete-all erases every account\'s captures, those of one off the allowlist too, and a late retry restores none', async t => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-field-clear-'))
  const second = 'other@example.com'
  const allowing = (...emails: string[]) => ({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: emails.join(',') })
  const mine = { bearer: await companionSession(), headers }
  const other = { bearer: await companionSession(second), headers: { 'X-Scan-Owner': encodeURIComponent('sub-' + second) } }
  let server = await startServer(allowing(TEST_EMAIL, second), undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await rm(appDir, { force: true, recursive: true })
  })
  const clear = () => server.request('DELETE', '/scans?confirm=delete-all', { bearer: mine.bearer })
  // None was ever sent: no database is made for it.
  const none = await clear()
  assert.deepEqual([none.status, none.json<{ observations: number }>().observations], [200, 0], none.text)
  const file = join(server.scansDir, '.field-observations', 'observations.sqlite')
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal((await server.post(path, example, mine)).status, 200)
  assert.equal((await server.post(path, { ...example, note: 'Spoken by the second account', audio: 'data:audio/aac;base64,AQID' }, other)).status, 200)
  await server.stop()
  server = await startServer(allowing(TEST_EMAIL), undefined, { appDir })
  assert.equal((await server.request('DELETE', item + '?updatedAt=120', other)).status, 401, 'an account taken off the allowlist deletes nothing itself')
  assert.ok((await readFile(file)).includes('Spoken by the second account'))
  const cleared = await clear()
  assert.deepEqual([cleared.status, cleared.json<{ observations: number }>().observations], [200, 2], cleared.text)
  assert.equal((await server.get(item, mine)).status, 404)
  assert.equal((await server.post(path, example, mine)).status, 409)
  const left = await readFile(file)
  for (const said of ['Spoken by the second account', 'AQID', example.title]) assert.equal(left.includes(said), false, said)
})

test('captures are erased one at a time: what went before one that cannot be erased stays erased, and asking again erases the rest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-forget-'))
  const store = new ObservationStore(dir)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const saved = ['one', 'two', 'three'].map(name => ({ sub: 'sub-' + name, email: name + '@example.com' }))
  for (const by of saved) assert.ok(store.save(by, example, 1))
  const left = () => saved.map(by => store.list(by).length)
  // One write for all of them needs room on the disk for a copy of them all, and undoes everything when it fails.
  const other = new DatabaseSync(join(dir, '.field-observations', 'observations.sqlite'))
  other.exec("CREATE TRIGGER full BEFORE UPDATE OF entry ON inbox WHEN OLD.subject = 'sub-two' BEGIN SELECT RAISE(ABORT, 'full'); END")
  assert.throws(() => store.forgetAll(), /full/)
  assert.deepEqual(left(), [0, 1, 1])
  other.exec('DROP TRIGGER full')
  other.close()
  assert.equal(store.forgetAll(), 2)
  assert.deepEqual(left(), [0, 0, 0])
})

test('a link reads only the preview and expires, rotates, revokes or closes on edits, deletion or lost eligibility', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-link-'))
  const store = new ObservationStore(dir)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  let now = 1000
  let enabled = true
  const app = new Hono()
  registerObservations(app, {
    store, now: () => now, allowed: email => enabled && email === owner.email,
    owner: async c => c.req.header('Authorization') === 'session' ? owner : null,
    matches: c => c.req.header('X-Scan-Owner') === headers['X-Scan-Owner'],
  })
  const post = (url: string, data: unknown, session = true) => app.request(url, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', ...session ? { Authorization: 'session', ...headers } : {} },
  })
  const upload = { ...example, audio: 'data:audio/aac;base64,AQID', media: 'data:video/mp4;base64,AgME' }
  const share = async (updatedAt = 120) => {
    const response = await post(item + '/share', { updatedAt, minutes: 1 })
    assert.equal(response.status, 200)
    const { path, expiresAt } = await response.json() as { path: string; expiresAt: number }
    const [view, secret] = path.split('#')
    assert.equal(expiresAt, now + 60_000)
    const html = await app.request(view!)
    assert.ok(!((await html.text()).includes(secret!)))
    assert.match(html.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
    return () => post(view!, { secret }, false)
  }
  assert.equal((await post(path, upload)).status, 200)
  assert.equal((await post(item + '/share', { updatedAt: 100 })).status, 409)
  assert.equal((await post(item + '/share', { updatedAt: 120, minutes: 1441 })).status, 400)
  const first = await share()
  now += 2
  await post(path, upload)
  const shared = await first()
  assert.match(shared.headers.get('cache-control')!, /no-store/)
  assert.deepEqual(await shared.json(), { title: upload.title, note: upload.note })
  const next = await share()
  assert.equal((await first()).status, 404)
  enabled = false
  assert.equal((await next()).status, 404)
  enabled = true
  now += 60_000
  assert.equal((await next()).status, 404)
  const third = await share()
  const options = { method: 'DELETE', headers: { Authorization: 'session', ...headers } }
  assert.equal((await app.request(item + '/share', options)).status, 200)
  assert.equal((await third()).status, 404)
  const fourth = await share()
  const edit = { ...upload, updatedAt: 121, title: 'Edited' }
  const write = path + '?baseUpdatedAt=120'
  assert.equal((await post(path, edit)).status, 409)
  assert.equal((await post(path + '?baseUpdatedAt=bad', edit)).status, 400)
  const accepted = await post(write, edit)
  assert.equal(accepted.status, 200)
  now += 1
  assert.deepEqual(await (await post(write, edit)).json(), await accepted.json())
  assert.equal((await post(write, { ...edit, updatedAt: 999, title: 'Stale offline edit' })).status, 409)
  assert.equal(store.read(owner, example.id, now)?.observation.title, 'Edited')
  assert.equal((await fourth()).status, 404)
  assert.equal(store.issue(owner, upload.id, upload.updatedAt, { title: 'Late preview' }, now + 1000), null)
  const fifth = await share(121)
  assert.equal((await app.request(item + '?updatedAt=120', options)).status, 409)
  assert.equal((await fifth()).status, 200)
  assert.equal((await app.request(item + '?updatedAt=121', options)).status, 200)
  assert.equal((await fifth()).status, 404)
})

test('shareable photograph is upright with flattened markup and without the source metadata', async () => {
  const original = await sharp({ create: { width: 100, height: 150, channels: 3, background: '#fff' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const photo = { ...example, media: 'data:image/jpeg;base64,' + original.toString('base64') }
  const marked: FieldObservation = { ...photo, marks: [
    { kind: 'circle', x: 0.5, y: 0.5, x2: 0.6, y2: 0.7 },
    { kind: 'arrow', x: 0.1, y: 0.5, x2: 0.9, y2: 0.5 },
  ] }
  assert.ok(validObservation(marked))
  const preview = await previewOf(marked)
  assert.notEqual((await previewOf(photo)).photo, preview.photo)
  const output = sharp(Buffer.from(preview.photo!.split(',')[1]!, 'base64'))
  const { width, height, exif, icc } = await output.metadata()
  assert.deepEqual([width, height, exif, icc], [150, 100, undefined, undefined])
  assert.deepEqual(Object.keys(preview).sort(), ['note', 'photo', 'title'])
})

test('invalid evidence, private field injection and duplicate tasks are refused', () => {
  assert.ok(validObservation(example))
  for (const fields of [
    { title: '' }, { title: 'a'.repeat(181) }, { note: 'x'.repeat(4001) }, { capturedAt: 130 },
    { id: 'not-a-uuid' }, { owner }, { media: 'data:image/jpeg;base64,AQID' }, { audio: 'not-audio' },
    { media: 'data:text/html;base64,SGk=' }, { checklist: [...example.checklist, ...example.checklist] },
    { checklist: [{ ...example.checklist[0], review: 'done' }] },
    { marks: [{ kind: 'arrow', x: 1, y: 1, x2: 0, y2: 0 }] },
    { media: 'data:image/jpeg;base64,/9j/', marks: [{ kind: 'circle', x: -1, y: 1, x2: 0, y2: 0 }] },
  ]) assert.equal(validObservation({ ...example, ...fields }), false)
})

test('a brief compares only explicitly selected revisions of the same account, with no raw media or implied job completion', async t => {
  const otherEmail = 'second@example.com'
  const s = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, otherEmail].join(',') })
  t.after(() => s.stop())
  const me = { headers, bearer: await companionSession() }
  const other = { bearer: await companionSession(otherEmail), headers: { 'X-Scan-Owner': encodeURIComponent('sub-' + otherEmail) } }
  const discovery = (await s.get('/api/scan/v1')).json<{ links: Record<string, string> }>()
  const brief = path + '/brief'
  assert.equal(discovery.links.observationBrief, brief)
  const schema = (await s.get('/api/scan/v1/openapi.json')).json<{ paths: Record<string, unknown> }>()
  assert.ok(schema.paths[brief])
  const previous = { ...example, title: 'Earlier', checklist: [{ id: 'a1', text: 'Valve label', review: 'needed' }] }
  const latest = {
    ...example, id: '11111111-1111-4111-8111-111111111111', capturedAt: 140, updatedAt: 145,
    title: 'Latest', media: 'data:video/webm;base64,AQID',
    checklist: [
      { id: 'b1', text: 'Valve label', review: 'verified' },
      { id: 'b2', text: 'Overview', review: 'attached' },
      { id: 'b3', text: 'Pipe joint', review: 'needed' },
    ],
  }
  const a = (await s.post(path, previous, me)).json<ObservationReceipt>()
  const b = (await s.post(path, latest, me)).json<ObservationReceipt>()
  assert.equal((await s.post(brief, { receipts: [a] }, other)).status, 404)
  for (const receipts of [[], [a, a], [a, a, b], [{ ...a, id: 'not a receipt' }]]) {
    assert.equal((await s.post(brief, { receipts }, me)).status, 400)
  }
  assert.equal((await s.post(brief, { receipts: [{ ...b, updatedAt: 144 }] }, me)).status, 409)
  assert.equal((await s.post(brief, { receipts: [{ ...a, receivedAt: 0 }] }, me)).status, 409)
  const only = await s.post(brief, { receipts: [a] }, me)
  assert.ok(!only.text.includes('Latest'))
  const pair = await s.post(brief, { receipts: [b, a] }, me)
  assert.equal(pair.status, 200, pair.text)
  const result = pair.json<import('../../../src/shared/field-observation.ts').ObservationBrief>()
  assert.equal(result.sources[0]!.id, a.id)
  assert.equal(result.sources[1]!.id, b.id)
  assert.deepEqual(result.sources[1]!.counts, { open: 1, documented: 1, approved: 1 })
  assert.ok(result.draft.includes('Open [A] → Approved [B]'))
  assert.ok(result.draft.includes('Capture next — Pipe joint [B]'))
  assert.ok(!result.draft.includes('Capture next — Valve label [A]'))
  assert.match(result.draft, /does not certify completed work/)
  for (const privateText of [latest.media, latest.note!, latest.room!, latest.project!, TEST_EMAIL]) {
    assert.ok(!pair.text.includes(privateText))
  }
})

test('open servers keep the field inbox closed and do not advertise a saved account', async t => {
  const s = await startServer()
  t.after(() => s.stop())
  const headers = { 'X-Scan-Owner': 'none' }
  assert.equal((await s.post(path, example, { headers })).status, 401)
  assert.equal((await s.get(path, { headers })).status, 401)
  assert.ok(!(await s.get('/api/scan/v1')).text.includes('observations'))
})

test('one pair link grants only the two reviewed renditions, never their notes, and either edit invalidates it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-pair-'))
  const store = new ObservationStore(dir)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  let now = 1234
  const app = new Hono()
  const other = { sub: 'second', email: 'other@example.com' }
  registerObservations(app, {
    store, now: () => now, allowed: email => [owner.email, other.email].includes(email),
    owner: async c => c.req.header('Authorization') === 'session' ? owner :
      c.req.header('Authorization') === 'other' ? other : null,
    matches: (c, account) => decodeURIComponent(c.req.header('X-Scan-Owner')!) === account.sub,
  })
  const post = (url: string, data: unknown, user = 'session') => app.request(url, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', Authorization: user,
      'X-Scan-Owner': encodeURIComponent(user === 'session' ? owner.sub : other.sub) },
  })
  const raw = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#fff' } }).jpeg().toBuffer()
  const a = { ...example, media: 'data:image/jpeg;base64,' + raw.toString('base64') }
  const b: FieldObservation = { ...a, id: '00000000-bbbb-4555-9888-222222222222',
    marks: [{ kind: 'circle', x: .4, y: .4, x2: .6, y2: .6 }] }
  const aa = await (await post(path, a)).json() as ObservationReceipt
  const bb = await (await post(path, b)).json() as ObservationReceipt
  const refs = { receipts: [aa, bb] }
  const pair = path + '/pair/share'
  const revoke = path + '/pair/revoke'
  const share = async () => {
    const res = await post(pair, refs)
    assert.equal(res.status, 200)
    const grant = await res.json() as { path: string; expiresAt: number }
    assert.equal(grant.expiresAt, now + 3600000)
    const [view, secret] = grant.path.split('#')
    return () => post(view!, { secret }, '')
  }
  assert.equal((await post(pair, refs, '')).status, 401)
  assert.equal((await post(pair, refs, 'other')).status, 404)
  assert.equal((await post(pair, { receipts: [aa, aa] })).status, 400)
  assert.equal((await post(pair, { receipts: [aa, { ...bb, updatedAt: 115 }] })).status, 409)
  assert.equal((await post(pair, { ...refs, title: 'more data' })).status, 400)
  const first = await share()
  const expected = { photos: [(await previewOf(a)).photo, (await previewOf(b)).photo] }
  assert.notEqual(expected.photos[0], expected.photos[1])
  assert.deepEqual(await (await first()).json(), expected)
  await post(revoke, refs, 'other')
  assert.equal((await first()).status, 200)
  const second = await share()
  assert.equal((await first()).status, 404)
  assert.equal((await post(revoke, { receipts: [bb, aa] })).status, 200)
  assert.equal((await second()).status, 404)
  const third = await share()
  now += 3600000
  assert.equal((await third()).status, 404)
  const last = await share()
  await post(path + '?baseUpdatedAt=120', { ...a, media: undefined, updatedAt: 185 })
  assert.equal((await last()).status, 404)
  assert.equal(store.issuePair(owner, refs.receipts, ['a', 'b'], now), null)
  assert.equal((await post(pair, { receipts: [{ id: aa.id, updatedAt: 185 }, bb] })).status, 422)

  // Reusing the same IDs in another account cannot replace, revoke or
  // invalidate this account's pair. A local replay must also leave it intact.
  const savedAgain = await (await post(path + '?baseUpdatedAt=185', { ...a, updatedAt: 200 })).json() as ObservationReceipt
  refs.receipts[0] = savedAgain
  const mine = await share()
  await post(path, { ...a, updatedAt: 200 })
  await post(path, a, 'other')
  await post(path, b, 'other')
  const otherGrant = await post(pair, { receipts: [aa, bb].map(({ id, updatedAt }) => ({ id, updatedAt })) }, 'other')
  assert.equal(otherGrant.status, 200)
  assert.equal((await mine()).status, 200)
  const [view, secret] = ((await otherGrant.json()) as { path: string }).path.split('#')
  assert.ok(store.forget(owner, b.id, b.updatedAt))
  assert.equal((await mine()).status, 404)
  assert.equal((await post(view!, { secret }, '')).status, 200)
})
