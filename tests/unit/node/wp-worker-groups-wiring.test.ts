/**
 * S-11 of the 2026-12-02 iOS review: how server/main.ts wires the worker process groups in at boot.
 *
 * server/main.ts cannot be imported here (a server that listens at import), so, like wp-15b2-register-wiring.test.ts,
 * these read the source and are named "source shape:". They claim no behaviour: that the calls work is
 * tests/unit/server/process_groups.test.ts, and that the real server's boot stops a leftover worker before it serves is
 * tests/unit/server/worker_groups_server.test.ts. What they hold is the order a moved line silently breaks: a job left
 * running by a killed server must not be requeued while that server's worker still runs it, and the server must not
 * start a worker before it stops its workers when it stops.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-worker-groups-wiring.test.ts
 * `npm run test:wave` runs every wp-*.test.ts here: the name is what wires it in.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const server = readFileSync(join(ROOT, 'server/main.ts'), 'utf8')

test('source shape: the records folder is WORKER_GROUPS_DIR, with the checkout\'s .runtime/worker-groups as the default', () => {
  assert.match(server, /const WORKER_GROUPS_DIR = process\.env\.WORKER_GROUPS_DIR \?\? '\.\/\.runtime\/worker-groups'/)
})

test('source shape: leftover workers are stopped, and stopping with the server is set up, before any job is requeued or served', () => {
  const leftovers = server.indexOf('await stopLeftoverProcessGroups(WORKER_GROUPS_DIR)')
  const onExit = server.indexOf('stopProcessGroupsOnExit(WORKER_GROUPS_DIR)')
  const requeue = server.indexOf('await recoverWorldJobsOnBoot()')
  const serve = server.indexOf('const server = serve(')
  assert.ok(leftovers > 0, 'the boot stops what a killed server left running')
  assert.ok(onExit > 0, 'the server stops its workers when it stops')
  assert.ok(requeue > 0 && serve > 0)
  assert.ok(leftovers < requeue, 'a requeued job would start beside the worker a killed server left running it')
  assert.ok(onExit < requeue, 'a requeued job\'s worker would start before the server stops its workers when it stops')
  assert.ok(requeue < serve)
  // Each is called once: a second stopProcessGroupsOnExit would name another folder, and a second sweep could stop a
  // group this server started in between.
  assert.equal(server.split('stopLeftoverProcessGroups(').length - 1, 1)
  assert.equal(server.split('stopProcessGroupsOnExit(').length - 1, 1)
})

test('source shape: every child a runner starts is a group before the first job is requeued, so the native tools are stopped too', () => {
  const onExit = server.indexOf('stopProcessGroupsOnExit(WORKER_GROUPS_DIR)')
  const grouped = server.indexOf('groupRunsByDefault()')
  const requeue = server.indexOf('await recoverWorldJobsOnBoot()')
  assert.ok(grouped > 0, 'the server starts what its runners run, Brush and COLMAP among them, in a group it stops')
  // Groups are stopped by the call before it, and a group nobody stops is no better than none; and a job the boot requeues
  // starts at once, so a tool it started first would be one this server never stops.
  assert.ok(onExit < grouped, 'a group would start before the server stops its groups when it stops')
  assert.ok(grouped < requeue, 'a requeued job\'s tool would start outside a group, and be left running when the server stops')
  assert.equal(server.split('groupRunsByDefault()').length - 1, 1)
})
