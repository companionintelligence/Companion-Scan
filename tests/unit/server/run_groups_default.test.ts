/**
 * Whether a child started under a deadline leads a process group of its own (server/run_with_deadline.ts
 * `groupRunsByDefault`).
 *
 * The server asks for it once at boot, next to the call that stops its groups when it stops, so that the native tools
 * its runners start (Brush, Spirula, splat-transform, COLMAP) are stopped with it, and found and stopped by the next
 * boot if it is killed. A process that has not asked (a script, a unit test) starts its children as before. The tests
 * run in order, and in one process: the call is the one the server makes, and it is not undone.
 *
 * What the real server does with it is tests/unit/server/native_tool_stop.test.ts. POSIX only: there are no process
 * groups on Windows here.
 *
 * Run: node --test tests/unit/server/run_groups_default.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import { whichPath } from '../../../server/exec_probe.ts'
import { groupRunsByDefault, runWithDeadline } from '../../../server/run_with_deadline.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { gone, isRunning } from './fake_worker.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const skip = process.platform === 'win32'
const SH = skip ? null : await whichPath('sh')

/** A script that prints its own pid and its process group's id. */
const WHO_AM_I = 'echo "$$ $(ps -o pgid= -p $$ | tr -d " ")"'

async function groupLeads(options: { processGroup?: boolean }): Promise<boolean> {
  const out = await runWithDeadline(SH!, { args: ['-c', WHO_AM_I], stdin: 'null', stdout: 'piped', stderr: 'piped', ...options }, 10_000)
  const [pid, pgid] = new TextDecoder().decode(out.stdout).trim().split(' ').map(Number)
  assert(Number.isSafeInteger(pid) && Number.isSafeInteger(pgid), `the script reported its pid and group: ${new TextDecoder().decode(out.stdout)}`)
  return pid === pgid
}

/** A launcher that starts a child of its own, which shares its pipes, and then waits for it. Prints the child's pid. */
const launcher = (pidFile: string) => `sleep 60 & echo $! > '${pidFile}'; echo $!; wait`

async function launcherRun(pidFile: string, options: { processGroup?: boolean }) {
  const out = await runWithDeadline(SH!, { args: ['-c', launcher(pidFile)], stdin: 'null', stdout: 'piped', stderr: 'piped', ...options }, 300, 200)
  return { out, grandchild: Number((await fs.readFile(pidFile, 'utf8')).trim()) }
}

test('before the server asks, a run starts its child in the caller\'s group, unless it says otherwise', { skip: skip || SH === null }, async () => {
  assertEquals(await groupLeads({}), false, 'a script or a test starts its children as it always did')
  assertEquals(await groupLeads({ processGroup: false }), false)
  assertEquals(await groupLeads({ processGroup: true }), true, 'a run that asks for a group still gets one')
})

test('once the server asks, every run leads a group of its own, unless it says it must not', { skip: skip || SH === null }, async () => {
  groupRunsByDefault()
  assertEquals(await groupLeads({}), true, 'the native tools, which say nothing, are in a group the server stops with itself')
  assertEquals(await groupLeads({ processGroup: true }), true)
  assertEquals(await groupLeads({ processGroup: false }), false, 'PhysAg3D keeps the single process its own stop needs')
  // Not an option that is present and undefined: that is saying nothing.
  assertEquals(await groupLeads({ processGroup: undefined }), true)
})

test('a deadline reaches what a launcher started, so its output comes back and nothing is left running', { skip: skip || SH === null }, async () => {
  const dir = await makeTempDir({ prefix: 'run-groups-' })
  let alone = 0
  try {
    const grouped = await launcherRun(`${dir}/grouped.pid`, {})
    assertStringIncludes(grouped.out.timeoutReason ?? '', 'timed out after 300 ms')
    assertEquals(new TextDecoder().decode(grouped.out.stdout).trim(), String(grouped.grandchild), 'the output written before the kill came back')
    assert(await gone(grouped.grandchild, 3_000), `the launcher's child ${grouped.grandchild} was left running`)

    // Without a group the launcher's child outlives the kill and holds the pipes, so nothing comes back (wp-j-run-with-deadline.test.ts).
    const single = await launcherRun(`${dir}/alone.pid`, { processGroup: false })
    alone = single.grandchild
    assertEquals(single.out.stdout.length, 0)
    assert(isRunning(alone), 'the launcher\'s child was left running, as before')
  } finally {
    if (alone > 0) {
      try {
        process.kill(alone, 'SIGKILL')
      } catch { /* gone */ }
    }
    await fs.rm(dir, { recursive: true, force: true })
  }
})
