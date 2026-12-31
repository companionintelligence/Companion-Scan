/** Explicit installation only. Normal jobs have no model download path. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isOnnxEngine, isCocoEngine, isMaskEngine, MASK_ENGINES } from '../src/shared/mask-engines.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const [action, engine, ...rest] = process.argv.slice(2)
const targeted = action === '--mask-engine'
const valid = targeted
  ? isMaskEngine(engine) && rest.length === 0
  : [undefined, '--scan-tags', '--megadetector'].includes(action) && engine === undefined
if (!valid) {
  console.error('Usage: npm run setup:mask-engine -- <engine>\nChoices: ' + MASK_ENGINES.map(e => e.id).join(', '))
  process.exit(2)
}
const extras = action === '--scan-tags' || isCocoEngine(engine) || isOnnxEngine(engine)
const venv = join(root, '.runtime', extras ? 'scan-tags' : 'grounded-sam2')
const python = join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const run = (bin, args) => execFileSync(bin, args, { cwd: root, stdio: 'inherit' })
if (engine === 'room-crosscheck') {
  for (const id of ['grounded-sam2', 'rf-detr-seg-small']) {
    run(process.execPath, [fileURLToPath(import.meta.url), '--mask-engine', id])
  }
  process.exit(0)
}
if (!existsSync(python)) run('uv', ['venv', '--python', '3.12', venv])
if (isOnnxEngine(engine)) {
  // The CPU and GPU wheels own the same Python package. Never overlay them.
  run(python, ['-c', [
    'import importlib.metadata as meta, sys',
    'if any(d.name in ("onnxruntime-gpu", "onnxruntime-directml") for d in meta.distributions()):',
    '    sys.exit("Keep your existing ONNX provider. Install the other requirements separately and stage the graph directly.")',
  ].join('\n')])
  run('uv', ['pip', 'install', '--python', python, '-r', 'scripts/requirements-yolo-onnx.txt'])
  if (engine === 'libreyolo26-seg') run(process.execPath, ['scripts/setup-libreyolo26.mjs', '--masks'])
  else {
    console.log('Runtime ready. To stage a trusted, licensed export, run:')
    console.log(python, 'scripts/yolo_masks.py', engine, '<model.onnx> <sha256>')
  }
} else if (action === '--megadetector' || engine === 'megadetector-sam2') {
  run('uv', ['pip', 'install', '--python', python, '-r', 'scripts/requirements-grounded-sam2.txt', 'onnxruntime==1.24.3'])
  run(python, ['scripts/grounded_sam2_worker.py', '--install-sam2'])
  run(python, ['scripts/megadetector.py', '--install'])
} else if (targeted && extras) {
  run('uv', ['pip', 'install', '--python', python, '-r', 'scripts/requirements-mask-engines.txt'])
  run(python, ['scripts/scan_tag_models.py', '--install', '--engine', engine])
} else if (extras) {
  run('uv', ['pip', 'install', '--python', python, '-r', 'scripts/requirements-scan-tags.txt'])
  run(python, ['scripts/scan_tag_models.py', '--install'])
  // BioCLIP also runs with Grounding DINO on its separate Transformers 4 runtime.
  const sam = join(root, '.runtime', 'grounded-sam2', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  run('uv', ['pip', 'install', '--python', sam, '-r', 'scripts/requirements-grounded-sam2.txt', 'open_clip_torch==4.3.0'])
} else {
  run('uv', ['pip', 'install', '--python', python, '-r', 'scripts/requirements-grounded-sam2.txt'])
  run(python, ['scripts/grounded_sam2_worker.py', '--install'])
}
