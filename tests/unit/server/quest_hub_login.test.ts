/**
 * What this server answers the Quest app (meta/) on a Companion Hub with both of the Hub's defaults: its own login in front
 * of every path, and Scan's sign-in off behind it (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * The Hub's login passes on a request that carries the person's token, token included, so each request here has one. The
 * app's side is in its Kotlin tests, which need the Android SDK: HubLoginTest sends the same requests through a stand-in
 * login and gives them these answers, ScanServerClientTest holds each one's path and body, and KeyframeMetaTest makes the
 * frame record in quest-keyframe.json.
 *
 * With sign-in off the server knows nobody, whatever token comes. So a room code gets a 401 of the route's own, `sign-in`,
 * which the app must tell from a refused token (SessionBearer.signInOff) or it would stop sending the token the login
 * needs, and a question about the walk gets a 403.
 */
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { assert, assertEquals } from './assert.ts'
import { SIGN_IN_ON, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** A token as the Portal makes one for the native apps, addressed to this Hub. The signature is made up. */
const TOKEN = [{ alg: 'ML-DSA-65' }, { aud: ['companion-unity-scan', 'urn:ci:device:hub-1'], azp: 'companion-unity-scan', sub: 'made-up-user' }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.made-up'
const signedIn = { bearer: TOKEN }
const ROOM_CODE = { code: '01234567' }

test('with sign-in off, a Quest scan is saved and deleted whatever token a login in front passed on', async () => {
  const server = await startServer({ HUB_DEVICE_ID: 'hub-1' })
  try {
    const health = await server.get('/health', signedIn)
    assertEquals([health.status, health.json<{ status: string }>().status], [200, 'ok'], server.log())
    assertEquals((await server.get('/authenticate/status', signedIn)).json(), { enabled: false })
    // Nobody to ask about, and no sign-in to take from a web page. Saving needs neither.
    assertEquals((await server.get('/authenticate/whoami', signedIn)).status, 404)
    assertEquals((await server.post('/authenticate/pair/join', { invite: 'made-up', client: 'quest' }, signedIn)).status, 404)

    const room = await server.post('/capture/rooms/join', ROOM_CODE, signedIn)
    assertEquals([room.status, room.json<{ code: string }>().code], [401, 'sign-in'])

    const opened = await server.post('/sessions', {}, signedIn)
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json<{ sessionId: string }>()

    const record = JSON.parse(await fs.readFile(new URL('meta/app/src/test/resources/quest-keyframe.json', REPO_ROOT), 'utf8')) as { index: number }
    const photo = new Blob([new Uint8Array(await fs.readFile(new URL('public/test-fixtures/room.jpg', REPO_ROOT)))], { type: 'image/jpeg' })
    const frame = new FormData()
    frame.append('image', photo, `kf-${record.index}.jpg`)
    frame.append('meta', JSON.stringify(record))
    const sent = await server.request('POST', `/sessions/${sessionId}/keyframes`, { ...signedIn, body: frame })
    assertEquals([sent.status, sent.json()], [200, { ok: true, index: record.index }])

    const live = { tracking: true, photos: 1, truncated: false, observations: [], planes: null }
    assertEquals((await server.post('/capture/ask', { question: 'What is here?', live }, signedIn)).status, 403)
    const pinched = new FormData()
    pinched.append('image', photo, 'object.jpg')
    pinched.append('label', 'sofa')
    const named = await server.request('POST', '/infer/describe-local', { ...signedIn, body: pinched })
    assertEquals([named.status, named.json<{ label: string }[]>().map((one) => one.label)], [200, ['sofa']])

    const closed = await server.post(`/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' }, signedIn)
    assertEquals(closed.status, 200, closed.text)
    const saved = closed.json<{ sessionId: string; keyframeCount: number; finalizedAt: string; registeredScanId: string }>()
    assertEquals([saved.sessionId, saved.keyframeCount], [sessionId, 1])
    assert(saved.finalizedAt && saved.registeredScanId, closed.text)

    const withdrawn = await server.request('DELETE', `/sessions/${sessionId}?withScans=1`, signedIn)
    assert([200, 202].includes(withdrawn.status) && Array.isArray(withdrawn.json<{ scans: unknown }>().scans), withdrawn.text)
  } finally {
    await server.stop()
  }
})

test('with sign-in on, a room code sent with a refused token gets the session guard\'s answer, not the route\'s', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const refused = await server.post('/capture/rooms/join', ROOM_CODE, signedIn)
    assertEquals([refused.status, refused.json<{ code: string }>().code], [401, 'needs-session'], server.log())
  } finally {
    await server.stop()
  }
})
