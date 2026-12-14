/**
 * The command line of the room evaluation harness (scripts/eval-rooms.mjs, scripts/lib/eval-rooms/cli.ts;
 * docs/testing/EVALUATION_ROOMS.md), end to end on a temporary folder: the synthetic run and its table, the files it writes,
 * scoring those files back through --truth and --pred, the JSON report, a spatial-entities file given by path, and what it
 * says and returns when an argument or a file is wrong. One test runs the real entry point in a child process. No network,
 * no device, no clock.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_cli.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, parseArgs, type Io } from '../../../scripts/lib/eval-rooms/cli.ts'
import { FORMAT_VERSION, REPORT_FORMAT, TRUTH_FORMAT } from '../../../scripts/lib/eval-rooms/format.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function run(args: string[]): { code: number; out: string; err: string } {
  let out = ''
  let err = ''
  const io: Io = { stdout: (text) => void (out += text), stderr: (text) => void (err += text) }
  return { code: main(args, io), out, err }
}

function inTemporaryFolder(body: (folder: string) => void): void {
  const folder = mkdtempSync(join(tmpdir(), 'eval-rooms-cli-'))
  try {
    body(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const cells = (line: string): string[] => line.trim().split(/\s+/)

/** The table of a printed run: from its header row to the last line that is a row or a rule. */
function tableOf(out: string): string[] {
  const lines = out.split('\n')
  const start = lines.findIndex((line) => line.startsWith('room '))
  assert.ok(start >= 0, `a table header in:\n${out}`)
  const width = cells(lines[start]!).length
  const table = [lines[start]!]
  for (const line of lines.slice(start + 1)) {
    if (!/^-+(\s+-+)*$/.test(line.trim()) && cells(line).length !== width) break
    table.push(line)
  }
  return table
}

/** The data rows of a table, without its rules. */
const rowsOf = (table: readonly string[]): string[] => table.slice(1).filter((line) => !/^-+(\s+-+)*$/.test(line.trim()))

// ── The synthetic run ───────────────────────────────────────────────────────────────────────────

test('--synthetic prints the table: F1 at both thresholds, identity precision and recall, and scale error per room and overall', () => {
  const { code, out, err } = run(['--synthetic', '--seed', '1', '--noise', 'low'])
  assert.equal(code, 0)
  assert.equal(err, '')
  const table = tableOf(out)
  const header = cells(table[0]!)
  for (const column of ['room', 'scans', 'truth', 'pred', 'F1@.25', 'F1@.5', 'AP@.25', 'AP@.5', 'idP', 'idR', 'scale%', 'lay@.25', 'lay@.5', 'rel']) assert.ok(header.includes(column), `column ${column} in ${header.join(' ')}`)
  assert.deepEqual(rowsOf(table).map((line) => cells(line)[0]), ['living-rect', 'office-l', 'bedroom-narrow', 'overall'])
  assert.match(out, /Synthetic rooms, seed 1, 2 scans per room\. Overlap thresholds \.25, \.5; optimal one-to-one matching; labels must agree\./)
  assert.match(out, /Noise low: position 0\.02 m, size 2%/)
})

test('--synthetic --noise all prints every step and the pooled ladder, and the ladder falls', () => {
  const { code, out } = run(['--synthetic', '--seed', '2', '--noise', 'all'])
  assert.equal(code, 0)
  for (const name of ['none', 'low', 'medium', 'high']) assert.match(out, new RegExp(`Noise ${name}:`))
  const ladder = out.slice(out.indexOf('Pooled over all rooms'))
  const rows = ladder.split('\n').filter((line) => /^(none|low|medium|high)\s/.test(line)).map(cells)
  assert.deepEqual(rows.map((row) => row[0]), ['none', 'low', 'medium', 'high'])
  const f1At25 = rows.map((row) => Number(row[1]))
  assert.equal(f1At25[0], 1)
  assert.ok(f1At25[3]! < f1At25[2]! && f1At25[2]! < f1At25[0]!, f1At25.join(', '))
})

test('--iou sets the thresholds and the column names; --labels ignore says so', () => {
  const { out } = run(['--synthetic', '--noise', 'none', '--iou', '0.3,0.6,0.9', '--labels', 'ignore'])
  const header = cells(tableOf(out)[0]!)
  for (const column of ['F1@.3', 'F1@.6', 'F1@.9']) assert.ok(header.includes(column), column)
  assert.match(out, /Overlap thresholds \.3, \.6, \.9; .*labels ignored/)
})

test('the same arguments print the same text twice, and --seed changes the layout and the numbers', () => {
  const args = ['--synthetic', '--noise', 'medium']
  assert.equal(run([...args, '--seed', '5']).out, run([...args, '--seed', '5']).out)
  assert.notEqual(run([...args, '--seed', '5']).out, run([...args, '--seed', '6']).out)
})

