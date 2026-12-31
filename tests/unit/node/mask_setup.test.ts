import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { MASK_ENGINES } from '../../../src/shared/mask-engines.ts'

// Exercise the real installer CLI in isolation. Replace child processes before
// importing it so a regression cannot start uv, fetch weights or touch a venv.
function setup(...args: string[]) {
  return script('setup-grounded-sam2.mjs', ...args)
}

function script(name: string, ...args: string[]) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import child from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    child.execFileSync = (_, args) => console.log(args.join(' '))
    syncBuiltinESMExports()
    process.argv.splice(1, 0, '${name}')
    await import('./scripts/${name}')
  `, '--', ...args], { encoding: 'utf8', cwd: new URL('../../../', import.meta.url) })
}

test('each fixed-category engine installs only its selected checkpoint in the slim runtime', () => {
  for (const { id, kind } of MASK_ENGINES) {
    if (kind !== 'coco') continue
    const { status, stdout, stderr } = setup('--mask-engine', id)
    assert.equal(status, 0, stderr)
    assert.match(stdout, /scan-tags.*requirements-mask-engines\.txt/)
    assert.deepEqual(stdout.split(/\r?\n/).filter(line => line.includes('--install')),
      ['scripts/scan_tag_models.py --install --engine ' + id])
  }
})

test('the optional engine installer rejects omitted, unknown and extra arguments before running anything', () => {
  for (const args of [[], ['local/path'], ['rf-detr-seg-medium', '--scan-tags']]) {
    const { status, stdout, stderr } = setup('--mask-engine', ...args)
    assert.equal(status, 2)
    assert.equal(stdout, '')
    assert.match(stderr, /setup:mask-engine/)
  }
})

test('existing setup commands keep their model families and isolated environments', () => {
  for (const [engine, args] of [['grounded-sam2', []], ['megadetector-sam2', ['--megadetector']]] as const) {
    const legacy = setup(...args)
    const targeted = setup('--mask-engine', engine)
    assert.equal(legacy.status, 0, legacy.stderr)
    assert.equal(targeted.status, 0, targeted.stderr)
    assert.match(legacy.stdout, /requirements-grounded-sam2\.txt/)
    assert.equal(legacy.stdout, targeted.stdout)
  }
  const tags = setup('--scan-tags')
  assert.equal(tags.status, 0, tags.stderr)
  assert.match(tags.stdout, /requirements-scan-tags\.txt/)
  assert.match(tags.stdout, /scan_tag_models\.py --install\r?\n/)
})

test('indoor cross-check stages the two models in separate environments', () => {
  const { status, stdout, stderr } = setup('--mask-engine', 'room-crosscheck')
  assert.equal(status, 0, stderr)
  assert.deepEqual(stdout.trim().split(/\r?\n/).map(s => s.split('--mask-engine ')[1]),
    ['grounded-sam2', 'rf-detr-seg-small'])
})

test('YOLO setup installs a runtime without fetching a graph or touching the other model families', () => {
  for (const { id, kind } of MASK_ENGINES) {
    if (kind !== 'onnx' || id === 'libreyolo26-seg') continue
    const { status, stdout, stderr } = setup('--mask-engine', id)
    assert.equal(status, 0, stderr)
    assert.match(stdout, /scan-tags.*requirements-yolo-onnx\.txt/)
    assert.match(stdout, new RegExp('yolo_masks.py ' + id))
    assert.doesNotMatch(stdout, /--install|https?:|grounded_sam2_worker|ultralytics/)
  }
})

test('LibreYOLO26 masks get the ONNX runtime, then the pinned export', () => {
  const { status, stdout, stderr } = setup('--mask-engine', 'libreyolo26-seg')
  assert.equal(status, 0, stderr)
  assert.match(stdout, /scan-tags.*requirements-yolo-onnx\.txt[\s\S]*setup-libreyolo26\.mjs --masks/)
  assert.doesNotMatch(stdout, /grounded_sam2_worker|<model\.onnx>/)
})

test('LibreYOLO26 is exported in an environment of its own, medium unless another size is asked for', () => {
  for (const [args, wanted] of [[[], 'detect m'], [['s'], 'detect s'], [['--masks'], 'segment m'], [['n', '--masks'], 'segment n']] as const) {
    const { status, stdout, stderr } = script('setup-libreyolo26.mjs', ...args)
    assert.equal(status, 0, stderr)
    assert.match(stdout, /--torch-backend cpu.*libreyolo26-export.*requirements-libreyolo26\.txt/)
    assert.ok(stdout.split(/\r?\n/).includes(`scripts/libreyolo26_export.py ${wanted}`), stdout)
  }
  for (const args of [['xl'], ['s', 'm'], ['--mask']]) {
    const { status, stdout } = script('setup-libreyolo26.mjs', ...args)
    assert.equal(status, 2)
    assert.equal(stdout, '')
  }
})
