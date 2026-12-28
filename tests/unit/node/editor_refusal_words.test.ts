/**
 * When the server refuses one of the editor's requests, the editor shows the server's sentence, not its reply as it came.
 * Delete scan used to open an alert reading `Could not delete scan (403): {"error":"Only the owner of this scan can
 * delete it."}`. Add in Notes, Generate floor plan and Run SenseNova printed `{"error":"A editor token is required"}`
 * under their buttons. The guided steps and the job queue already took the sentence out (refusalMessage).
 *
 * viewer.ts touches the DOM when it loads, so the functions are read from its source and run with stand-ins, as
 * picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_refusal_words.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { JobRequestRefused, JobRequestUnsent, refusalError, unsentLine } from '../../../src/viewer/guided-workflow.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts with its types stripped, from its `function` line to the brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const page = (status: number): Response =>
  new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', { status, headers: { 'Content-Type': 'text/html' } })

test('a refused request is the server\'s sentence, else its status, never the reply as it came', async () => {
  const owner = await refusalError(json(403, { error: 'Only the owner of this scan can delete it.' }))
  assert.ok(owner instanceof JobRequestRefused)
  assert.equal(owner.message, 'Only the owner of this scan can delete it.')
  assert.equal(owner.status, 403)
  assert.equal(owner.serverSaid, true)

  // A proxy in front of a server that is down answers with a page of its own.
  const proxy = await refusalError(page(502))
  assert.equal(proxy.message, 'the server answered 502')
  assert.equal(proxy.serverSaid, false)
  assert.equal((await refusalError(new Response('', { status: 500 }))).message, 'the server answered 500')
  assert.equal((await refusalError(json(400, { ok: false }))).message, 'the server answered 400', 'JSON with no sentence in it')
})

test('Delete scan says the server\'s sentence when the server refuses it and its status when a proxy answers', async () => {
  const run = async (answer: Response): Promise<string[]> => {
    const alerts: string[] = []
    const remove = new Function(
      'confirm', 'fetch', 'withAccessToken', 'noQueueHeaders', 'alert', 'loadWorldProject', 'refusalError',
      `let stitch = null, selectedScanId = null, picked = null
      ${viewerFunction('removeScanFromServer')}return removeScanFromServer`,
    )(() => true, async () => answer, (path: string) => path, () => ({}), (words: string) => alerts.push(words), async () => {}, refusalError)
    await remove({ scanId: 'scan-a', filename: 'scan-a.glb' }, 'Today at 16:54')
    return alerts
  }
  assert.deepEqual(await run(json(403, { error: 'Only the owner of this scan can delete it.' })), ['Only the owner of this scan can delete it.'])
  assert.deepEqual(await run(page(502)), ['Could not delete scan (502).'])
})

test('Add in Notes says the server\'s sentence under the box when the server refuses the note', async () => {
  const say = { textContent: '' }
  const elements: Record<string, unknown> = {
    'review-comment-input': { value: 'Check the window latch', focus() {} },
    'review-comment-status': say,
    'review-comment-submit': { disabled: false },
  }
  const add = new Function(
    'document', 'world', 'fetch', 'withAccessToken', 'NO_ROOM_ID', 'ROOM_COPY', 'refreshPanel', 'errorMessage', 'refusalError',
    `let homePicked = null, selectedScanId = null
    const pickedPage = () => null
    ${viewerFunction('addReviewComment')}return addReviewComment`,
  )(
    { getElementById: (id: string) => elements[id] ?? null },
    { shareSlug: 'project-home', comments: [] },
    async () => json(401, { error: 'A commenter token is required' }),
    (path: string) => path, '__no_room__', { noNote: 'Write a note first.' }, () => {}, (error: Error) => error.message, refusalError,
  ) as () => Promise<void>
  await add()
  assert.equal(say.textContent, 'The note wasn\'t added: A commenter token is required')
})

test('Make more on a scan\'s page says the server\'s sentence for a refused floor plan or the connection when no answer came', async () => {
  const run = async (thrown: unknown): Promise<string[]> => {
    const said: string[] = []
    const makeMore = new Function(
      'queueFloorPlanJob', 'queueJob', 'renderWorldPanel', 'refreshJobs', 'sayIfNot', 'plainServerError', 'cantReach', 'roomServerName', 'ROOM_COPY', 'refreshPanel', 'JobRequestRefused', 'JobRequestUnsent', 'unsentLine',
      `${viewerFunction('makeMore')}return makeMore`,
    )(
      async () => { throw thrown }, async () => {}, () => {}, async () => {}, (words: string | null) => { if (words) said.push(words) },
      (_error: unknown, fallback: string) => fallback, (server: string) => `${server} can't be reached.`, () => 'The Scan server',
      { notSaved: 'Could not save this. Try again.' }, () => {}, JobRequestRefused, JobRequestUnsent, unsentLine,
    ) as (row: { kind: string }) => Promise<void>
    await makeMore({ kind: 'floorPlan' })
    return said
  }
  assert.deepEqual(await run(await refusalError(json(401, { error: 'A editor token is required' }))), ['A editor token is required'])
  assert.deepEqual(await run(new JobRequestUnsent()), ['The Scan server can\'t be reached. Could not save this. Try again.'])
  assert.deepEqual(await run(new JobRequestUnsent([], true)), ['The Scan server asks you to sign in again. Nothing was sent, so try again once you have.'])
  assert.deepEqual(await run(await refusalError(page(502))), ['The Scan server can\'t be reached. Could not save this. Try again.'], 'a proxy answering for a server that is down')
})

test('source shape: every request whose refusal goes on screen throws the server\'s sentence', () => {
  assert.doesNotMatch(VIEWER, /throw new Error\(await response\.text\(\)\)/, 'no reply is thrown as it came')
  for (const name of ['queueFloorPlanJob', 'queueSplatToolboxJob', 'queueSenseNovaJob', 'addReviewComment']) {
    assert.match(viewerFunction(name), /if \(!response\.ok\) throw await refusalError\(response\)/, name)
  }
  const photoCheck = VIEWER.slice(VIEWER.indexOf('queuePhotoCheck: async (scanId: string) =>'))
  assert.match(photoCheck.slice(0, photoCheck.indexOf('\n  },\n')), /if \(!response\.ok\) throw await refusalError\(response\)/, 'Check with photos')
  // The lines under Generate floor plan and Run SenseNova print what was thrown. A request that never reached the server
  // was not sent, which they say in its place (guided_workflow.test.ts).
  assert.match(VIEWER, /setText\('floor-plan-status', error instanceof JobRequestUnsent \? unsentLine\(roomServerName\(\), error\) : `Could not queue the floor plan: \$\{errorMessage\(error\)\}`\)/)
  assert.match(VIEWER, /setText\('sensenova-status', error instanceof JobRequestUnsent \? unsentLine\(roomServerName\(\), error\) : `Could not queue SenseNova: \$\{errorMessage\(error\)\}`\)/)
})
