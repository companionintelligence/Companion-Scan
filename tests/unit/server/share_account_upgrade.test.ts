import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { WorldMember } from '../../../src/world/types.ts'
import { companionSession, defaultWorldTokens, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const second = 'editor@example.net'
const both = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + second }

test('upgrade retires old links and their keys, isolates new shares and stops all copies of a rotated role', async t => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-upgrade-'))
  let server = await startServer({ AGENT_MCP: '1' }, undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await rm(appDir, { recursive: true, force: true })
  })
  const root = '/worlds/default'
  const opts = { AGENT_MCP: '1', VPS_LOCALIZE: '1' }
  const connect = async (token: string) => (await server.request('POST', '/api/mcp', {
    bearer: token,
    headers: { Accept: 'application/json, text/event-stream' },
    json: { jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
  })).status
  // Only test authorization. An empty query with a current scanner key reaches validation and returns 400.
  const scan = async (bearer: string) => (await server.post('/api/vps/localize', {}, { bearer })).status
  const members = async (): Promise<WorldMember[]> =>
    JSON.parse(await readFile(join(server.worldsDir, 'default.json'), 'utf8')).members
  const share = async (bearer: string) => {
    const r = await server.get(root + '/share', { bearer })
    assert.equal(r.status, 200)
    const links = r.json<{links: Record<string, string>}>().links
    return Object.fromEntries(Object.entries(links).map(([role, url]) => [role, new URL(url).searchParams.get('token')!]))
  }
  const mint = async (token: string) => {
    const res = await server.post(root + '/members', { label: 'walk' }, { token })
    assert.equal(res.status, 201)
    return res.json<{ token: string }>().token
  }
  const project = (await server.post('/projects', { name: 'Private test' })).json<{ projectId: string }>()
  const projectRoot = '/worlds/project-' + project.projectId
  const scanner = async (bearer?: string) => {
    const res = await server.get(projectRoot + '/share', { bearer })
    assert.equal(res.status, 200)
    return new URL(res.json<{ links: { scanner: string } }>().links.scanner).searchParams.get('token')!
  }
  const oldScanner = await scanner()
  const oldEditor = (await server.get(projectRoot + '/share')).json<{links: {editor: string}}>().links.editor
  const privateKey = async (token: string) => {
    const result = await server.post(projectRoot + '/members', { scope: 'facts' }, { token })
    assert.equal(result.status, 201)
    return result.json<{ member: { memberId: string }, token: string }>()
  }
  const legacyPrivate = await privateKey(new URL(oldEditor).searchParams.get('token')!)
  const existing = await privateKey(new URL(oldEditor).searchParams.get('token')!)
  const inherited = await privateKey(new URL(oldEditor).searchParams.get('token')!)
  assert.equal(await connect(legacyPrivate.token), 200)
  const before = await defaultWorldTokens(server)
  const key = await mint(before.editor!)
  const legacy = await members()
  await server.stop()
  // Older Place creators were recorded even when every account received a copy of the exact same link.
  // Scan 0.2.5 recorded neither an issuer nor a parent for keys made via a server link.
  const projectFile = join(server.worldsDir, 'project-' + project.projectId + '.json')
  const place = JSON.parse(await readFile(projectFile, 'utf8'))
  const oldKey = place.members.find((m: WorldMember) => m.memberId === legacyPrivate.member.memberId)
  delete oldKey.madeWith
  assert.equal(oldKey.createdBy, undefined)
  for (const [keyId, subject] of [[existing.member.memberId, 'separate'], [inherited.member.memberId, 'prior']] as const) {
    const row = place.members.find((m: WorldMember) => m.memberId === keyId)
    delete row.madeWith
    row.createdBy = { sub: subject, email: TEST_EMAIL }
  }
  place.members.find((m: WorldMember) => m.role === 'owner').createdBy = { sub: 'prior', email: TEST_EMAIL }
  await writeFile(projectFile, JSON.stringify(place))
  const path = join(server.worldsDir, 'default.json')
  const stored = JSON.parse(await readFile(path, 'utf8'))
  stored.members[0].createdBy = { sub: 'prior', email: TEST_EMAIL }
  await writeFile(path, JSON.stringify(stored))
  server = await startServer({ ...opts, ...both }, undefined, { appDir })
  const a = await companionSession(), b = await companionSession(second)
  const stopped = async (token: string) => {
    assert.equal((await server.get(root, { token })).status, 403)
  }
  const retired = await members()
  for (const old of legacy) assert.ok(retired.find(m => m.memberId === old.memberId)?.revokedAt, old.role)
  for (const token of Object.values(before)) await stopped(token)
  assert.ok(retired.find(m => m.token === key)?.revokedAt)

  assert.equal(await connect(key), 401)
  assert.equal(await connect(legacyPrivate.token), 401)
  assert.equal(await connect(inherited.token), 401)
  assert.equal(await connect(existing.token), 200)
  assert.equal(await scan(oldScanner), 401)
  const scannerA = await scanner(a), scannerB = await scanner(b)
  assert.notEqual(scannerA, scannerB)
  for (const token of [scannerA, scannerB]) assert.equal(await scan(token), 400)
  const [owner, editor, again] = await Promise.all([share(a), share(b), share(b)])
  assert.deepEqual(editor, again)
  assert.ok(owner.owner)
  assert.equal(editor.owner, undefined)
  for (const role of ['editor', 'scanner', 'viewer', 'commenter']) {
    assert.ok(owner[role] && editor[role])
    assert.notEqual(owner[role], editor[role])
  }
  const file = await members()
  assert.equal(file.filter(m => m.role === 'editor' && !m.revokedAt).length, 2)
  for (const [session, other] of [[a, editor], [b, owner]] as const) {
    const res = await server.get(root, { bearer: session })
    assert.equal(res.status, 200)
    assert.doesNotMatch(res.text, /createdBy|accountLink|@example\./)
    for (const token of Object.values(other)) assert.ok(!res.text.includes(token))
  }
  for (const [token, other] of [[owner.owner!, editor], [editor.editor!, owner]] as const) {
    for (const path of [root, root + '/share']) {
      const response = await server.get(path, { token })
      assert.equal(response.status, 200)
      for (const secret of Object.values(other)) assert.ok(!response.text.includes(secret))
    }
  }
  const keyA = await mint(owner.editor!)
  const keyB = await mint(editor.editor!)
  assert.equal(await connect(keyB), 200)
  const byRole = file.find(m => m.token === owner.editor)!
  const off = await server.post(root + '/members/' + byRole.memberId + '/revoke', {}, { bearer: a })
  assert.equal(off.status, 200)
  await stopped(owner.editor!)
  await stopped(editor.editor!)
  for (const token of [keyA, keyB]) assert.ok((await members()).find(m => m.token === token)?.revokedAt)
  assert.equal(await connect(keyB), 401)
  const next = await share(b)
  assert.notEqual(next.editor, editor.editor)
  assert.equal(next.viewer, editor.viewer)
  assert.equal(next.scanner, editor.scanner)
  const nextKey = await mint(next.editor!)
  await server.stop()
  server = await startServer({ ...opts, ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL }, undefined, { appDir })
  assert.equal(await scan(oldScanner), 401)
  assert.equal(await scan(scannerB), 401)
  assert.equal(await scan(scannerA), 400)
  assert.equal(await connect(nextKey), 401)
  assert.equal((await server.post(root + '/comments', { body: 'retired' }, { token: next.editor })).status, 403)
  for (const token of Object.values(next)) await stopped(token)
  assert.equal((await server.post(root + '/members', {}, { token: next.editor })).status, 403)
  const left = await server.get(root, { bearer: a })
  assert.ok(left.json<{ members: WorldMember[] }>().members.some(m => m.stopped && m.expiresAt && !m.revokedAt))
  assert.ok((await members()).some(m => m.token === nextKey && m.createdBy?.email === second))
  assert.equal((await share(a)).scanner, owner.scanner)
  assert.equal((await server.get(root, { token: owner.viewer })).status, 200)
  for (const token of Object.values(before)) await stopped(token)

  // Changing modes never offers a signed link to the open server's visitors or the reverse.
  await server.stop()
  server = await startServer({}, undefined, { appDir })
  const open = await server.get(root + '/share')
  assert.equal(open.status, 200)
  const shared = new URL(open.json<{links: {viewer: string}}>().links.viewer).searchParams.get('token')!
  assert.equal((await server.get(root, { token: shared })).status, 200)
  for (const value of Object.values(owner)) assert.ok(!open.text.includes(value))
  await server.stop()
  server = await startServer(both, undefined, { appDir })
  await stopped(shared)
  assert.equal((await share(a)).viewer, owner.viewer)
})
