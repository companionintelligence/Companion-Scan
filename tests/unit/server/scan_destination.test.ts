import assert from 'node:assert/strict'
import test from 'node:test'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

function writes(projectId: string) {
  const path = '/projects/' + projectId
  return [
    ['PUT', path, 400],
    ['POST', '/upload-scan', 400],
    ['PUT', path + '/spatial-frame', 400],
    ['POST', path + '/reference-photos', 400],
    ['POST', path + '/frames/missing/reference-photos', 404],
  ] as const
}

test('a last-moment identity change blocks the GLB, room, frame and both reference photo routes', async (t) => {
  const other = 'second@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, other].join(',') })
  t.after(() => server.stop())
  const a = await companionSession()
  const b = await companionSession(other)
  const owner = encodeURIComponent('sub-' + TEST_EMAIL)
  const [place] = (await server.get('/projects', { bearer: a })).json<{ projectId: string }[]>()
  assert.ok(place)
  for (const [method, url, validation] of writes(place.projectId)) {
    const attempt = (bearer: string, expected: string) =>
      server.request(method, url, { bearer, headers: { 'X-Scan-Owner': expected }, body: new FormData() })
    for (const mismatch of ['none', '%', encodeURIComponent('sub-' + other)]) {
      assert.equal((await attempt(a, mismatch)).status, 403)
    }
    assert.equal((await attempt(b, owner)).status, 403)
    // A matching owner (or a legacy client with no precondition) reaches
    // validation of the request or the referenced frame.
    assert.equal((await attempt(a, owner)).status, validation, url)
    assert.equal((await server.request(method, url, { bearer: a, body: new FormData() })).status, validation, url)
    assert.equal((await server.request(method, url, { headers: { 'X-Scan-Owner': owner } })).status, 401)
  }
})

test('account-bound walks and calibrations stay held if sign-in was switched off', async (t) => {
  const server = await startServer()
  t.after(() => server.stop())
  const [place] = (await server.get('/projects')).json<{ projectId: string }[]>()
  assert.ok(place)
  for (const [method, url, validation] of writes(place.projectId)) {
    const attempt = (subject: string) =>
      server.request(method, url, {
        headers: { 'X-Scan-Owner': subject },
        body: new FormData(),
      })
    assert.equal((await attempt('sub-a')).status, 403, url)
    assert.equal((await attempt('none')).status, validation, url)
  }
})
