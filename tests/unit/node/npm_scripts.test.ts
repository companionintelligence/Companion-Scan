/**
 * The npm scripts have to work on Windows as well as on macOS and Linux, and one that ran no test has to fail.
 *
 * npm starts a script in cmd.exe on Windows and in sh elsewhere. `test:server` had its pattern in single quotes, and
 * cmd.exe hands those on as part of the pattern. `node --test` then found no file, said "tests 0" and exited with 0, so
 * `npm run verify` and the pre-push hook passed there without the server suite. scripts/run-tests.mjs refuses such a run.
 * The Python scripts named `python3`, which Windows answers with a note about the Microsoft Store, and `npm run test:box`
 * could not start the Node of C:\Program Files.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/npm_scripts.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPython, pythonNames, spawnCompat } from '../../../scripts/lib/programs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'npm-scripts-')))
// Windows keeps the folder a program runs in for a moment after that program was stopped.
after(() => rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 20 }))

interface Command { where: string; folder: string; words: string[] }
/** Each command of each package's npm scripts, split at `&&` and at blanks, as cmd.exe and sh both split these. */
const COMMANDS: Command[] = globSync(['package.json', '{desktop,mobile,spec}/package.json', 'subsystems/*/package.json'], { cwd: ROOT })
  .flatMap((file) => Object.entries((JSON.parse(readFileSync(join(ROOT, file), 'utf8')).scripts ?? {}) as Record<string, string>)
    .flatMap(([name, script]) => script.split(' && ').map((command) => ({
      where: `${file}: ${name}`,
      folder: join(ROOT, dirname(file)),
      words: command.split(' ').map((word) => word.replace(/^"(.*)"$/, '$1')),
    }))))

test('no npm script uses single quotes, which cmd.exe hands on to the program', () => {
  assert.ok(COMMANDS.length > 150, 'the scripts were read')
  assert.deepEqual(COMMANDS.filter(({ words }) => words.join(' ').includes("'")).map(({ where }) => where), [])
})

test('every test file an npm script names is there, and every pattern matches one', () => {
  let seen = 0
  for (const { where, folder, words } of COMMANDS) {
    if (words[0] === 'node' && (words.includes('--test') || words[1] === 'scripts/run-tests.mjs')) {
      const files = words.slice(1).filter((word) => !word.startsWith('-') && word !== 'scripts/run-tests.mjs')
      assert.ok(files.length > 0, `${where} names its tests`)
      for (const file of files) assert.ok(globSync(file, { cwd: folder }).length > 0, `${where}: ${file}`)
      seen++
    }
    if (words.includes('unittest')) {
      const file = join(folder, words[words.indexOf('-s') + 1]!, words[words.indexOf('-p') + 1]!)
      assert.ok(existsSync(file), `${where}: ${file}`)
      seen++
    }
  }
  assert.ok(seen > 100, 'the test scripts were found')
})

test('the scripts that find their tests by pattern go through run-tests.mjs, and the two suites have a time limit per file', () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>
  for (const [name, script] of Object.entries(scripts)) {
    if (script.includes('*')) assert.match(script, /^node scripts\/run-tests\.mjs /, name)
  }
  for (const suite of ['test:server', 'test:node']) assert.match(scripts[suite]!, / --test-timeout=\d+ /, suite)
})

/** scripts/run-tests.mjs in a scratch folder with a file that passes, one that fails and one that never ends. */
function runTests(...args: string[]) {
  const folder = join(SCRATCH, 'runner')
  mkdirSync(join(folder, 'good'), { recursive: true })
  mkdirSync(join(folder, 'other'), { recursive: true })
  writeFileSync(join(folder, 'good', 'a.test.mjs'), "import test from 'node:test'\ntest('first', () => {})\ntest('second', () => {})\n")
  writeFileSync(join(folder, 'other', 'failing.test.mjs'), "import test from 'node:test'\ntest('fails', () => { throw new Error('no') })\n")
  writeFileSync(join(folder, 'other', 'endless.test.mjs'), "import test from 'node:test'\ntest('passes', () => {})\nsetInterval(() => {}, 1000)\n")
  // Inside another test run, as here, `node --test` by itself runs nothing and exits with 0. This variable tells it so.
  const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'run-tests.mjs'), '--test-reporter=tap', ...args],
    { cwd: folder, env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' }, encoding: 'utf8', timeout: 120_000 })
  return { status: run.status, out: `${run.stdout}${run.stderr}` }
}

