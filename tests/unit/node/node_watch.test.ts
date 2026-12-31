/**
 * `npm run server` starts the API server again when one of its files is written, and leaves it alone when one is read.
 *
 * Windows reports a new last-access time as it reports an edit, and `node --watch` starts the program again for either. A
 * virus scanner sets those times, and so does the server's own start, so the API went down several times in the first
 * seconds after `npm start`. scripts/node-watch.mjs looks at the modification times there. This runs the `server` script
 * of package.json on a small program in a scratch folder.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/node_watch.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FOLDER = realpathSync(mkdtempSync(join(tmpdir(), 'node-watch-')))
// Windows keeps the folder a program runs in for a moment after that program was stopped.
after(() => rmSync(FOLDER, { recursive: true, force: true, maxRetries: 20 }))

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** Writes `text` to `file` a second from now: by then the watcher has heard which files the program loaded. */
async function edit(file: string, text: string) {
  await sleep(1000)
  writeFileSync(file, text)
}

test('npm run server starts again after an edit, not after a read, and comes back once a broken file is mended or a missing one is made', { timeout: 180_000 }, async () => {
  const dep = join(FOLDER, 'server', 'dep.ts')
  mkdirSync(dirname(dep))
  writeFileSync(join(FOLDER, 'server', 'main.ts'),
    "import { Worker } from 'node:worker_threads'\nimport { word } from './dep.ts'\nconsole.log(`started ${word} ${process.env.SAID}.`)\n" +
    "new Worker(new URL('./worker.ts', import.meta.url))\nsetInterval(() => {}, 1000)\n")
  writeFileSync(dep, "export const word: string = 'one'\n")
  writeFileSync(join(FOLDER, 'server', 'worker.ts'), '')
  writeFileSync(join(FOLDER, '.env'), 'SAID=before\n')
  // A whole second, so that utimes() can set the same modification time again.
  const written = new Date('2026-01-01T00:00:00Z')
  utimesSync(dep, written, written)

  const script = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts.server as string
  const [program, ...args] = script.split(' ').map((word) => word.startsWith('scripts/') ? join(ROOT, word) : word)
  assert.equal(program, 'node')
  await sleep(1000) // macOS may report these new files to a watcher that starts at once
  const child = spawn(process.execPath, args, { cwd: FOLDER, stdio: ['ignore', 'pipe', 'pipe'] })
  const ended = once(child, 'exit')
  let out = ''
  child.stdout.on('data', (chunk: Buffer) => { out += chunk })
  child.stderr.on('data', (chunk: Buffer) => { out += chunk })
  const starts = () => [...out.matchAll(/started (.*)\./g)].map((match) => match[1])
  const startedAs = async (...words: string[]) => {
    for (let i = 0; i < 400 && starts().length < words.length; i++) await sleep(100)
    assert.deepEqual(starts(), words, out)
  }
  try {
    await startedAs('one before')
    readFileSync(dep)
    // What a read leaves behind where Windows keeps last-access times.
    if (process.platform === 'win32') utimesSync(dep, new Date(), written)
    await sleep(3000)
    assert.deepEqual(starts(), ['one before'], `started again although nothing was written:\n${out}`)

    await edit(dep, "export const word: string = 'two'\n")
    await startedAs('one before', 'two before')

    await edit(dep, 'export const word: string =\n')
    for (let i = 0; i < 400 && !/ERR_INVALID_TYPESCRIPT_SYNTAX/.test(out); i++) await sleep(100)
    assert.match(out, /ERR_INVALID_TYPESCRIPT_SYNTAX/)
    await edit(dep, "export const word: string = 'three'\n")
    await startedAs('one before', 'two before', 'three before')

    await edit(join(FOLDER, '.env'), 'SAID=after\n')
    await startedAs('one before', 'two before', 'three before', 'three after')

    await edit(join(FOLDER, 'server', 'worker.ts'), 'export {}\n')
    await startedAs('one before', 'two before', 'three before', 'three after', 'three after')

    // An import of a file that is made only afterwards.
    await edit(dep, "export { word } from './late.ts'\n")
    for (let i = 0; i < 400 && !/ERR_MODULE_NOT_FOUND/.test(out); i++) await sleep(100)
    assert.match(out, /ERR_MODULE_NOT_FOUND/)
    await edit(join(FOLDER, 'server', 'late.ts'), "export const word: string = 'four'\n")
    await startedAs('one before', 'two before', 'three before', 'three after', 'three after', 'four after')

    // The same in a worker, whose error ends the program at once. `node --watch` itself does not come back from that.
    if (process.platform === 'win32') {
      await edit(join(FOLDER, 'server', 'worker.ts'), "import './later.ts'\n")
      for (let i = 0; i < 400 && !/Cannot find module .*later\.ts/.test(out); i++) await sleep(100)
      assert.match(out, /Cannot find module .*later\.ts/)
      await edit(join(FOLDER, 'server', 'later.ts'), 'export {}\n')
      await startedAs('one before', 'two before', 'three before', 'three after', 'three after', 'four after', 'four after', 'four after')
    }
  } finally {
    child.kill()
    await ended
  }
})
