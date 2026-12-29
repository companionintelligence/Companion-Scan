/**
 * docs/testing/EVALUATION_ROOMS.md says what the room evaluation harness does; this holds it to the code. The baseline blocks
 * in the document are the exact text of `node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all`, the two file examples
 * are valid files, every command-line option and every constant the document states is the code's, the document is linked from
 * the docs index, the private data folder is git-ignored, the tests are in `npm run verify`, and nothing the harness ships names
 * a path of any machine. Runs nothing but the harness itself.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_doc.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANE_KINDS, RELATION_KINDS, parsePredictionBoxes, parseTruthRoom } from '../../../scripts/lib/eval-rooms/format.ts'
import { TILT_TOLERANCE_DEG } from '../../../scripts/lib/eval-rooms/geometry.ts'
import { DEFAULT_IOUS, DEFAULT_LAYOUT_THICKNESS_M, POINT_MARGIN_M, RELATION_TOLERANCE_M } from '../../../scripts/lib/eval-rooms/metrics.ts'
import { OPTION_NAMES, main, USAGE } from '../../../scripts/lib/eval-rooms/cli.ts'
import { LAYOUT_JITTER_DEG, LAYOUT_JITTER_M, NOISE_PRESET_NAMES, SYNTHETIC_ROOM_IDS } from '../../../scripts/lib/eval-rooms/synthetic.ts'
import type { NoiseModel } from '../../../scripts/lib/eval-rooms/synthetic.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const DOC = read('docs/testing/EVALUATION_ROOMS.md')

function printed(args: string[]): string {
  let out = ''
  main(args, { stdout: (text) => void (out += text), stderr: () => undefined })
  return out
}

/** The fenced block that follows a marker comment in the document. */
function exampleAfter(marker: string): unknown {
  const at = DOC.indexOf(`<!-- eval-rooms-example: ${marker} -->`)
  assert.ok(at >= 0, `the document has the marker ${marker}`)
  const open = DOC.indexOf('```json\n', at)
  const close = DOC.indexOf('\n```', open + 8)
  return JSON.parse(DOC.slice(open + 8, close))
}

test('the baseline blocks in the document are what the command prints, to the character', () => {
  const out = printed(['--synthetic', '--seed', '1', '--noise', 'all'])
  const lines = out.split('\n')

  const ladderStart = lines.findIndex((line) => line.startsWith('Pooled over all rooms')) + 1
  const ladder = lines.slice(ladderStart, lines.findIndex((line, index) => index > ladderStart && line === '')).join('\n')
  assert.ok(ladder.startsWith('noise   F1@.25'), ladder)
  assert.ok(DOC.includes(`\`\`\`text\n${ladder}\n\`\`\``), 'the pooled ladder is in the document as printed')

  const mediumStart = lines.findIndex((line) => line.startsWith('Noise medium:')) + 1
  const medium = lines.slice(mediumStart, lines.findIndex((line, index) => index > mediumStart && line === '')).join('\n')
  assert.ok(medium.includes('overall'), medium)
  assert.ok(DOC.includes(`\`\`\`text\n${medium}\n\`\`\``), 'the medium table is in the document as printed')
})

