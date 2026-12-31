/**
 * A save the editor makes while the Scan app restarts behind a Companion Hub (docs/operations/DEPLOY.md). The Hub's proxy
 * then answers 404 itself, in plain text, and that says nothing about the save: the editor keeps it and sends it again, as
 * after a 502 (`isProxyRefusal`, src/shared/offline-queue.ts). A refusal of the Scan server's own comes as JSON with an
 * `error`, and still ends the save. A Place's settings are in setting_saves.test.ts.
 *
 * `httpError` lives in src/viewer/viewer.ts, which runs its DOM code when it is imported, so it is taken from its source and
 * run here, as setting_saves.test.ts does.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/proxy_refusal_saves.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isProxyRefusal } from '../../../src/shared/offline-queue.ts'
import { PendingSaves } from '../../../src/viewer/editor.ts'
import { sendUnlessReferencesDiffer } from '../../../src/viewer/frame-mismatch.ts'
import { undoLeavesStack } from '../../../src/viewer/object-undo.ts'
import { SCAN_SAVE_NEEDS_CONNECTION, saveScanDetails, saveScanGeoPose, type ScanGeoClientEnv } from '../../../src/world/scan-geo-client.ts'

const viewerSource = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
const from = viewerSource.indexOf('\nasync function httpError(')
const httpError = new Function('isProxyRefusal', `${stripTypeScriptTypes(viewerSource.slice(from + 1, viewerSource.indexOf('\n}\n', from) + 2))}\nreturn httpError`)(isProxyRefusal) as (response: Response) => Promise<Error>

/** What a proxy says while the app behind it restarts: Traefik's own 404, and a 405 with nothing in it. */
const proxySays: Array<() => Response> = [
  () => new Response('404 page not found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }),
  () => new Response(null, { status: 405 }),
]
const serverSays = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('an edit made while the Scan app restarts stays unsaved, and the next try saves it', async () => {
  for (const says of proxySays) {
    const answers = [says(), serverSays({}, 200)]
    const saves = new PendingSaves(() => {})
    const saved = await saves.save('object:o', async () => {
      const response = answers.shift()!
      if (!response.ok) throw await httpError(response)
    })
    assert.equal(saved, false)
    assert.deepEqual({ waiting: saves.pendingCount, refused: saves.refusedCount }, { waiting: 1, refused: 0 })
    assert.equal(await saves.save(null), true, 'Try again, or the retry by itself, sends it once more')
    assert.deepEqual([answers.length, saves.pendingCount], [0, 0])
  }
})

test('an edit the Scan server refuses itself is not sent again', async () => {
  const saves = new PendingSaves(() => {})
  await saves.save('object:o', async () => { throw await httpError(serverSays({ error: 'World not found. POST /worlds creates one.' }, 404)) })
  assert.deepEqual({ waiting: saves.pendingCount, refused: saves.refusedCount }, { waiting: 1, refused: 1 })
})

test('an Undo that meets the proxy stays on the stack, and one the server refuses leaves it', async () => {
  for (const says of proxySays) assert.equal(undoLeavesStack(await httpError(says())), false)
  assert.equal(undoLeavesStack(await httpError(serverSays({ error: 'That edit is not in this world.' }, 404))), true)
})

test('a scan\'s name, notes or place on Earth saved while the Scan app restarts needs a connection, and no scan is called deleted', async () => {
  const anchor = { datum: 'WGS84', latitude: 34, longitude: -118, headingDeg: 0 } as unknown as Parameters<typeof saveScanGeoPose>[3]
  const env = (response: Response): ScanGeoClientEnv => ({ fetchFn: async () => response, url: (path) => path })
  for (const says of proxySays) {
    const offline = { status: 'failed', reason: SCAN_SAVE_NEEDS_CONNECTION, offline: true }
    assert.deepEqual(await saveScanDetails('home', 's1', 3, { notes: 'New tiles' }, env(says())), offline, 'with no httpStatus, so it is kept for another try')
    assert.deepEqual(await saveScanGeoPose('home', 's1', 3, anchor, env(says())), offline)
  }
  const gone = await saveScanDetails('home', 's1', 3, { notes: 'New tiles' }, env(serverSays({ error: 'Not found' }, 404)))
  assert.deepEqual(gone, { status: 'failed', reason: 'This scan or its Place was not found. It may have been deleted.', offline: false, httpStatus: 404 })
})

test('a scan filed in a room, or a Place merged, while the Scan app restarts got no answer', async () => {
  const never = (): boolean => assert.fail('asked about a request that got no answer')
  for (const says of proxySays) {
    assert.equal(await sendUnlessReferencesDiffer(async () => says(), never), null)
    // The app can go away between the question and the answer to it.
    const agreed = await sendUnlessReferencesDiffer(
      async (accept) => accept ? says() : serverSays({ code: 'frame-mismatch', error: 'Different references.' }, 409), () => true)
    assert.equal(agreed, null)
  }
  assert.equal((await sendUnlessReferencesDiffer(async () => serverSays({ error: 'Place not found' }, 404), never))?.status, 404)
})