test('--scans 1 leaves identity out and says why; more scans are scored for identity', () => {
  const one = run(['--synthetic', '--noise', 'low', '--scans', '1'])
  const row = cells(tableOf(one.out)[2]!)
  const header = cells(tableOf(one.out)[0]!)
  assert.equal(row[header.indexOf('idP')], '-')
  assert.match(one.out, /Identity needs two scans of a room: rooms with one show -\./)
  const three = run(['--synthetic', '--noise', 'low', '--scans', '3'])
  assert.notEqual(cells(tableOf(three.out)[2]!)[header.indexOf('idP')], '-')
})

// ── Files in, files out ─────────────────────────────────────────────────────────────────────────

test('--out writes the truth and the predictions, and scoring them back with --truth and --pred gives the same table and a JSON report', () => {
  inTemporaryFolder((folder) => {
    const direct = run(['--synthetic', '--seed', '3', '--noise', 'medium', '--out', join(folder, 'data')])
    assert.equal(direct.code, 0)
    assert.deepEqual(readdirSync(join(folder, 'data', 'truth')), ['bedroom-narrow.json', 'living-rect.json', 'office-l.json'])
    assert.deepEqual(readdirSync(join(folder, 'data', 'pred', 'medium')).sort(), [
      'bedroom-narrow.scan-a.json', 'bedroom-narrow.scan-b.json', 'living-rect.scan-a.json', 'living-rect.scan-b.json', 'office-l.scan-a.json', 'office-l.scan-b.json',
    ])
    const truthFile = JSON.parse(readFileSync(join(folder, 'data', 'truth', 'living-rect.json'), 'utf8'))
    assert.equal(truthFile.format, TRUTH_FORMAT)
    assert.equal(truthFile.version, FORMAT_VERSION)
    assert.deepEqual(truthFile.frame, { up: 'y', handedness: 'right', note: truthFile.frame.note })

    const report = join(folder, 'report.json')
    const again = run(['--truth', join(folder, 'data', 'truth'), '--pred', join(folder, 'data', 'pred', 'medium'), '--json', report])
    assert.equal(again.code, 0, again.err)
    // The same rows to the digit the table prints; a folder is read in file-name order, the synthetic run lists its rooms as it makes them.
    const sorted = (table: string[]): string[] => rowsOf(table).sort()
    assert.deepEqual(sorted(tableOf(again.out)), sorted(tableOf(direct.out)), 'the files hold what the run scored')
    assert.deepEqual(rowsOf(tableOf(again.out)).map((row) => cells(row)[0]), ['bedroom-narrow', 'living-rect', 'office-l', 'overall'])
    assert.match(again.out, /3 truth rooms, 6 prediction sets\./)
    assert.match(again.out, new RegExp(`Report written to ${report.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))

    const json = JSON.parse(readFileSync(report, 'utf8'))
    assert.equal(json.format, REPORT_FORMAT)
    assert.equal(json.version, FORMAT_VERSION)
    assert.equal(json.mode, 'files')
    assert.deepEqual(json.options.ious, [0.25, 0.5])
    const [result] = json.runs
    assert.deepEqual(result.rooms.map((room: { roomId: string }) => room.roomId), ['bedroom-narrow', 'living-rect', 'office-l'], 'in the order of the truth file names')
    const overall = result.overall
    assert.deepEqual(overall.detection.byIou.map((at: { threshold: number }) => at.threshold), [0.25, 0.5])
    assert.equal(cells(tableOf(again.out).at(-1)!).at(0), 'overall')
    assert.equal(Number(cells(tableOf(again.out).at(-1)!)[4]), Number(overall.detection.byIou[0].f1.toFixed(2)))
    assert.ok(overall.identity.precision >= 0 && overall.scale.meanAbsErrorPct > 0)
    assert.equal(JSON.stringify(json).includes(folder), false, 'the report names no path of this machine')
  })
})

test('--json on a synthetic run writes one run for each noise step, with the noise settings beside the numbers', () => {
  inTemporaryFolder((folder) => {
    const report = join(folder, 'baseline.json')
    const { code } = run(['--synthetic', '--seed', '1', '--noise', 'all', '--json', report])
    assert.equal(code, 0)
    const json = JSON.parse(readFileSync(report, 'utf8'))
    assert.deepEqual([json.mode, json.seed, json.scansPerRoom], ['synthetic', 1, 2])
    assert.deepEqual(json.runs.map((entry: { name: string }) => entry.name), ['none', 'low', 'medium', 'high'])
    assert.equal(json.runs[3].noise.scaleFactor, 1.06)
    assert.equal(json.runs[0].overall.detection.byIou[0].f1, 1)
  })
})

// ── A spatial-entities file by path ─────────────────────────────────────────────────────────────

test('a file of the openxr_list_spatial_entities shape is scored by path, with --room naming it', () => {
  inTemporaryFolder((folder) => {
    const Q = Math.SQRT1_2
    const entities = {
      base_space: 'local_floor',
      entity_count: 3,
      entities: [
        { name: 'COUCH 1', semantic_label: 'COUCH', bounding_box_2d: null, bounding_box_3d: { center: { position: [0.5, 0.45, -3.2], orientation: [-Q, 0, 0, Q] }, size: { width: 2, height: 0.8, depth: 0.9 } } },
        { name: 'WALL_FACE 1', semantic_label: 'WALL_FACE', bounding_box_2d: { center: { position: [0, 1.3, -4], orientation: [0, 0, 0, 1] }, size: { width: 4, height: 2.6 } }, bounding_box_3d: null },
        { name: 'GLOBAL_MESH 1', semantic_label: 'GLOBAL_MESH', bounding_box_2d: null, bounding_box_3d: null },
      ],
    }
    const truth = {
      format: TRUTH_FORMAT, version: FORMAT_VERSION, roomId: 'sim', units: 'm', frame: { up: 'y', handedness: 'right' },
      boxes: [{ id: 'sofa', label: 'sofa', center: [0.5, 0.45, -3.2], size: [2, 0.9, 0.8], yawDeg: 0 }, { id: 'lamp', label: 'lamp', center: [2, 1, -3], size: [0.3, 0.5, 0.3] }],
      planes: [{ id: 'north', kind: 'wall', center: [0, 1.3, -4], size: [4, 2.6], yawDeg: 0 }],
    }
    writeFileSync(join(folder, 'entities.json'), JSON.stringify(entities))
    writeFileSync(join(folder, 'sim.json'), JSON.stringify(truth))
    const result = run(['--truth', join(folder, 'sim.json'), '--pred', join(folder, 'entities.json'), '--room', 'sim'])
    assert.equal(result.code, 0, result.err)
    const table = tableOf(result.out)
    const header = cells(table[0]!)
    const row = cells(table[2]!)
    assert.equal(row[0], 'sim')
    assert.equal(row[header.indexOf('truth')], '2')
    assert.equal(row[header.indexOf('pred')], '1')
    assert.equal(row[header.indexOf('F1@.25')], '0.67', 'the sofa is found and the lamp is missed')
    assert.equal(row[header.indexOf('lay@.25')], '1.00', 'the wall is found')
    assert.equal(row[header.indexOf('idP')], '-', 'one scan has no identity')
    assert.match(result.out, /AP is skipped where predictions carry no score/)
    assert.match(result.out, /1 entity set aside: a label that is no object or structure \(a room mesh\)/)
    assert.equal(result.out.includes(folder), false, 'the output does not print the path it read')
  })
})

// ── Arguments and errors ────────────────────────────────────────────────────────────────────────

test('--help prints the usage and returns 0', () => {
  const { code, out } = run(['--help'])
  assert.equal(code, 0)
  assert.match(out, /node scripts\/eval-rooms\.mjs --synthetic/)
  assert.match(out, /node scripts\/eval-rooms\.mjs --truth <file\|folder> --pred <file\|folder>/)
})

test('a mistake in the arguments says what is wrong, prints the usage and returns 2', () => {
  const cases: Array<[string[], RegExp]> = [
    [['--bogus'], /unknown option --bogus/],
    [['--seed'], /--seed needs a value/],
    [['--seed', 'x', '--synthetic'], /--seed must be a whole number, 0 or more, not "x"/],
    [['--synthetic', '--iou', '0'], /--iou must be a list of numbers above 0 and at most 1/],
    [['--synthetic', '--iou', '0.5,1.5'], /--iou must be/],
    [['--synthetic', '--labels', 'maybe'], /--labels must be aware or ignore/],
    [['--synthetic', '--noise', 'loud'], /--noise must be none, low, medium, high, all, not "loud"/],
    [['--synthetic', '--scans', '0'], /--scans must be a whole number from 1 to 26/],
    [['--synthetic', '--truth', 'x'], /--synthetic cannot be combined with --truth/],
    [[], /give --synthetic, or both --truth and --pred/],
    [['--truth', 'x'], /give --synthetic, or both --truth and --pred/],
    [['stray'], /unexpected argument "stray"/],
    [['--synthetic=yes'], /--synthetic takes no value/],
  ]
  for (const [args, expected] of cases) {
    const { code, err } = run(args)
    assert.equal(code, 2, args.join(' '))
    assert.match(err, expected, args.join(' '))
    assert.match(err, /Score predictions against hand-checked rooms/, 'the usage follows the message')
  }
  assert.equal(parseArgs(['--synthetic', '--iou=0.4', '--seed=9']).seed, 9)
})

test('a missing path, a bad file and rooms that match nothing are reported on stderr and return 1, naming the file and the field', () => {
  inTemporaryFolder((folder) => {
    const missing = run(['--truth', join(folder, 'nope'), '--pred', join(folder, 'nope')])
    assert.equal(missing.code, 1)
    assert.match(missing.err, /eval-rooms: .*nope: no such file or folder/)

    const bad = { format: TRUTH_FORMAT, version: FORMAT_VERSION, roomId: 'a', units: 'm', frame: { up: 'z', handedness: 'right' }, boxes: [] }
    writeFileSync(join(folder, 'bad.json'), JSON.stringify(bad))
    const wrong = run(['--truth', join(folder, 'bad.json'), '--pred', join(folder, 'bad.json')])
    assert.equal(wrong.code, 1)
    assert.match(wrong.err, /bad\.json\.frame: "up" must be "y"/)

    const good = { ...bad, frame: { up: 'y', handedness: 'right' } }
    writeFileSync(join(folder, 'good.json'), JSON.stringify(good))
    writeFileSync(join(folder, 'pred.json'), JSON.stringify({ entities: [], base_space: 'local_floor' }))
    const none = run(['--truth', join(folder, 'good.json'), '--pred', join(folder, 'pred.json'), '--room', 'another'])
    assert.equal(none.code, 1)
    assert.match(none.err, /none of the prediction sets \(another\) is for a truth room \(a\)/)
    assert.equal(existsSync(join(folder, 'report.json')), false)
  })
})

test('the entry point runs as a process: scripts/eval-rooms.mjs --synthetic --noise none prints a perfect table and exits 0', () => {
  const child = spawnSync(process.execPath, ['--no-warnings', join(ROOT, 'scripts', 'eval-rooms.mjs'), '--synthetic', '--noise', 'none', '--seed', '1'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  const table = tableOf(child.stdout)
  const header = cells(table[0]!)
  const overall = cells(table.at(-1)!)
  assert.equal(overall[0], 'overall')
  for (const column of ['F1@.25', 'F1@.5', 'AP@.25', 'AP@.5', 'idP', 'idR', 'lay@.25', 'lay@.5']) assert.equal(overall[header.indexOf(column)], '1.00', column)
  assert.equal(overall[header.indexOf('scale%')], '0.0')
  assert.equal(child.stderr, '')

  const wrong = spawnSync(process.execPath, ['--no-warnings', join(ROOT, 'scripts', 'eval-rooms.mjs'), '--nope'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(wrong.status, 2)
  assert.match(wrong.stderr, /unknown option --nope/)
})

test('--thing-sizes is off by default, gives the matcher each box, and with --out also writes the Things the matcher made', () => {
  assert.equal(parseArgs(['--synthetic']).thingSizes, false)
  assert.equal(parseArgs(['--synthetic', '--thing-sizes']).thingSizes, true)
  assert.throws(() => parseArgs(['--synthetic', '--thing-sizes=yes']), /--thing-sizes takes no value/)

  const plain = run(['--synthetic', '--seed', '1', '--noise', 'high'])
  const sized = run(['--synthetic', '--seed', '1', '--noise', 'high', '--thing-sizes'])
  assert.equal(plain.code, 0)
  assert.equal(sized.code, 0)
  const overall = (out: string): string[] => [...out.matchAll(/^overall .*$/gm)].map((line) => line[0])
  assert.notDeepEqual(overall(sized.out), overall(plain.out), 'the sizes change what the matcher does at this noise')

  const folder = mkdtempSync(join(tmpdir(), 'eval-rooms-worlds-'))
  try {
    assert.equal(run(['--synthetic', '--seed', '1', '--noise', 'none', '--out', join(folder, 'a')]).code, 0)
    assert.equal(existsSync(join(folder, 'a', 'worlds')), false, 'no worlds without --thing-sizes')
    const written = run(['--synthetic', '--seed', '1', '--noise', 'none', '--thing-sizes', '--out', join(folder, 'b')])
    assert.equal(written.code, 0)
    assert.deepEqual(readdirSync(join(folder, 'b', 'worlds', 'none')).sort(), ['bedroom-narrow.json', 'living-rect.json', 'office-l.json'])
    const scored = run(['--truth', join(folder, 'b', 'truth'), '--pred', join(folder, 'b', 'worlds', 'none')])
    assert.equal(scored.code, 0)
    assert.match(scored.out, /overall +3 +26 +26 +1\.00 +1\.00 +1\.00 +1\.00/, 'the Things of clean rooms score 1 for overlap')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
