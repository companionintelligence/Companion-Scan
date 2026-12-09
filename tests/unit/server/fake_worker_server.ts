/**
 * A stand-in server, for tests/unit/server/process_groups.test.ts. It does what server/main.ts does at boot
 * (`stopProcessGroupsOnExit`), starts one worker the way the server starts it, and prints a line once the worker runs.
 * Then it runs until it is stopped, or with `exit` it exits at once.
 *
 *   node tests/unit/server/fake_worker_server.ts <record dir> [exit]
 *     A stand-in worker in a process group of its own, which starts a child of its own. Prints `<worker pid> <child pid>`.
 *   node tests/unit/server/fake_worker_server.ts <record dir> python <interpreter>
 *     A Python worker that calls scripts/_exit_with_parent.py as the repo's workers do and starts a child, started as
 *     the runners start them (`REPO_WORKER`, stdout and stderr piped and never read here). Prints
 *     `<worker pid> <child pid> armed|not-armed`.
 *   node tests/unit/server/fake_worker_server.ts <record dir> splat-detect|sensenova <options json> <started file>
 *     The runner itself, given those options, whose stand-in worker writes `started` once it runs (fake_worker.ts,
 *     `hangingWorkerScript`). Prints what it wrote.
 *   node tests/unit/server/fake_worker_server.ts <record dir> fast <count>
 *     `count` workers that end at once, each run as the floor-plan job runs its worker (`REPO_WORKER` under
 *     `runWithDeadline`, a 2 s deadline). Prints what each run returned, as one line of JSON, and exits.
 *
 * Not a test file: `npm run test:server` runs only `*.test.ts`.
 */
import { runWithDeadline } from '../../../server/run_with_deadline.ts'
import { REPO_WORKER, spawnCommand, stopProcessGroupsOnExit } from '../../../server/subprocess.ts'
import { runSenseNovaVision } from '../../../server/sensenova_vision.ts'
import { runSplatDetect } from '../../../server/splat/splat_detect.ts'
import { firstLine, WORKER_WITH_CHILD } from './fake_worker.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const SCRIPTS = fileURLToPath(new URL('../../../scripts', import.meta.url))

/** Calls the helper first, as the repo's workers do, then starts a child and prints `<child pid> armed|not-armed`. */
const PYTHON_WORKER = [
  'import subprocess, sys, time',
  `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})`,
  'from _exit_with_parent import exit_with_parent',
  'watching = exit_with_parent("test worker")',
  'child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], stdin=subprocess.DEVNULL)',
  'print(child.pid, "armed" if watching else "not-armed", flush=True)',
  'time.sleep(60)',
].join('\n')

/** What `path` holds once it is there, waiting up to ten seconds. */
async function whenWritten(path: string): Promise<string> {
  const until = Date.now() + 10_000
  for (;;) {
    try {
      return (await fs.readFile(path, 'utf8')).trim()
    } catch (error) {
      if (Date.now() >= until) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

const [dir, mode, ...rest] = process.argv.slice(2)
stopProcessGroupsOnExit(dir!)
if (mode === 'splat-detect' || mode === 'sensenova') {
  const [options, started] = rest
  // Not awaited: the stand-in runs until it is stopped.
  void (mode === 'splat-detect' ? runSplatDetect(JSON.parse(options!)) : runSenseNovaVision(JSON.parse(options!)))
  process.stdout.write(`${await whenWritten(started!)}\n`)
} else if (mode === 'fast') {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim()
  const runs = []
  for (let i = 0; i < Number(rest[0]); i++) {
    const out = await runWithDeadline('/bin/sh', {
      ...REPO_WORKER,
      args: ['-c', 'echo out; echo err >&2; exit 3'],
      stdout: 'piped',
      stderr: 'piped',
    }, 2_000, 500)
    runs.push({ code: out.code, timeoutReason: out.timeoutReason, stdout: text(out.stdout), stderr: text(out.stderr) })
  }
  process.stdout.write(`${JSON.stringify(runs)}\n`)
  process.exit(0)
} else if (mode === 'python') {
  const worker = await spawnCommand(rest[0]!, {
    ...REPO_WORKER,
    args: ['-I', '-B', '-c', PYTHON_WORKER],
    stdout: 'piped',
    stderr: 'piped',
  })
  process.stdout.write(`${worker.pid} ${await firstLine(worker.stdout)}\n`)
} else {
  // stdin 'null': this worker does not watch its stdin as the repo's Python workers do, so only the server stops it.
  const worker = await spawnCommand(process.execPath, {
    args: ['-e', WORKER_WITH_CHILD],
    processGroup: true,
    stdin: 'null',
    stdout: 'piped',
  })
  const child = await firstLine(worker.stdout)
  process.stdout.write(`${worker.pid} ${child}\n`)
  if (mode === 'exit') process.exit(0)
}
setInterval(() => {}, 1_000)