test('the Things-with-sizes section reproduces both the measured ladder and the world-file scores', () => {
  const ladderOf = (args: string[]): string => {
    const lines = printed(args).split('\n')
    const start = lines.findIndex((line) => line.startsWith('Pooled over all rooms')) + 1
    return lines.slice(start, lines.findIndex((line, index) => index > start && line === '')).join('\n')
  }
  const baseline = ladderOf(['--synthetic', '--seed', '1', '--noise', 'all'])
  const sized = ladderOf(['--synthetic', '--seed', '1', '--noise', 'all', '--thing-sizes'])
  assert.ok(sized.startsWith('noise   F1@.25'), sized)
  assert.match(baseline, /^medium .* 1\.00  0\.90 /m)
  assert.match(baseline, /^high .* 0\.53  0\.89 /m)
  const expected = baseline
    .replace(' 1.00  0.90 ', ' 1.00  0.95 ')
    .replace(' 0.53  0.89 ', ' 0.53  1.00 ')
  assert.equal(sized, expected, 'only medium- and high-noise identity recall change with seed 1')
  assert.ok(DOC.split('### Things with sizes')[1]!.includes(`\`\`\`text\n${sized}\n\`\`\``), sized)

  // The Things the matcher made, written as world files and scored for overlap by the harness's own command.
  const folder = mkdtempSync(join(tmpdir(), 'eval-rooms-doc-'))
  try {
    printed(['--synthetic', '--seed', '1', '--noise', 'all', '--out', folder])
    const rows = ['noise   Things  F1@.25  F1@.5', '------  ------  ------  -----']
    for (const name of NOISE_PRESET_NAMES) {
      const overall = printed(['--truth', join(folder, 'truth'), '--pred', join(folder, 'worlds', name)]).split('\n').find((line) => line.startsWith('overall'))!.trim().split(/\s+/)
      rows.push(`${name.padEnd(6)}  ${overall[3]!.padStart(6)}  ${overall[4]!.padStart(6)}  ${overall[5]!.padStart(5)}`)
    }
    assert.ok(DOC.includes(`\`\`\`text\n${rows.join('\n')}\n\`\`\``), `the Things table is in the document as printed:\n${rows.join('\n')}`)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('the two file examples in the document are valid files of their formats', () => {
  const truth = parseTruthRoom(exampleAfter('truth'), 'the truth example')
  assert.equal(truth.roomId, 'study')
  assert.deepEqual(truth.boxes.map((box) => box.id), ['desk-1', 'lamp-1', 'chair-1'])
  assert.deepEqual(truth.relations, [{ kind: 'supported-by', subject: 'lamp-1', object: 'desk-1' }])
  const desk = truth.boxes[0]!
  const lamp = truth.boxes[1]!
  assert.ok(Math.abs(lamp.center[1] - lamp.size[1] / 2 - (desk.center[1] + desk.size[1] / 2)) < 1e-9, 'the lamp in the example rests on the desk')

  const predictions = parsePredictionBoxes(exampleAfter('predictions'), 'the predictions example')
  assert.equal(predictions.roomId, truth.roomId)
  assert.deepEqual(predictions.boxes.map((box) => box.size === null), [false, true])
  assert.deepEqual(predictions.measurements, [{ a: 'wall-start', b: 'wall-end', distanceM: 3.17 }])
  for (const pair of truth.scale) assert.ok(pair.a in predictions.points && pair.b in predictions.points, 'the prediction answers the truth\'s named points')
})

test('every option of the command line is in the document, and the document names no option the command does not have', () => {
  assert.ok(OPTION_NAMES.length >= 14, OPTION_NAMES.join(' '))
  for (const option of OPTION_NAMES) {
    assert.ok(DOC.includes(option), `${option} is described in the document`)
    assert.ok(USAGE.includes(option), `${option} is in the usage text`)
  }
  const mentioned = new Set([...DOC.matchAll(/(?<![\w-])(--[a-z][a-z-]+)/g)].map((match) => match[1]!))
  for (const option of mentioned) assert.ok(OPTION_NAMES.includes(option), `${option} is an option of the command`)
  const usageOptions = new Set([...USAGE.matchAll(/(?<![\w-])(--[a-z][a-z-]+)/g)].map((match) => match[1]!))
  for (const option of usageOptions) assert.ok(OPTION_NAMES.includes(option), `${option} in the usage is an option of the command`)
})

test('the numbers the document states are the code\'s', () => {
  assert.ok(DOC.includes(`${TILT_TOLERANCE_DEG} degrees or less`), 'the lean the harness treats as upright')
  assert.ok(DOC.includes(`thin box of ${DEFAULT_LAYOUT_THICKNESS_M} m`), 'the thickness of a plane')
  assert.ok(DOC.includes(`within ${RELATION_TOLERANCE_M} m of the object's top`), 'the tolerance of a support')
  assert.ok(DOC.includes(`to ${RELATION_TOLERANCE_M} m;`), 'the tolerance over a footprint')
  assert.ok(DOC.includes(`to ${POINT_MARGIN_M} m.`), 'the margin of a point sighting')
  assert.ok(DOC.includes(`default \`${DEFAULT_IOUS.join(',')}\``), 'the default thresholds')
  assert.ok(DOC.includes(`within\n${LAYOUT_JITTER_M * 100} cm and ${LAYOUT_JITTER_DEG} degrees`) || DOC.includes(`${LAYOUT_JITTER_M * 100} cm and ${LAYOUT_JITTER_DEG} degrees`), 'the jitter of the layout')
  for (const id of SYNTHETIC_ROOM_IDS) assert.ok(DOC.includes(`\`${id}\``), `the room ${id}`)
  for (const name of NOISE_PRESET_NAMES) assert.ok(DOC.includes(name), `the preset ${name}`)
  for (const kind of [...PLANE_KINDS, ...RELATION_KINDS]) assert.ok(DOC.includes(kind), `the kind ${kind}`)
})

test('every knob of the noise model is in the document', () => {
  const knobs: Array<keyof NoiseModel> = [
    'positionSigmaM', 'sizeSigmaFraction', 'yawSigmaDeg', 'dropRate', 'labelConfusionRate', 'splitRate', 'duplicateRate', 'clutterRate', 'scaleFactor',
    'scanOffsetM', 'scanYawSigmaDeg', 'pointSigmaM', 'scores',
  ]
  for (const knob of knobs) assert.ok(DOC.includes(`\`${knob}\``), knob)
})

test('the document is in the docs index, the private data folder is git-ignored, and the tests run in verify', () => {
  assert.match(read('docs/README.md'), /\[testing\/EVALUATION_ROOMS\.md\]\(testing\/EVALUATION_ROOMS\.md\)/)
  assert.ok(DOC.includes('`test-data/eval-rooms/`'), 'the document names the private folder')
  const ignored = read('.gitignore').split('\n').map((line) => line.trim())
  assert.ok(ignored.includes('test-data/eval-rooms/'), 'the folder has its own ignore rule')
  assert.ok(!ignored.includes('!test-data/eval-rooms/') && !ignored.includes('!test-data/eval-rooms/**'), 'and nothing takes it back')

  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts
  assert.equal(scripts['eval:rooms'], 'node scripts/eval-rooms.mjs')
  assert.match(scripts['test:eval-rooms']!, /tests\/unit\/node\/eval_rooms_\*\.test\.ts/)
  assert.ok(scripts['verify']!.split(' && ').includes('npm run test:node'))
  assert.ok(scripts['test:node'].includes('"tests/unit/node/*.test.ts"'), 'verify discovers eval_rooms_doc.test.ts')
  // The glob in `test:eval-rooms` runs every such file. These must be there, so deleting one is a failure and adding another is not.
  const tests = readdirSync(join(ROOT, 'tests/unit/node')).filter((name) => /^eval_rooms_.*\.test\.ts$/.test(name))
  for (const required of ['eval_rooms_adapters.test.ts', 'eval_rooms_cli.test.ts', 'eval_rooms_doc.test.ts', 'eval_rooms_geometry.test.ts', 'eval_rooms_metrics.test.ts', 'eval_rooms_registration.test.ts', 'eval_rooms_synthetic.test.ts']) {
    assert.ok(tests.includes(required), `${required} is in tests/unit/node`)
  }
})

test('the harness, its tests and its document name no path of any machine and no host', () => {
  const files = [
    'docs/testing/EVALUATION_ROOMS.md',
    'scripts/eval-rooms.mjs',
    ...readdirSync(join(ROOT, 'scripts/lib/eval-rooms')).map((name) => `scripts/lib/eval-rooms/${name}`),
    ...readdirSync(join(ROOT, 'tests/unit/node')).filter((name) => name.startsWith('eval_rooms_')).map((name) => `tests/unit/node/${name}`),
  ]
  // Spelled in pieces so that this file does not contain what it looks for.
  const forbidden: Array<[string, RegExp]> = [
    ['a home folder', new RegExp(`/${'Us'}ers/|/${'ho'}me/[a-z]|[A-Z]:\\\\${'Us'}ers`)],
    ['a temporary folder of this kind of machine', new RegExp(`/private/${'var'}|/private/${'tmp'}|/var/${'folders'}`)],
    ['a tailnet host', new RegExp(`\\.${'ts'}\\.net`)],
  ]
  for (const file of files) {
    const text = read(file)
    for (const [what, pattern] of forbidden) assert.ok(!pattern.test(text), `${file} names ${what}`)
  }
})
