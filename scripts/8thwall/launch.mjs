// Desktop runs npm install under its bundled Node 22 on open. Keep this project
// dependency-free and run the real checkout with the developer's Node 26.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(env.SCAN_PREVIEW_NODE || 'node', ['scripts/serve-8thwall.mjs', ...process.argv.slice(2)], {
  cwd: fileURLToPath(new URL('../../', import.meta.url)), env, stdio: 'inherit',
})
child.on('error', () => {
  console.error('Set SCAN_PREVIEW_NODE to the absolute path of Node 26.13 or newer and reopen Desktop.')
  process.exitCode = 1
})
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => child.kill(signal))
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
