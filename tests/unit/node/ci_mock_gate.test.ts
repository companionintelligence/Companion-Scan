/**
 * scripts/ci-mock-gate.mjs (`npm run gate:mock`) leaves no server running, and scores no server but its own.
 *
 * It stopped its server by process group. Windows has none: the call failed there, unseen, and the server kept port 8098
 * after every run. The next run then scored that old server. This runs a copy of the script beside a stand-in server,
 * corpus and scorer, and then asks the port.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/ci_mock_gate.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FOLDER = realpathSync(mkdtempSync(join(tmpdir(), 'mock-gate-')))
// Windows keeps the folder a program runs in for a moment after that program was stopped.
after(() => rmSync(FOLDER, { recursive: true, force: true, maxRetries: 20 }))

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, done))
  const { port } = server.address() as AddressInfo
  await new Promise((done) => server.close(done))
  return port
}

/** Lays out the copy of the script and its stand-ins. `score` is the program of the scorer. */
function layOut(score: string) {
  for (const folder of ['scripts', 'server']) mkdirSync(join(FOLDER, folder), { recursive: true })
  copyFileSync(join(ROOT, 'scripts', 'ci-mock-gate.mjs'), join(FOLDER, 'scripts', 'ci-mock-gate.mjs'))
  writeFileSync(join(FOLDER, 'package.json'), JSON.stringify({ private: true, scripts: { 'gen:test-data': 'node -v' } }))
  writeFileSync(join(FOLDER, 'scripts', 'eval-cv.mjs'), score)
  // It ends by itself after two minutes, should the script leave it running.
  writeFileSync(join(FOLDER, 'server', 'main.ts'), [
    "import { createServer } from 'node:http'",
    "createServer((_, res) => res.end(JSON.stringify({ engineLoadState: 'ready' }))).listen(Number(process.env.PORT))",
    'setTimeout(() => process.exit(), 120_000)',
  ].join('\n'))
}

const runGate = (port: number) => spawnSync(process.execPath, ['scripts/ci-mock-gate.mjs'],
  { cwd: FOLDER, env: { ...process.env, PORT: String(port) }, encoding: 'utf8', timeout: 150_000 })

const ask = (port: number) => fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(5000) })

for (const [ends, score, status] of [['passes', '', 0], ['fails', 'process.exit(1)\n', 1]] as const) {
  test(`the mock gate stops its server when it ${ends}`, { timeout: 180_000 }, async () => {
    layOut(score)
    const port = await freePort()
    const run = runGate(port)
    assert.equal(run.status, status, `${run.stdout}${run.stderr}`)
    await assert.rejects(ask(port), 'the server still answers')
  })
}

test('the mock gate fails when another server is on its port, and does not score that one', { timeout: 180_000 }, async () => {
  layOut("console.log('SCORED')\n")
  const port = await freePort()
  const other = spawn(process.execPath, ['server/main.ts'], { cwd: FOLDER, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' })
  const ended = once(other, 'exit')
  try {
    for (let i = 0; i < 300 && !(await ask(port).catch(() => null)); i++) await new Promise((done) => setTimeout(done, 100))
    const run = runGate(port)
    assert.equal(run.status, 1, `${run.stdout}${run.stderr}`)
    assert.doesNotMatch(run.stdout, /SCORED/)
    assert.match(run.stderr, new RegExp(`port ${port}`))
    assert.ok((await ask(port)).ok, 'the other server was stopped')
  } finally {
    other.kill()
    await ended
  }
})
