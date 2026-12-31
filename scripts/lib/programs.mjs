/**
 * How the scripts start other programs, so that they work on Windows as well as on macOS and Linux.
 */
import { spawn, spawnSync } from 'node:child_process'

const isWindows = process.platform === 'win32'

/**
 * spawn() that also works on Windows.
 *
 * Node >= 18.20 refuses to launch .cmd/.bat shims (which is what `npx` and
 * `npm` are on Windows) unless a shell is used — it throws EINVAL. Shell mode
 * re-joins argv into one command string, so any argument containing spaces
 * has to be quoted here or it would split apart.
 *
 * A path to an .exe is started without the shell, which would cut it at its
 * first space: Node itself is C:\Program Files\nodejs\node.exe by default.
 */
export function spawnCompat(cmd, args, opts = {}) {
  if (!isWindows || /\.exe$/i.test(cmd)) return spawn(cmd, args, opts)
  const quoted = args.map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a))
  return spawn(cmd, quoted, { ...opts, shell: true })
}

/**
 * Runs `command` in this script's place: on the same terminal, and its exit code becomes this script's. A signal that
 * asks this script to stop goes on to it. Windows has none to pass on: there, Ctrl-C reaches every program on the
 * console, and this script waits for the other one to end.
 */
export function runInPlace(command, args) {
  const child = spawn(command, args, { stdio: 'inherit' })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { if (!isWindows) child.kill(signal) })
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1 })
  child.on('exit', (code) => { process.exitCode = code ?? 1 })
}

/**
 * The names Python 3 goes by, the best one first. On Windows that is `python`: a virtual environment there has no
 * `python3`, so a `python3` that answers is another Python, without the environment's packages.
 */
export function pythonNames(platform = process.platform) {
  return platform === 'win32' ? [['python'], ['python3'], ['py', '-3']] : [['python3'], ['python']]
}

/** Whether `name` starts Python 3. Windows has a `python` and a `python3` of its own that only name the Microsoft Store. */
function startsPython3([command, ...args]) {
  const run = spawnSync(command, [...args, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' })
  return run.status === 0 && run.stdout.trim() === '3'
}

/** The first of `names` that starts Python 3, as a command and its first arguments, or null. */
export function findPython(names = pythonNames(), works = startsPython3) {
  return names.find((name) => works(name)) ?? null
}