test('run-tests.mjs fails when a pattern matches no file, and names the pattern', () => {
  for (const args of [['nothing/*.test.mjs'], ["'good/*.test.mjs'"], ['good/*.test.mjs', 'good/gone.test.mjs'], ['good']]) {
    const run = runTests(...args)
    assert.equal(run.status, 1, run.out)
    assert.ok(run.out.includes(args.at(-1)!), run.out)
    assert.doesNotMatch(run.out, /^# tests/m, 'no test was started')
  }
  assert.equal(runTests().status, 1, 'no pattern at all')
})

test('run-tests.mjs runs what matches and ends as the tests did', () => {
  const good = runTests('good/*.test.mjs')
  assert.equal(good.status, 0, good.out)
  assert.match(good.out, /^# tests 2$/m)
  const failing = runTests('good/*.test.mjs', 'other/failing.test.mjs')
  assert.equal(failing.status, 1, failing.out)
  assert.match(failing.out, /^# fail 1$/m)
  // `npm run test:server -- --test-name-pattern=…` puts the option last, and `node --test` reads options only in front.
  const one = runTests('good/*.test.mjs', '--test-name-pattern=second')
  assert.equal(one.status, 0, one.out)
  assert.match(one.out, /second/)
  assert.doesNotMatch(one.out, /^\s*ok \d+ - first$/m)
})

test('a test file that never ends fails at the time limit', () => {
  const run = runTests('--test-timeout=5000', 'other/endless.test.mjs')
  assert.equal(run.status, 1, run.out)
  assert.match(run.out, /This file has not ended after 5 s/)
})

test('no npm script names python3 or python itself, and python.mjs takes the first name that starts a Python 3', () => {
  assert.deepEqual(COMMANDS.filter(({ words }) => /^python/.test(words[0]!)).map(({ where }) => where), [])
  // A virtual environment on Windows has python.exe only, so a python3 found there is another Python.
  assert.deepEqual(pythonNames('win32'), [['python'], ['python3'], ['py', '-3']])
  // The Python that CI installs packages for with `python3 -m pip` stays the one its tests run under.
  assert.deepEqual(pythonNames('linux')[0], ['python3'])
  assert.deepEqual(pythonNames('darwin')[0], ['python3'])
  const tried: string[] = []
  const works = (name: string[]) => { tried.push(name.join(' ')); return name[0] === 'py' }
  assert.deepEqual(findPython(pythonNames('win32'), works), ['py', '-3'])
  assert.deepEqual(tried, ['python', 'python3', 'py -3'])
  assert.equal(findPython(pythonNames('win32'), () => false), null)
  assert.equal(findPython([['no-such-python-here']]), null, 'a name that starts nothing is passed over')
  // A program that starts, but is no Python 3.
  assert.equal(findPython([[process.execPath]]), null)
})

test('python.mjs says what is missing when there is no Python 3, and otherwise is that Python', () => {
  const python = (path: string, ...args: string[]) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'python.mjs'), ...args],
    { env: { ...process.env, PATH: path, Path: path }, encoding: 'utf8', timeout: 60_000 })
  const none = python(SCRATCH, '-c', 'print(1)')
  assert.equal(none.status, 1, none.stderr)
  assert.match(none.stderr, /needs Python 3, and none was found/)
  if (!findPython()) return
  const run = python(process.env.PATH!, '-c', 'import sys; print(sys.version_info[0], sys.argv[1:]); sys.exit(7)', 'a b')
  assert.equal(run.stdout.trim(), "3 ['a b']", run.stderr)
  assert.equal(run.status, 7, 'its exit code comes back')
})

test('a stop signal reaches the program that a launcher runs', {
  timeout: 60_000,
  skip: process.platform === 'win32' && 'Windows sends no signals: Ctrl-C reaches every program on the console',
}, async () => {
  const folder = join(SCRATCH, 'signal')
  mkdirSync(folder)
  // It ends by itself after half a minute, should the signal not come.
  writeFileSync(join(folder, 'waits.test.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    "process.on('SIGTERM', () => { writeFileSync('stopped', ''); process.exit() })",
    'setTimeout(() => {}, 30_000)',
    "writeFileSync('started', '')",
  ].join('\n'))
  const run = spawn(process.execPath, [join(ROOT, 'scripts', 'run-tests.mjs'), 'waits.test.mjs'], { cwd: folder, stdio: 'ignore' })
  const ended = once(run, 'exit')
  const appears = async (name: string) => {
    for (let i = 0; i < 200 && !existsSync(join(folder, name)); i++) await new Promise((r) => setTimeout(r, 100))
    return existsSync(join(folder, name))
  }
  assert.ok(await appears('started'), 'the test file runs')
  run.kill('SIGTERM')
  assert.ok(await appears('stopped'), 'the signal reached the test file')
  await ended
})

test('spawnCompat starts a program whose folder has a space in its name, and hands its arguments on whole', async () => {
  // As C:\Program Files\nodejs has. A junction needs no rights on Windows, unlike a symbolic link.
  const folder = join(SCRATCH, 'Program Files')
  symlinkSync(dirname(realpathSync(process.execPath)), folder, 'junction')
  try {
    const started = spawnCompat(join(folder, basename(process.execPath)), ['-p', 'process.argv.slice(1).join()', 'a b', 'c"d'])
    let out = ''
    started.stdout.on('data', (chunk: Buffer) => { out += chunk })
    started.stderr.on('data', (chunk: Buffer) => { out += chunk })
    const [code] = await once(started, 'close')
    assert.equal(out.trim(), 'a b,c"d')
    assert.equal(code, 0)
  } finally {
    unlinkSync(folder) // the link alone, before the folder around it goes
  }
  assert.match(readFileSync(join(ROOT, 'scripts', 'test-box.mjs'), 'utf8'), /import \{ spawnCompat \} from '\.\/lib\/programs\.mjs'/)
})
