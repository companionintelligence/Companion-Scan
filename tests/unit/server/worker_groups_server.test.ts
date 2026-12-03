/**
 * The real server's boot stops a worker a killed server left running, from the records in WORKER_GROUPS_DIR, before
 * it serves (server/main.ts, server/subprocess.ts `stopLeftoverProcessGroups`). The leftover here is a `node -e`
 * process leading a group of its own, as a worker started with `processGroup` does, with a record that names a server
 * which has exited. The server is the one the harness starts, whose records are in its temp folder, not in the
 * checkout's .runtime/worker-groups. POSIX only: there are no process groups on Windows here.
 *
 * tests/unit/node/wp-worker-groups-wiring.test.ts holds the order of the boot calls in main.ts; this shows they run.
 *
 * Run: node --test tests/unit/server/worker_groups_server.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { startServer } from './server_core_harness.ts'
import { gone, HANG, isRunning } from './fake_worker.ts'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** A pid that no process has any more: a child's, after it has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise((resolve) => child.once('exit', resolve))
  return child.pid!
}

test('the server stops a worker a killed server left running, from WORKER_GROUPS_DIR, before it serves', { skip: process.platform === 'win32' }, async () => {
  // Detached, as subprocess.ts starts a worker with `processGroup`: it leads a group of its own.
  const leftover = spawn(process.execPath, ['-e', HANG], { detached: true, stdio: 'ignore' })
  const startedAt = Date.now()
  const pid = leftover.pid!
  const killedServer = await deadPid()
  let recordsDir = ''
  try {
    const server = await startServer({}, async ({ root }) => {
      recordsDir = `${root}/worker-groups`
      await fs.mkdir(recordsDir, { recursive: true })
      await fs.writeFile(`${recordsDir}/${pid}.json`, JSON.stringify({ pid, serverPid: killedServer, startedAt, command: ['python3', 'worker.py'] }))
    })
    try {
      // Stopped at boot, which waits for the group to end before it requeues jobs and serves. The second allowed here is
      // for this process, the leftover's parent, to reap it.
      assert(await gone(pid, 1_000), `the leftover worker ${pid} was still running once the server listened`)
      assertEquals(await fs.readdir(recordsDir), [], 'its record is removed')
      assertStringIncludes(server.log(), `[workers] stopped process group ${pid}, left running by server ${killedServer}: python3 worker.py`)
    } finally {
      await server.stop()
    }
  } finally {
    if (isRunning(pid)) leftover.kill('SIGKILL')
  }
})
