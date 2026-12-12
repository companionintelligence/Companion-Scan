/**
 * Process groups (server/subprocess.ts). A worker started with `processGroup` is stopped whole, with what it started:
 * at its deadline, when the server is stopped, and, when the server was killed before it could stop it, by the next
 * server before that one requeues the job. A Python worker also stops at once when its server is killed outright: the
 * repo's own watch their stdin (scripts/_exit_with_parent.py), and splat-detect and SenseNova run under
 * server/exit_with_parent.ts, which watches it for them. The workers are `node -e` and `sh` scripts (fake_worker.ts)
 * and the real Python helper, and the server is fake_worker_server.ts. POSIX only: there are no process groups on
 * Windows here.
 *
 * Run: node --test tests/unit/server/process_groups.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { whichPath } from '../../../server/exec_probe.ts'
import { runWithDeadline, within } from '../../../server/run_with_deadline.ts'
import {
  elapsedOf,
  REPO_WORKER,
  runCommand,
  spawnCommand,
  type SpawnedCommand,
  stopLeftoverProcessGroups,
  stopProcessGroups,
  underExitWithParent,
} from '../../../server/subprocess.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import {
  firstLine,
  gone,
  groupGone,
  HANG,
  hangingWorkerScript,
  isRunning,
  killGroupQuietly,
  WORKER_WITH_CHILD,
} from './fake_worker.ts'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const skip = process.platform === 'win32'
const SERVER = fileURLToPath(new URL('./fake_worker_server.ts', import.meta.url))
const PYTHON = skip ? null : await whichPath('python3')
const BASH = skip ? null : await whichPath('bash')

/** A pid that no process has any more: a child's, after it has exited. */
async function deadPid(): Promise<number> {
  const child = await spawnCommand(process.execPath, { args: ['-e', ''], stdin: 'null' })
  await child.status
  return child.pid
}

/**
 * Starts the stand-in server, and returns it with the pids of its worker and of the worker's child. Without `exit` the
 * server runs until it is stopped, and this file does not end while it runs: the caller stops it, pass or fail.
 */
async function startServer(dir: string, mode?: 'exit'): Promise<{ server: SpawnedCommand; worker: number; child: number }> {
  const server = await spawnCommand(process.execPath, { args: [SERVER, dir, ...(mode ? [mode] : [])], stdin: 'null', stdout: 'piped' })
  try {
    const [worker, child] = (await firstLine(server.stdout)).split(' ').map(Number)
    assert(Number.isSafeInteger(worker) && Number.isSafeInteger(child), 'the stand-in server printed its worker and its child')
    return { server, worker: worker!, child: child! }
  } catch (error) {
    // SIGTERM, not SIGKILL: the server then stops its worker and the worker's child itself. Left running, they would hold
    // this run's stderr, and it would not end.
    server.kill('SIGTERM')
    throw error
  }
}

/**
 * Waits up to ten seconds for the server's record of group `pid` in `dir`. The server writes it in the background
 * (`spawnCommand`), so on a busy machine the line with the pids can get here first. Read, not listed: the file is there
 * before its contents are, and a server killed in between leaves a record that names nothing. The caller asserts what
 * is there.
 */
