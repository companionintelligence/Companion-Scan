/**
 * How server/main.ts is wired to the deletion modules, read from its source, for what no request can show: that the pump
 * looks at the "scan being deleted" and "session being deleted" marks after it has found a job and before it starts it
 * (server/scan_job_guard.ts), that a deletion stops only jobs the pump is running and is finished by a job put at the front
 * of the queue, that a restart holds a waiting deletion's marks before it hands the pump any job, and that while a scan is
 * being deleted no export of its world is served and no export job reads it (C-01). main.ts serves at import and cannot be
 * imported, and the windows these close are a few milliseconds wide, so a request cannot be made to land in them. It also
 * checks that main.ts tells the readers that read the files themselves (the agent's reads, the assist reads, the capture
 * review) what is being deleted; what each does with that is run in its own test. The rest of the wiring (the routes, the
 * 202 and what it hides, the deletion a restart finishes, the finalize link, the purge's default world) is run by
 * tests/unit/server/keyframe_routes.test.ts against the real server.
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const MAIN = await fs.readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')

function dispatchBody(): string {
  const start = MAIN.indexOf('async function _dispatchWorldJob(')
  assert(start > 0, 'the dispatch function is where it was')
  return MAIN.slice(start, MAIN.indexOf('\n}\n', start))
}

test('the pump checks the mark under the world\'s lock, after finding the job and before it marks it processing', () => {
  const body = dispatchBody()
  const lock = body.indexOf('updateWorld(slug, (world) => {')
  const found = body.indexOf('const job = world.jobs.find(j => j.jobId === jobId)')
  const queued = body.indexOf("job.status !== 'queued') return null")
  const mark = body.indexOf('jobIsForScanBeingDeleted(job)')
  const starts = body.indexOf("job.status = 'processing'")
  assert(lock > 0 && found > lock && queued > found, 'the job is looked up inside updateWorld, which holds the world\'s lock')
  assert(mark > queued, 'the mark is read after the job is found to be queued')
  assert(starts > mark, 'and before the job is marked as processing, so a job for a scan being deleted never starts')
  assertEquals(body.split('jobIsForScanBeingDeleted(').length - 1, 1, 'one check, at the one place a job starts')
})

test('a job the pump did not start because its scan is being deleted is recorded as failed and starts nothing', () => {
  const body = dispatchBody()
  const refused = body.slice(body.indexOf('jobIsForScanBeingDeleted(job)'), body.indexOf("job.status = 'processing'"))
  assertMatch(refused, /job\.status = 'failed'/)
  assertMatch(refused, /SCAN_BEING_DELETED_NOTE/)
  assertMatch(refused, /return null/, 'the dispatch then returns without running anything')
})

test('both delete routes call the deletion module and nothing in them touches a file themselves', () => {
  const start = MAIN.indexOf('const scanWorlds = scanWorldSide(')
  assert(start > 0)
  const end = MAIN.indexOf('// ── Capture sessions — streaming keyframe ingestion')
  const routes = MAIN.slice(start, end)
  assertMatch(routes, /await deleteScan\(filename,/)
  assertMatch(routes, /await deleteAllScans\(/)
  assert(!/\bfs\.(rm|rmdir|unlink|readdir|stat)\(/.test(routes), 'the routes call the module; they remove no file themselves')
  assertMatch(routes, /scanWorldSide\(\{ mutateWorldFiles, worldExportPath, worldsDir: WORLDS_DIR \}\)/)
})

test('the session mark is read at the same place, and a job that would read frames being deleted fails without starting', () => {
  const body = dispatchBody()
  const scanMark = body.indexOf('jobIsForScanBeingDeleted(job)')
  const sessionMark = body.indexOf('jobIsForSessionBeingDeleted(world, job)')
  const starts = body.indexOf("job.status = 'processing'")
  assert(sessionMark > scanMark && starts > sessionMark, 'after the scan mark, under the same lock, and before the job starts')
  assertEquals(body.split('jobIsForSessionBeingDeleted(').length - 1, 1, 'one check, at the one place a job starts')
  const refused = body.slice(sessionMark, starts)
  assertMatch(refused, /job\.status = 'failed'/)
  assertMatch(refused, /SESSION_BEING_DELETED_NOTE/)
  assertMatch(refused, /return null/)
})

function functionBody(name: string): string {
  const start = MAIN.indexOf(`function ${name}(`)
  assert(start > 0, `${name} is where it was`)
  return MAIN.slice(start, MAIN.indexOf('\n}\n', start))
}

test('a deletion stops only the jobs the pump is running, with the deletion as the reason, and is finished by a job put first', () => {
  const stop = functionBody('stopJobsForDeletion')
  assertMatch(stop, /new StoppedForDeletion\(what\)/)
  assertMatch(stop, /worldJobPump\.stop\(jobId, reason\)/)
  // A job the worlds say is processing but the pump is not running has nothing to stop, and would be waited for forever.
  assertMatch(functionBody('scanDeletionDeps'), /worldJobPump\.isRunning\(job\.jobId\)/)
  assertMatch(functionBody('sessionDeletionJobs'), /worldJobPump\.isRunning\(job\.jobId\)/)
  const queue = functionBody('queueDeletionJob')
  assertMatch(queue, /updateWorld\('default'/)
  assertMatch(queue, /worldJobPump\.enqueueFirst\(world\.shareSlug, value\.job\.jobId, after\)/)
  assert(!/worldJobPump\.enqueue\(/.test(queue), 'never at the back of the queue')
})

test('a restart holds the marks of every deletion kept for later before it hands the pump any job, and hands it those first', () => {
  const boot = functionBody('recoverWorldJobsOnBoot')
  const holdScan = boot.indexOf('holdScanDeletion(')
  const holdSession = boot.indexOf('holdSessionDeletion(')
  const deletionsFirst = boot.indexOf('for (const { shareSlug, job } of deletions) worldJobPump.enqueue(shareSlug, job.jobId)')
  const others = boot.indexOf('if (!isDeletionJob(job)) worldJobPump.enqueue(shareSlug, job.jobId)')
  assert(holdScan > 0 && holdSession > 0, 'both kinds of deletion hold their marks again')
  assert(deletionsFirst > holdScan && deletionsFirst > holdSession, 'the marks are up before the first job is handed over')
  assert(others > deletionsFirst, 'and every other job goes behind the deletions')
  assertEquals(boot.split('worldJobPump.enqueue(').length - 1, 2, 'no other path hands the pump a recovered job')
})

test('while a scan is being deleted no export of its world is served, an export job leaves it out, and so does the agent (C-01)', () => {
  // The deletion removes the exports that hold the scan before it answers 202 (keyframe_routes.test.ts). An export-world job
  // that was past its last check when the deletion asked it to stop can still write one after that, which the deletion kept for
  // later removes once the job has ended: until then the route serves no export of a world that lists a scan being deleted.
  const route = MAIN.slice(MAIN.indexOf("app.get('/worlds/:slug/export.glb'"), MAIN.indexOf("app.get('/worlds/:slug/scans/:filename'"))
  const asks = route.indexOf('world.scans.some((scan) => scanIsBeingDeleted(scan.filename))')
  const reads = route.indexOf('readBytes(worldExportPath(slug))')
  assert(asks > 0 && reads > asks, 'the route asks before it reads the file')
  // A job that starts later builds from the world as a reader sees it.
  assertMatch(functionBody('_runExportWorldJob'), /const world = listedWorld\(await loadWorld\(slug\)\)/)
  // The agent's reads (server/agent_mcp/place_source.ts) are told which scans and frames to leave out, as the routes are
  // (the rule itself: scan_job_guard.test.ts).
  const agent = MAIN.slice(MAIN.indexOf('const source = createFilePlaceSource({'), MAIN.indexOf('handleAgentMcpRequest(c.req.raw'))
  assertMatch(agent, /beingDeleted: whatOfScanIsBeingDeleted,/)
})

test('the assist reads and the capture review, which read the files themselves, are told what is being deleted (C-01)', () => {
  // What each does with it is run in assist_route.test.ts and capture_review_route.test.ts; only main.ts can wire it.
  const assist = MAIN.slice(MAIN.indexOf('registerAssistRoutes(app, {'), MAIN.indexOf("app.post('/scans/:filename/optimize'"))
  assertMatch(assist, /beingDeleted: whatOfScanIsBeingDeleted,/)
  assertEquals(MAIN.split('registerAssistRoutes(app,').length - 1, 1, 'mounted in one place')
  const review = MAIN.slice(MAIN.indexOf('registerCaptureReviewRoute(app, {'), MAIN.indexOf('registerAssistRoutes(app, {'))
  assertMatch(review, /isDerivedScanFile, sessionIsBeingDeleted \}\)/)
  // A scan being deleted is answered 404 by the guard on /scans/*, which goes in before the route.
  const guard = MAIN.indexOf("app.use('/scans/*', async (c, next) => {")
  assert(guard > 0 && guard < MAIN.indexOf('registerCaptureReviewRoute(app, {'), 'the /scans/* guard is mounted before the review route')
})
