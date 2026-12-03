/**
 * S-06 of the 2026-12-02 iOS review, on the real server (server_core_harness.ts): the POST and PATCH routes that read
 * JSON answer 415 to a body sent as anything but application/json, and change nothing. A page on another site may send a
 * form or text/plain with no CORS preflight, and with sign-in off the server used to take such a body for the JSON it
 * spelled. application/json with a charset is still JSON, and a POST with no body at all, as the web page opens a session
 * with, is still taken.
 *
 *   node --test tests/unit/server/json_body_server.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { defaultWorldTokens, type Reply, type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** POST `body` to `path` as `contentType`. With null it goes as bytes, which fetch sends with no Content-Type at all. */
function postAs(server: RunningServer, path: string, body: string, contentType: string | null, token?: string): Promise<Reply> {
  if (contentType === null) return server.request('POST', path, { body: new TextEncoder().encode(body), token })
  return server.request('POST', path, { body, token, headers: { 'Content-Type': contentType } })
}

function assertRefused(reply: Reply, where: string): void {
  assertEquals(reply.status, 415, `${where}: ${reply.text}`)
  assertEquals(reply.json<{ code: string }>().code, 'unsupported-media-type', where)
}

/** The Place names the server holds. */
async function placeNames(server: RunningServer): Promise<string[]> {
  const reply = await server.get('/projects')
  assertEquals(reply.status, 200, reply.text)
  const body = reply.json<unknown>()
  const places = (Array.isArray(body) ? body : (body as { projects?: unknown[] }).projects ?? []) as Array<{ name?: string }>
  return places.map((place) => place.name ?? '')
}

test('a JSON body sent as text/plain or a form is refused 415 on every kind of JSON route, and nothing is written', async () => {
  const server = await startServer()
  try {
    const place = '{"name":"Sent from another site"}'
    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded']) {
      assertRefused(await postAs(server, '/projects', place, type), `POST /projects as ${type}`)
    }
    assertRefused(await postAs(server, '/projects', place, null), 'POST /projects with no Content-Type')
    assert(!(await placeNames(server)).includes('Sent from another site'), 'the Place was made')

    const sessionsBefore = await fs.readdir(server.sessionsDir)
    assertRefused(await postAs(server, '/sessions', '{}', 'text/plain'), 'POST /sessions')
    assertEquals(await fs.readdir(server.sessionsDir), sessionsBefore, 'a session was opened')

    assertRefused(await postAs(server, '/client-logs', '{"entries":[{"level":"error","msg":"x"}]}', 'text/plain'), 'POST /client-logs')
    assertRefused(await postAs(server, '/worlds', '{"name":"another site"}', 'text/plain'), 'POST /worlds')

    const { editor } = await defaultWorldTokens(server)
    assertRefused(await postAs(server, '/worlds/default/patches', 'targetId=x&scope=object', 'application/x-www-form-urlencoded', editor), 'POST /worlds/default/patches')
    assertRefused(await postAs(server, '/worlds/default/patches/revert', '{"patchId":"x"}', 'text/plain', editor), 'POST /worlds/default/patches/revert')
  } finally {
    await server.stop()
  }
})

test('application/json with a charset is taken, and so is a POST with no body and no Content-Type', async () => {
  const server = await startServer()
  try {
    const made = await postAs(server, '/projects', '{"name":"Charset Place"}', 'application/json; charset=utf-8')
    assert(made.status >= 200 && made.status < 300, `POST /projects answered ${made.status}: ${made.text}`)
    assert((await placeNames(server)).includes('Charset Place'))

    // As src/capture/keyframes.ts opens a session.
    const opened = await server.request('POST', '/sessions')
    assert(opened.status >= 200 && opened.status < 300, `POST /sessions answered ${opened.status}: ${opened.text}`)
    const { sessionId } = opened.json<{ sessionId: string }>()
    assert((await fs.readdir(server.sessionsDir)).includes(sessionId))

    assertEquals((await postAs(server, '/client-logs', '{"entries":[{"level":"info","msg":"hello"}]}', 'Application/JSON')).status, 204)
  } finally {
    await server.stop()
  }
})
