/**
 * The editor's guided steps queue their jobs one by one (src/viewer/guided-workflow.ts).
 *
 * The case that matters: on an install without strict world auth, Publish's `memory-push` needs an editor token or a
 * Companion sign-in and is refused with 401 (`jobNeedsCredential`, server/world/job_request.ts). The step used to stop
 * there, so its `export-world` was never queued and the editor could not make the Place's `.world.glb`.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/guided_workflow.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JobRequestRefused, JobRequestUnsent, guidedStatusLine, queueGuidedJobs, reached, refusalMessage, serverRefusal, summaryNotQueuedLine, unsentLine } from '../../../src/viewer/guided-workflow.ts'
import { stripTypeScriptTypes } from 'node:module'
import { credentialRequiredMessage } from '../../../server/world/job_request.ts'
import type { WorldJobType } from '../../../src/world/types.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** A queue that refuses the listed types with the given status and server sentence, and records what it accepted. */
function fakeQueue(refuse: Partial<Record<WorldJobType, { status: number; message: string }>>) {
  const accepted: WorldJobType[] = []
  const queue = async (type: WorldJobType) => {
    const refusal = refuse[type]
    if (refusal) throw new JobRequestRefused(refusal.status, refusal.message)
    accepted.push(type)
  }
  return { accepted, queue }
}

test('Publish still queues export-world when memory-push is refused for want of a credential', async () => {
  const message = credentialRequiredMessage('memory-push')
  const { accepted, queue } = fakeQueue({ 'memory-push': { status: 401, message } })
  const result = await queueGuidedJobs(['memory-push', 'export-world'], queue)
  assert.deepEqual(accepted, ['export-world'])
  assert.deepEqual(result.queued, ['export-world'])
  assert.deepEqual(result.needsCredential, [{ type: 'memory-push', message }])
  // The line names what went and repeats the server's own instruction, without naming the job twice.
  assert.equal(guidedStatusLine(result), `Queued export-world. Not queued: ${message}`)
})

test('a step whose jobs all go reports nothing', async () => {
  const { accepted, queue } = fakeQueue({})
  const result = await queueGuidedJobs(['memory-push', 'export-world'], queue)
  assert.deepEqual(accepted, ['memory-push', 'export-world'])
  assert.deepEqual(result.needsCredential, [])
  assert.equal(guidedStatusLine(result), null)
})

test('any other failure stops the step where it happened, as before', async () => {
  const { accepted, queue } = fakeQueue({ 'memory-push': { status: 500, message: 'boom' } })
  await assert.rejects(queueGuidedJobs(['memory-push', 'export-world'], queue), (error: unknown) => {
    assert.ok(error instanceof JobRequestRefused)
    assert.equal(error.status, 500)
    return true
  })
  assert.deepEqual(accepted, [], 'nothing after the fault was queued')
})

test('a refusal that does not name its job gets the name put before it', () => {
  const line = guidedStatusLine({ queued: [], needsCredential: [{ type: 'memory-push', message: 'Sign in first.' }] })
  assert.equal(line, 'Nothing was queued. Not queued: memory-push: Sign in first.')
})

test("a refused request's sentence is the server's error field, else its body, else its status", () => {
  assert.equal(refusalMessage(401, JSON.stringify({ error: 'needs a token' })), 'needs a token')
  assert.equal(refusalMessage(502, 'Bad gateway\n'), 'Bad gateway')
  assert.equal(refusalMessage(500, ''), 'HTTP 500')
  assert.equal(refusalMessage(400, JSON.stringify({ message: 'no error field' })), JSON.stringify({ message: 'no error field' }))
})

test("only the server's own JSON sentence is its refusal: a proxy's page while it is down is not", () => {
  assert.equal(serverRefusal(JSON.stringify({ error: 'Scan not found' })), 'Scan not found')
  assert.equal(serverRefusal('<html><body><h1>503 Service Temporarily Unavailable</h1></body></html>'), null)
  assert.equal(serverRefusal(''), null)
  assert.equal(serverRefusal(JSON.stringify({ message: 'no error field' })), null)
  assert.equal(new JobRequestRefused(503, 'x').serverSaid, false, 'a refusal is not the server\'s unless it says so')
  assert.equal(new JobRequestRefused(503, 'x', true).serverSaid, true)
})