async function recordWritten(dir: string, pid: number): Promise<void> {
  const until = Date.now() + 10_000
  while (Date.now() < until) {
    try {
      JSON.parse(await fs.readFile(`${dir}/${pid}.json`, 'utf8'))
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

test('the Python workers this repo ships are started in a group of their own, with a stdin pipe to watch', () => {
  assertEquals(REPO_WORKER, { processGroup: true, stdin: 'piped' })
})

test('at its deadline a worker in a group of its own is killed with its child, and the run ends with their output', { skip }, async () => {
  const out = await runWithDeadline(
    process.execPath,
    { args: ['-e', WORKER_WITH_CHILD], processGroup: true, stdin: 'null', stdout: 'piped', stderr: 'piped' },
    500,
    5_000,
  )
  assertStringIncludes(out.timeoutReason ?? '', 'timed out after 500 ms')
  // The child shares the worker's stdout. Output comes back only once the pipe has closed, which is once the child is
  // gone too: without the group, the child would hold it open and the run would return empty after the grace period
  // (wp-j-run-with-deadline.test.ts).
  const child = Number(new TextDecoder().decode(out.stdout).trim())
  assert(Number.isSafeInteger(child) && child > 0, `the worker's output came back: ${JSON.stringify(new TextDecoder().decode(out.stdout))}`)
  assert(await gone(child), `the worker's child ${child} was left running`)
})

// A worker can end in the time it takes to write its group's record. The server's runs read its exit and its output from
// the pipes, so those must already be watched when spawnCommand returns: a pipe first read after it has closed is never
// seen to end, and the job then waits for its deadline (the floor-plan jobs in floor_plan_server.test.ts did, on Linux).
test('a worker that ends while its group is being recorded is seen to end at once, with what it wrote', { skip }, async () => {
  const dir = await makeTempDir({ prefix: 'process-groups-' })
  const server = await spawnCommand(process.execPath, { args: [SERVER, dir, 'fast', '5'], stdin: 'null', stdout: 'piped' })
  try {
    const line = await within(firstLine(server.stdout), 30_000, null)
    assert(line !== null, 'the stand-in server never reported its runs')
    const ran = { code: 3, timeoutReason: null, stdout: 'out', stderr: 'err' }
    assertEquals(JSON.parse(line), [ran, ran, ran, ran, ran])
  } finally {
    server.kill('SIGKILL')
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('stopProcessGroups stops each running group, and nothing started without one', { skip }, async () => {
  const grouped = await spawnCommand(process.execPath, { args: ['-e', HANG], processGroup: true, stdin: 'null' })
  const alone = await spawnCommand(process.execPath, { args: ['-e', HANG], stdin: 'null' })
  const finished = await spawnCommand(process.execPath, { args: ['-e', ''], processGroup: true, stdin: 'null' })
  await finished.status
  try {
    const stopped = stopProcessGroups('SIGTERM')
    assertEquals(stopped, [grouped.pid], 'only the group whose leader still runs is stopped')
    assertEquals((await grouped.status).code, 143)
    assert(isRunning(alone.pid), 'a child started without a group of its own is not the server\'s to stop this way')
  } finally {
    alone.kill('SIGKILL')
    grouped.kill('SIGKILL')
  }
})

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const) {
  test(`a server stopped by ${signal} stops its worker and the worker's child, and ends by ${signal} (${code} in a shell)`, { skip }, async () => {
    const dir = await makeTempDir({ prefix: 'process-groups-' })
    const { server, worker, child } = await startServer(dir)
    try {
      process.kill(server.pid, signal)
      // Ended by the signal, not an exit with its code: systemd counts the one as a clean stop and the other as a failure.
      const status = await server.status
      assertEquals([status.code, status.signal], [code, signal])
      assert(await gone(worker), `worker ${worker} outlived the server`)
      assert(await gone(child), `the worker's child ${child} outlived the server`)
    } finally {
      server.kill('SIGKILL')
      for (const pid of [worker, child]) if (isRunning(pid)) process.kill(pid, 'SIGKILL')
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
}

test('a server that exits stops its worker and the worker\'s child', { skip }, async () => {
  const dir = await makeTempDir({ prefix: 'process-groups-' })
  const { server, worker, child } = await startServer(dir, 'exit')
  try {
    assertEquals((await server.status).code, 0)
    assert(await gone(worker), `worker ${worker} outlived the server`)
    assert(await gone(child), `the worker's child ${child} outlived the server`)
  } finally {
    server.kill('SIGKILL')
    for (const pid of [worker, child]) if (isRunning(pid)) process.kill(pid, 'SIGKILL')
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a worker a killed server left running is stopped by the next one, from the record the first one kept', { skip }, async () => {
  const dir = await makeTempDir({ prefix: 'process-groups-' })
  const { server, worker, child } = await startServer(dir)
  try {
    await recordWritten(dir, worker)
    assertEquals(await fs.readdir(dir), [`${worker}.json`], 'the server keeps a record of its running worker')
    process.kill(server.pid, 'SIGKILL')
    assertEquals((await server.status).code, 137)
    assert(isRunning(worker), 'a server killed outright stops nothing itself')

    const left = await stopLeftoverProcessGroups(dir, 2_000)
    assertEquals(left.map(({ pid, serverPid, outcome }) => ({ pid, serverPid, outcome })), [
      { pid: worker, serverPid: server.pid, outcome: 'stopped' },
    ])
    assertEquals(left[0]!.command[0], process.execPath)
    assert(await gone(worker), `worker ${worker} was left running`)
    assert(await gone(child), `the worker's child ${child} was left running`)
    assertEquals(await fs.readdir(dir), [], 'the record is removed')
  } finally {
    server.kill('SIGKILL')
    for (const pid of [worker, child]) if (isRunning(pid)) process.kill(pid, 'SIGKILL')
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a leftover record is acted on only when its server has stopped and its pid is still the process it names', { skip }, async () => {
  const dir = await makeTempDir({ prefix: 'process-groups-' })
  // A group that runs now, but did not start when its record says: the pid was given to another process since. Started
  // outside subprocess.ts, as another program's process would be.
  const other = spawn(process.execPath, ['-e', HANG], { detached: true, stdio: 'ignore' })
  const otherPid = other.pid!
  // A server that is still running: its records are its own.
  const liveServer = await spawnCommand(process.execPath, { args: ['-e', HANG], stdin: 'null' })
  // A group this process runs, standing in for the server that reads the records.
  const mine = await spawnCommand(process.execPath, { args: ['-e', HANG], processGroup: true, stdin: 'null' })
  const stoppedServer = await deadPid()
  const ended = await deadPid()
  const endedEarlier = await deadPid()
  const record = (pid: number, serverPid: number, startedAt: number) =>
    JSON.stringify({ pid, serverPid, startedAt, command: ['python3', 'worker.py'] })
  try {
    await fs.writeFile(`${dir}/${otherPid}.json`, record(otherPid, stoppedServer, Date.now() - 3_600_000))
    await fs.writeFile(`${dir}/${ended}.json`, record(ended, stoppedServer, Date.now() - 60_000))
    await fs.writeFile(`${dir}/live.json`, record(otherPid, liveServer.pid, Date.now()))
    await fs.writeFile(`${dir}/${mine.pid}.json`, record(mine.pid, process.pid, Date.now()))
    // Left by an earlier server that had this process's pid, as the container's server is pid 1 at every start.
    await fs.writeFile(`${dir}/${endedEarlier}.json`, record(endedEarlier, process.pid, Date.now() - 60_000))
    await fs.writeFile(`${dir}/broken.json`, 'not json')

    const left = await stopLeftoverProcessGroups(dir, 1_000)
    const outcomes = Object.fromEntries(left.map((group) => [group.pid, group.outcome]))
    assertEquals(outcomes, { [otherPid]: 'not-ours', [ended]: 'gone', [endedEarlier]: 'gone' })
    assert(isRunning(otherPid), 'a process that only has the pid now is left alone')
    assert(isRunning(mine.pid), 'a group this server runs is left alone')
    assertEquals(
      (await fs.readdir(dir)).sort(),
      [`${mine.pid}.json`, 'live.json'].sort(),
      'a running server keeps its records, this one included; the rest are removed',
    )
  } finally {
    other.kill('SIGKILL')
    liveServer.kill('SIGKILL')
    mine.kill('SIGKILL')
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('no record directory is no leftover', { skip }, async () => {
  assertEquals(await stopLeftoverProcessGroups('/nonexistent/process-groups'), [])
})

// ── A server killed outright ────────────────────────────────────────────────
//
// What stops a worker at once when nothing in its server ran to stop it. Each stand-in server pipes its worker's stdout
// and stderr and never reads stderr, as the runners do, so its end of that pipe goes with it.

/** The command line `ps` gives for `pid`. */
async function commandOf(pid: number): Promise<string> {
  const out = await runCommand('ps', { args: ['-ww', '-o', 'command=', '-p', String(pid)], stdin: 'null' })
  return new TextDecoder().decode(out.stdout).trim()
}

test('a Python worker started as the runners start it stops, with its child, when its server is killed outright', { skip: skip || !PYTHON }, async () => {
  const dir = await makeTempDir({ prefix: 'process-groups-' })
  const server = await spawnCommand(process.execPath, { args: [SERVER, dir, 'python', PYTHON!], stdin: 'null', stdout: 'piped' })
  const [worker, child, state] = (await firstLine(server.stdout)).split(' ')
  try {
    assertEquals(state, 'armed', 'the worker watches its stdin')
    process.kill(server.pid, 'SIGKILL')
    await server.status
    assert(await gone(Number(worker)), `worker ${worker} outlived its server`)
    assert(await gone(Number(child)), `the worker's child ${child} outlived its server`)
  } finally {
    server.kill('SIGKILL')
    killGroupQuietly(Number(worker))
    await fs.rm(dir, { recursive: true, force: true })
  }
})

/** What runSplatDetect needs to start its analyzer, here a stand-in interpreter that hangs (`hangingWorkerScript`). */
async function splatDetectOptions(dir: string, started: string): Promise<object> {
  const detectDir = `${dir}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# never read: the stand-in interpreter ignores it\n')
  const python = `${dir}/python`
  await fs.writeFile(python, hangingWorkerScript(started), { mode: 0o755 })
  await fs.writeFile(`${dir}/scan.splat.ply`, 'ply\n')
  return { splatPlyPath: `${dir}/scan.splat.ply`, outputInteractionsPath: `${dir}/scan.interactions.json`, python, detectDir }
}

/** What runSenseNovaVision needs to start its launcher, here a stand-in that hangs (`hangingWorkerScript`). */
async function senseNovaOptions(dir: string, started: string): Promise<object> {
  const repoDir = `${dir}/sensenova`
  await fs.mkdir(`${repoDir}/scripts`, { recursive: true })
  await fs.writeFile(`${repoDir}/scripts/run_sensenova_vision.sh`, hangingWorkerScript(started))
  const sessionDir = `${dir}/sess-sensenova-0001`
  await fs.mkdir(sessionDir, { recursive: true })
  await fs.writeFile(`${sessionDir}/kf-00000.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
  const modelPath = `${dir}/model`
  await fs.mkdir(modelPath, { recursive: true })
  return { sessionDir, outputDir: `${dir}/out`, task: 'recon3d', repoDir, modelPath, bashBin: 'bash' }
}

for (const runner of ['splat-detect', 'sensenova'] as const) {
  test(`${runner}, which is not this repo's, runs under exit_with_parent.ts, and its whole group stops when its server is killed outright`, { skip: skip || !BASH }, async () => {
    const dir = await makeTempDir({ prefix: 'process-groups-' })
    const started = `${dir}/started`
    const options = runner === 'splat-detect' ? await splatDetectOptions(dir, started) : await senseNovaOptions(dir, started)
    // TMPDIR: splat-detect's working folder, which a killed server leaves behind, lands in this test's folder.
    const server = await spawnCommand(process.execPath, {
      args: [SERVER, `${dir}/groups`, runner, JSON.stringify(options), started],
      env: { TMPDIR: dir },
      stdin: 'null',
      stdout: 'piped',
    })
    const [worker, child, group] = (await firstLine(server.stdout)).split(' ').map(Number) as [number, number, number]
    try {
      assert(group !== worker, 'the worker does not lead its group')
      assertStringIncludes(await commandOf(group), `server/exit_with_parent.ts ${runner} `, 'the group is led by the supervisor')
      process.kill(server.pid, 'SIGKILL')
      await server.status
      assert(await groupGone(group), `group ${group} outlived its server`)
      assert(!isRunning(worker) && !isRunning(child))
    } finally {
      server.kill('SIGKILL')
      killGroupQuietly(group)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
}

// ── server/exit_with_parent.ts ──────────────────────────────────────────────

/** Runs `bin args` under the supervisor, as a runner does but with no stdin pipe to watch. */
async function supervised(bin: string, args: string[]) {
  const worker = underExitWithParent('test worker', bin, args)
  return await runCommand(worker.bin, { ...worker.options, stdin: 'null' })
}

test('exit_with_parent.ts passes the command its arguments as they are, and exits as it exits', { skip }, async () => {
  const echoed = await supervised(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'a b', '"c"', '', 'd,e'])
  assertEquals(JSON.parse(new TextDecoder().decode(echoed.stdout)), ['a b', '"c"', '', 'd,e'])
  assertEquals(echoed.code, 0)
  assertEquals((await supervised(process.execPath, ['-e', 'process.exit(7)'])).code, 7)
  // A signal that stopped the command is 128 + its number, as a shell gives it: the code a runner reads is the same.
  const signalled = await supervised(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"])
  assertEquals([signalled.code, signalled.signal], [143, null])
  const missing = await supervised('/nonexistent/worker', [])
  assertEquals(missing.code, 127)
  assertStringIncludes(new TextDecoder().decode(missing.stderr), 'test worker: could not start /nonexistent/worker')
})

test('exit_with_parent.ts started as the server starts it stops its whole group when its stdin closes, and not otherwise', { skip }, async () => {
  const command = underExitWithParent('test worker', process.execPath, ['-e', WORKER_WITH_CHILD])
  assertEquals([command.bin, command.options.processGroup, command.options.stdin], [process.execPath, true, 'piped'])
  const watched = await spawnCommand(command.bin, { ...command.options, stdout: 'piped', stderr: 'piped' })
  // A stdin pipe but no group of its own, as one run by hand from another program would have: it does not watch.
  const printsItsPid = underExitWithParent('test worker', process.execPath, ['-e', `process.stdout.write(process.pid + '\\n'); ${HANG}`])
  const unwatched = await spawnCommand(printsItsPid.bin, { ...printsItsPid.options, processGroup: false, stdout: 'piped', stderr: 'null' })
  const child = Number(await firstLine(watched.stdout))
  const unwatchedCommand = Number(await firstLine(unwatched.stdout))
  try {
    await watched.stdin.close()
    await unwatched.stdin.close()
    assertStringIncludes(await firstLine(watched.stderr), 'test worker: stdin closed, so the server that started this worker has gone; stopping')
    // SIGTERM to its own group ends it too; 130 if it outlives that.
    assert([143, 130].includes((await watched.status).code), 'it stopped')
    assert(await groupGone(watched.pid), 'the command or its child outlived the stop')
    assert(!isRunning(child))
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert(isRunning(unwatched.pid) && isRunning(unwatchedCommand), 'one that does not lead its group runs on')
  } finally {
    killGroupQuietly(watched.pid)
    for (const pid of [unwatchedCommand, unwatched.pid]) if (isRunning(pid)) process.kill(pid, 'SIGKILL')
  }
})

test('elapsedOf reads the times ps prints', () => {
  assertEquals(elapsedOf('00:05'), 5_000)
  assertEquals(elapsedOf('01:02:03'), 3_723_000)
  assertEquals(elapsedOf('2-03:04:05'), ((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000)
  assertEquals(elapsedOf('soon'), null)
})
