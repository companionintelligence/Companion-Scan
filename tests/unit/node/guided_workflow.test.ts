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
import { JobRequestRefused, guidedStatusLine, queueGuidedJobs, refusalMessage, serverRefusal } from '../../../src/viewer/guided-workflow.ts'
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
  assert.match(summary, /\(status === 404 \|\| status === 503\) && error instanceof JobRequestRefused && error\.serverSaid\s+\? error\.message/)
  // The hint redraws on every refresh of the job list, so the refusal is kept until another job or scan is picked.
  const hint = viewer.slice(viewer.indexOf('function renderJobTypeHint'), viewer.indexOf('const GUIDED_WORKFLOWS'))
  assert.match(hint, /if \(jobRefusal && \(jobRefusal\.type !== select\.value \|\| jobRefusal\.scanId !== selectedScanId\)\) jobRefusal = null/)
  assert.match(hint, /if \(jobRefusal\) \{\s+hint\.textContent = jobRefusal\.message/)
  assert.match(read('viewer.html'), /id="job-type-hint" role="status" aria-live="polite"/)
})
