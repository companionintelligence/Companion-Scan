import assert from 'node:assert/strict'
import test from 'node:test'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

test('a last-moment identity change prevents saving either the GLB or its room', async (t) => {
  const other = 'second@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, other].join(',') })
  t.after(() => server.stop())
  const a = await companionSession()
  const b = await companionSession(other)
  const owner = encodeURIComponent('sub-' + TEST_EMAIL)
  const [place] = (await server.get('/projects', { bearer: a })).json<{ projectId: string }[]>()
  assert.ok(place)
  for (const [method, url] of [
    ['PUT', '/projects/' + place.projectId],
    ['POST', '/upload-scan'],
  ] as const) {
    const attempt = (bearer: string, expected: string) =>
      server.request(method, url, { bearer, headers: { 'X-Scan-Owner': expected }, body: new FormData() })
    for (const mismatch of ['none', '%', encodeURIComponent('sub-' + other)]) {
      assert.equal((await attempt(a, mismatch)).status, 403)
    }
    assert.equal((await attempt(b, owner)).status, 403)
    // Only the right account reaches request-body validation.
    assert.equal((await attempt(a, owner)).status, 400)
    assert.equal((await server.request(method, url, { headers: { 'X-Scan-Owner': owner } })).status, 401)
  }
})

test('an account-bound walk stays held if sign-in was switched off', async (t) => {
  const server = await startServer()
  t.after(() => server.stop())
  const attempt = (subject: string) =>
    server.request('POST', '/upload-scan', {
      headers: { 'X-Scan-Owner': subject },
      body: new FormData(),
    })
  assert.equal((await attempt('sub-a')).status, 403)
  assert.equal((await attempt('none')).status, 400)
})
