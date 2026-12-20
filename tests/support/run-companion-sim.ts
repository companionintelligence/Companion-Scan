/** Only starts local test services. No app installs, attached devices, or user profiles. */
import { execFile, spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { createServer } from 'vite'
import { startServer } from '../unit/server/server_core_harness.ts'

async function run(...args: string[]) {
  const child = spawn(process.execPath, args, { stdio: 'inherit' })
  const [exit] = await once(child, 'exit')
  if (exit !== 0) throw new Error('Simulation step failed: ' + args[0])
}

const { stdout } = await promisify(execFile)(process.execPath, [
  '--no-warnings', 'tests/support/rehearse-companion.ts', '--followups',
])
const api = await startServer()
try {
  process.env.API_TARGET = 'http://127.0.0.1:' + api.port
  process.env.TAILSCALE_HOSTNAME = 'localhost'
  const app = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, open: false } })
  try {
    await app.listen()
    const address = app.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('No local scanner listener')
    process.env.VITE_URL = 'https://127.0.0.1:' + address.port
    await run('node_modules/@playwright/test/cli.js', 'test', '--config=playwright.companion.config.ts')
  } finally { await app.close() }
} finally { await api.stop() }
// Playwright clears its output directory on startup.
await writeFile('test-results/companion-sim/replies.jsonl', stdout, 'utf8')
await run('--no-warnings', 'tests/support/review-companion.ts')
await run('--no-warnings', 'tests/support/check-companion-review.ts')
