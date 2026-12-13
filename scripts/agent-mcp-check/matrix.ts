/**
 * Boots the scene in each variant the agent MCP endpoint has, runs ./ask.ts against it, and stops it again:
 *
 *   node scripts/agent-mcp-check/matrix.ts            every variant
 *   node scripts/agent-mcp-check/matrix.ts big        one of them, by name
 *
 * Each variant is a fresh server in its own temp folder on a free port, so nothing is shared between them.
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const VARIANTS: Record<string, Record<string, string>> = {
  default: {},
  'photos-and-values': { SCENE_PHOTOS: '1', SCENE_VALUES: '1' },
  'sign-in': { SCENE_SIGN_IN: '1' },
  big: { SCENE_BIG: '1' },
}

function run(file: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`${here}${file}`, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })
}

async function runVariant(name: string, env: Record<string, string>): Promise<boolean> {
  const dir = await fs.mkdtemp(`${tmpdir()}/agent-mcp-${name}-`)
  const server = spawn(process.execPath, [`${here}serve.ts`, dir], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  server.stdout.on('data', (d) => (log += d))
  server.stderr.on('data', (d) => (log += d))
  try {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (server.exitCode !== null) throw new Error(`the scene server exited: ${log.slice(-600)}`)
      if (await fs.stat(`${dir}/connection.json`).then(() => true, () => false)) break
      await new Promise((r) => setTimeout(r, 500))
    }
    const result = await run('ask.ts', [dir], {})
    const summary = result.out.split('\n').filter((l) => /^\| FAIL|of \d+ passed/.test(l))
    console.log(`${result.code === 0 ? 'PASS' : 'FAIL'}  ${name}: ${summary.join('  ')}`)
    return result.code === 0
  } catch (error) {
    console.log(`FAIL  ${name}: ${String(error)}`)
    return false
  } finally {
    server.kill('SIGTERM')
    await new Promise((r) => server.on('close', r))
    await fs.rm(dir, { recursive: true }).catch(() => {})
  }
}

const wanted = process.argv.slice(2)
let failed = 0
for (const [name, env] of Object.entries(VARIANTS)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue
  if (!(await runVariant(name, env))) failed++
}
process.exit(failed === 0 ? 0 : 1)
