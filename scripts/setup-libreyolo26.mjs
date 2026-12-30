/**
 * Sets LibreYOLO26 up: `npm run setup:libreyolo26 [-- n|s|m] [--masks]`. Explicit installation only.
 *
 * Without --masks it makes the detector for INFERENCE_MODE=libreyolo26. With it, the libreyolo26-seg mask engine's
 * model, which `npm run setup:mask-engine -- libreyolo26-seg` asks for after installing that engine's runtime.
 * PyTorch and LibreYOLO are needed for the export only, so they get an environment of their own.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const task = args.includes('--masks') ? 'segment' : 'detect'
const sizes = args.filter((a) => a !== '--masks')
if (sizes.length > 1 || (sizes[0] && !['n', 's', 'm'].includes(sizes[0]))) {
  console.error('Usage: npm run setup:libreyolo26 [-- n|s|m] [--masks]')
  process.exit(2)
}
const venv = join(root, '.runtime', 'libreyolo26-export')
const python = join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const run = (bin, argv) => execFileSync(bin, argv, { cwd: root, stdio: 'inherit' })
if (!existsSync(python)) run('uv', ['venv', '--python', '3.12', venv])
// The export runs on the CPU, so no GPU build of PyTorch is downloaded.
run('uv', ['pip', 'install', '--torch-backend', 'cpu', '--python', python, '-r', 'scripts/requirements-libreyolo26.txt'])
run(python, ['scripts/libreyolo26_export.py', task, sizes[0] ?? 'm'])
console.log(task === 'detect' ? 'To use it, start the server with INFERENCE_MODE=libreyolo26.' : 'LibreYOLO26 Seg is ready.')
console.log(`${venv} was needed for the export only. You can delete it.`)