test('source shape: the editor queues guided steps through queueGuidedJobs, and the page has the line it writes to', () => {
  const viewer = read('src/viewer/viewer.ts')
  const fn = viewer.slice(viewer.indexOf('async function queueGuidedWorkflow'), viewer.indexOf('async function refreshJobs'))
  assert.match(fn, /queueGuidedJobs\(types, queueJob\)/)
  assert.doesNotMatch(fn, /for \(const type of types\) await queueJob\(type\)/, 'the old loop stopped at the first refusal')
  assert.match(viewer, /throw new JobRequestRefused\(response\.status, refusalMessage\(response\.status, body\), serverRefusal\(body\) !== null\)/, 'queueJob keeps the status and whose sentence it is')
  assert.match(read('viewer.html'), /id="processing-flow-status" role="status" aria-live="polite" hidden/)
  // Publish still pushes before it exports: the order is the step's copy ("Sync ..., then prepare an export").
  assert.match(viewer, /publish: \['memory-push', 'export-world'\]/)
})

test('source shape: a refused job request shows the server\'s sentence, not only "Failed"', () => {
  const viewer = read('src/viewer/viewer.ts')
  // A scan gone since it was selected is 404 and a world with as many jobs waiting as it takes is 503. The reason is the
  // server's. The console alone is no place for it.
  const handler = (id: string) => viewer.slice(viewer.indexOf(id), viewer.indexOf('})', viewer.indexOf(id)))
  // A proxy's error page while the server is down is not the server's sentence. It is never shown as one.
  assert.match(handler("getElementById('btn-queue-job')"), /if \(error instanceof JobRequestRefused && error\.serverSaid\) showJobRefusal\(error\.message\)/)
  assert.match(handler("querySelectorAll<HTMLButtonElement>('[data-workflow]')"), /if \(error instanceof JobRequestRefused && error\.serverSaid\) setGuidedStatus\(error\.message\)/)
  const summary = viewer.slice(viewer.indexOf("getElementById('btn-memory-summary')"), viewer.indexOf("getElementById('btn-queue-job')"))
  assert.match(summary, /setGuidedStatus\(summaryNotQueuedLine\(error, roomServerName\(\)\)\)/)
  assert.equal(summaryNotQueuedLine(new JobRequestRefused(404, 'That scan is gone.', true), 'core-10'), 'That scan is gone.')
  assert.equal(summaryNotQueuedLine(new JobRequestRefused(503, 'the server answered 503', false), 'core-10'), 'Summary could not be queued. Check that your Scan server supports summaries.')
  assert.equal(summaryNotQueuedLine(new JobRequestRefused(403, 'No.', true), 'core-10'), 'Sign in or open an editor link to share a summary.')
  // The hint redraws on every refresh of the job list, so the refusal is kept until another job or scan is picked.
  const hint = viewer.slice(viewer.indexOf('function renderJobTypeHint'), viewer.indexOf('const GUIDED_WORKFLOWS'))
  assert.match(hint, /if \(jobRefusal && \(jobRefusal\.type !== select\.value \|\| jobRefusal\.scanId !== selectedScanId\)\) jobRefusal = null/)
  assert.match(hint, /if \(jobRefusal\) \{\s+hint\.textContent = jobRefusal\.message/)
  assert.match(read('viewer.html'), /id="job-type-hint" role="status" aria-live="polite"/)
})

// ── A job request while the server is down ────────────────────────────────────
//
// queueJob's request went through the service worker's offline queue: with the server down it was answered 202 with
// `X-Companion-Queued-Offline: 1`, which queueJob took for a job, so Send summary said "Summary queued. Check the job list for
// delivery status." with nothing in the job list. The request was only sent when a page loaded again. It now goes marked not
// to queue (noQueueHeaders). A request that never reaches the server says so.

/** A top-level function of viewer.ts with its types stripped, from its `function` line to the brace at column 0. */
function viewerFunction(name: string): string {
  const viewer = read('src/viewer/viewer.ts')
  const from = viewer.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(viewer.slice(from + 1, viewer.indexOf('\n}\n', from) + 3))
}

/** viewer.ts's queueJob with stand-ins: `fetch` answers or throws. What it was asked is recorded. */
function queueJobWith(fetch: (url: string, init: RequestInit) => Promise<Response>) {
  const world = { shareSlug: 'project-p1', jobs: [] as unknown[] }
  const queueJob = new Function(
    'world', 'fetch', 'withAccessToken', 'noQueueHeaders', 'JobRequestRefused', 'reached', 'refusalMessage', 'serverRefusal',
    'PREVIEW_JOBS', 'isPlaceholderJobType', 'selectedScanId', 'maskPayload', 'document',
    `${viewerFunction('queueJob')}return queueJob`,
  )(world, fetch, (path: string) => path, () => ({ 'X-Companion-No-Queue': '1' }), JobRequestRefused, reached, refusalMessage,
    serverRefusal, false, () => false, 'scan-a', () => ({}), undefined) as (type: string) => Promise<void>
  return { world, queueJob }
}

test('queueJob asks the server itself, never the offline queue; a request that does not reach it is JobRequestUnsent', async () => {
  const asked: RequestInit[] = []
  const answered = queueJobWith(async (_url, init) => {
    asked.push(init)
    return new Response(JSON.stringify({ jobId: 'job-1', type: 'memory-push' }), { status: 201, headers: { 'Content-Type': 'application/json' } })
  })
  await answered.queueJob('memory-summary')
  assert.equal((asked[0]!.headers as Record<string, string>)['X-Companion-No-Queue'], '1', 'marked not to queue')
  assert.deepEqual(answered.world.jobs, [{ jobId: 'job-1', type: 'memory-push' }])

  // The server down: the browser's fetch rejects and nothing is put in the job list.
  const down = queueJobWith(async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(down.queueJob('memory-summary'), (error) => error instanceof JobRequestUnsent)
  assert.deepEqual(down.world.jobs, [])
})

test('a job request that did not reach the server says so under Send summary, Publish and the job queue', () => {
  assert.equal(unsentLine('127.0.0.1', new JobRequestUnsent()), "Can't reach 127.0.0.1. Nothing was sent, so try again once it's back.")
  assert.equal(summaryNotQueuedLine(new JobRequestUnsent(), 'core-10'), "Can't reach core-10. Nothing was sent, so try again once it's back.")
  assert.equal(summaryNotQueuedLine(new JobRequestUnsent([], true), 'core-10'), 'core-10 asks you to sign in again. Nothing was sent, so try again once you have.')
  const viewer = read('src/viewer/viewer.ts')
  const handler = (id: string) => viewer.slice(viewer.indexOf(id), viewer.indexOf('})', viewer.indexOf(id)))
  assert.match(handler("getElementById('btn-queue-job')"), /else if \(error instanceof JobRequestUnsent\) showJobRefusal\(unsentLine\(roomServerName\(\), error\)\)/)
  assert.match(handler("querySelectorAll<HTMLButtonElement>('[data-workflow]')"), /else if \(error instanceof JobRequestUnsent\) setGuidedStatus\(unsentLine\(roomServerName\(\), error\)\)/)
})

test('a guided step whose server goes down part way names the jobs that went, not "Nothing was sent"', async () => {
  const accepted: WorldJobType[] = []
  const queue = async (type: WorldJobType) => {
    if (type === 'export-world') throw new JobRequestUnsent()
    accepted.push(type)
  }
  await assert.rejects(queueGuidedJobs(['memory-push', 'export-world'], queue), (error: unknown) => {
    assert.ok(error instanceof JobRequestUnsent)
    assert.deepEqual(error.queued, ['memory-push'])
    assert.equal(unsentLine('core-10', error), "Queued memory-push. Can't reach core-10. The rest was not sent, so try again once it's back.")
    return true
  })
  assert.deepEqual(accepted, ['memory-push'])
  // A login in front of the server that stops taking the sign-in part way.
  const signedOut = async (type: WorldJobType) => {
    if (type === 'export-world') throw new JobRequestUnsent([], true)
  }
  await assert.rejects(queueGuidedJobs(['memory-push', 'export-world'], signedOut), (error: unknown) => {
    assert.ok(error instanceof JobRequestUnsent)
    assert.equal(unsentLine('core-10', error), 'Queued memory-push. core-10 asks you to sign in again. The rest was not sent, so try again once you have.')
    return true
  })
  // The first job not reaching it: nothing went.
  await assert.rejects(queueGuidedJobs(['export-world', 'memory-push'], queue), (error: unknown) => {
    assert.ok(error instanceof JobRequestUnsent)
    assert.deepEqual(error.queued, [])
    return true
  })
})

test('a job queued once its server is back takes the "not sent" line away', () => {
  const viewer = read('src/viewer/viewer.ts')
  const selected = viewer.slice(viewer.indexOf('async function queueSelectedJob('), viewer.indexOf('\n}\n', viewer.indexOf('async function queueSelectedJob(')))
  assert.match(selected, /await queueJob\(type\)\n(\s+\/\/[^\n]*\n)*\s+jobRefusal = null\n\s+renderWorldPanel\(\)/)
  const redrawn: string[] = []
  const line = { textContent: '' }
  const redrawIfUnsent = new Function('document', 'unsentLine', 'roomServerName', `${viewerFunction('redrawIfUnsent')}return redrawIfUnsent`)(
    { getElementById: () => line }, unsentLine, () => 'core-10') as (id: string, redraw: (scanId: string) => Promise<void>, scanId: string) => void
  for (const text of [unsentLine('core-10', new JobRequestUnsent()), unsentLine('core-10', new JobRequestUnsent([], true)), 'Trained splat ready.']) {
    line.textContent = text
    redrawIfUnsent('splat-layer-status', async () => { redrawn.push(text) }, 'scan-a')
  }
  assert.equal(redrawn.length, 2, 'and any other line stays')
  const splat = viewer.slice(viewer.indexOf('async function queueSplatToolboxJob('), viewer.indexOf('\n}\n', viewer.indexOf('async function queueSplatToolboxJob(')))
  assert.match(splat, /redrawIfUnsent\('splat-layer-status', refreshSplatLayerPanel, selectedScanId\)/)
  assert.match(splat, /redrawIfUnsent\('splat-detect-status', refreshSplatDetectPanel, selectedScanId\)/)
  assert.match(viewerFunction('queueFloorPlanJob'), /redrawIfUnsent\('floor-plan-status', refreshFloorPlanPanel, selectedScanId\)/)
})

// The editor's other job buttons (Floor plan, Train and Detect in the splat tools, SenseNova, Check with photos) post the
// same request. Each went through the offline queue too, took its 202 for a job and said "Queued".

test('every job request viewer.ts posts asks the server itself and is JobRequestUnsent when it does not reach it', () => {
  const viewer = read('src/viewer/viewer.ts')
  const posts = [...viewer.matchAll(/fetch\(withAccessToken\(`\/worlds\/\$\{encodeURIComponent\(world\.shareSlug\)\}\/jobs`\), \{\n\s+method: 'POST',/g)]
  assert.equal(posts.length, 5, 'queueJob, the floor plan, the splat tools, SenseNova and Check with photos')
  for (const post of posts) {
    // From the fetch to the line that reads its answer.
    const request = viewer.slice(post.index, viewer.indexOf('if (!response.ok)', post.index)).trimEnd()
    assert.match(request, /headers: \{ 'Content-Type': 'application\/json', \.\.\.noQueueHeaders\(\) \}/, request)
    assert.match(viewer.slice(0, post.index), /await reached\($/, request)
    assert.match(request, /\n\s+\}\)\)(\n\s+\/\/[^\n]*)*$/, request)
  }
  const handler = (id: string) => viewer.slice(viewer.indexOf(id), viewer.indexOf('\n})', viewer.indexOf(id)))
  assert.match(handler("getElementById('btn-floor-plan')"), /error instanceof JobRequestUnsent \? unsentLine\(roomServerName\(\), error\)/)
  assert.match(handler("getElementById('btn-sensenova-run')"), /error instanceof JobRequestUnsent \? unsentLine\(roomServerName\(\), error\)/)
  assert.match(handler("getElementById('btn-splat-train')"), /if \(error instanceof JobRequestUnsent\) setText\('splat-layer-status', unsentLine\(roomServerName\(\), error\)\)/)
  assert.match(handler("getElementById('btn-splat-detect')"), /if \(error instanceof JobRequestUnsent\) setText\('splat-detect-status', unsentLine\(roomServerName\(\), error\)\)/)
})

test('the floor plan button with the server down: JobRequestUnsent, nothing in the job list and no "Queued"', async () => {
  const run = async (fetch: (url: string, init: RequestInit) => Promise<Response>) => {
    const world = { shareSlug: 'project-p1', jobs: [] as unknown[] }
    const flashed: string[] = []
    const queueFloorPlanJob = new Function(
      'world', 'fetch', 'withAccessToken', 'noQueueHeaders', 'reached', 'refusalError', 'selectedScanId', 'setText',
      'buildFloorPlanJobRequest', 'renderWorldPanel', 'flashButton', 'setTimeout', 'redrawIfUnsent', 'refreshFloorPlanPanel',
      `${viewerFunction('queueFloorPlanJob')}return queueFloorPlanJob`,
    )(world, fetch, (path: string) => path, () => ({ 'X-Companion-No-Queue': '1' }), reached, async () => new Error('refused'),
      'scan-a', () => {}, (scanId: string) => ({ type: 'extract-layers', scanId }), () => {}, (_id: string, text: string) => flashed.push(text),
      () => 0, () => {}, async () => {}) as () => Promise<void>
    return { world, flashed, queueFloorPlanJob }
  }
  const asked: RequestInit[] = []
  const up = await run(async (_url, init) => {
    asked.push(init)
    return new Response(JSON.stringify({ jobId: 'job-1', type: 'extract-layers' }), { status: 201, headers: { 'Content-Type': 'application/json' } })
  })
  await up.queueFloorPlanJob()
  assert.equal((asked[0]!.headers as Record<string, string>)['X-Companion-No-Queue'], '1', 'marked not to queue')
  assert.deepEqual([up.world.jobs, up.flashed], [[{ jobId: 'job-1', type: 'extract-layers' }], ['Queued']])

  const down = await run(async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(down.queueFloorPlanJob(), (error) => error instanceof JobRequestUnsent)
  assert.deepEqual([down.world.jobs, down.flashed], [[], []])
})

test('after "Failed" a guided step\'s button reads its own word again, as after it queued', () => {
  const viewer = read('src/viewer/viewer.ts')
  const queued = viewer.slice(viewer.indexOf('async function queueGuidedWorkflow('), viewer.indexOf('\n}\n', viewer.indexOf('async function queueGuidedWorkflow(')))
  assert.match(queued, /button\.textContent = name\[0\]\.toUpperCase\(\) \+ name\.slice\(1\)/)
  const failed = viewer.slice(viewer.indexOf("querySelectorAll<HTMLButtonElement>('[data-workflow]')"), viewer.indexOf('\n})\n', viewer.indexOf("querySelectorAll<HTMLButtonElement>('[data-workflow]')")))
  assert.match(failed, /button\.textContent = 'Failed'/)
  assert.match(failed, /button\.textContent = name \? name\[0\]\.toUpperCase\(\) \+ name\.slice\(1\) : 'Retry'/)
  assert.doesNotMatch(failed, /button\.dataset\['workflow'\] \?\? 'Retry'/, 'not the data value, "publish" in lower case')
  // Each button's word is its workflow's name with a capital.
  for (const [, name, word] of read('viewer.html').matchAll(/data-workflow="([a-z]+)"[^>]*>([^<]+)</g)) {
    assert.equal(word, name![0]!.toUpperCase() + name!.slice(1))
  }
})
