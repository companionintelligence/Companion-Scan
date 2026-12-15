/**
 * Registration in the room evaluation harness (scripts/lib/eval-rooms/registration.ts; docs/testing/EVALUATION_ROOMS.md,
 * "Registration"): the fit of a turn about the vertical axis and a shift (and, only when asked, a scale) from named points,
 * every refusal, what applying a transform does to a prediction, how a known offset and turn is undone and what that does to the
 * scores, and the `--register` flags of the command line end to end on a temporary folder. The figures the document quotes are
 * recomputed here. Everything is seeded: no network, no clock, no device.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_registration.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, parseArgs, type Io } from '../../../scripts/lib/eval-rooms/cli.ts'
import { fileText, parsePredictionBoxes, parseTruthRoom, predictionsToJson, truthToJson, type PredictionSet, type TruthRoom } from '../../../scripts/lib/eval-rooms/format.ts'
import { degToRad, radToDeg, type Vec3 } from '../../../scripts/lib/eval-rooms/geometry.ts'
import { defaultOptions, evaluate, type RoomResult } from '../../../scripts/lib/eval-rooms/metrics.ts'
import {
  DEFAULT_MAX_RESIDUAL_M, MIN_OFF_LINE_M, MIN_REGISTRATION_POINTS, MIN_SPAN_M, RegistrationError, applyTransform, defaultRegisterOptions, fitRegistration, register,
  registerPredictions, type Transform,
} from '../../../scripts/lib/eval-rooms/registration.ts'
import { NOISE_NONE, NOISE_PRESETS, generateSynthetic } from '../../../scripts/lib/eval-rooms/synthetic.ts'
import { mulberry32 } from '../../../src/shared/test-homes.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DOC = readFileSync(join(ROOT, 'docs/testing/EVALUATION_ROOMS.md'), 'utf8')
const OPTIONS = defaultOptions()

function near(actual: number | null | undefined, expected: number, tolerance = 1e-9): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${String(actual)} is not within ${tolerance} of ${expected}`)
}

const nearVec = (actual: readonly number[], expected: readonly number[], tolerance = 1e-9): void => {
  assert.equal(actual.length, expected.length)
  actual.forEach((value, index) => near(value, expected[index]!, tolerance))
}

/** Four points of a room in the truth's frame: three on the floor and one up a wall. */
const POINTS: Record<string, Vec3> = { a: [0, 0, 0], b: [4, 0, 0], c: [4, 0, 3], d: [0, 2.5, 0] }

const truthRoom = (points: Record<string, Vec3> = POINTS): TruthRoom => ({ roomId: 'r', boxes: [], planes: [], relations: [], points, scale: [] })
const scan = (points: Record<string, Vec3>, extra: Partial<PredictionSet> = {}): PredictionSet => ({ roomId: 'r', scanId: 'scan-a', boxes: [], planes: [], points, measurements: [], notes: [], ...extra })
const RIGID = defaultRegisterOptions()
const SCALED = defaultRegisterOptions({ scale: true })

const message = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof RegistrationError, `a RegistrationError, not ${String(error)}`)
    return error.message
  }
  return assert.fail('nothing was refused')
}

/** A standard normal number from two uniform ones. */
const gaussian = (rand: () => number): number => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())

// ── The fit ─────────────────────────────────────────────────────────────────────────────────────

test('a known turn and shift is found: a prediction turned 90 degrees and shifted is put back by the inverse, to rounding', () => {
  // The prediction frame is the truth's turned by +90 degrees (local +x toward -z) and shifted by (1, 0.5, 2): a (0,0,0) is at (1, 0.5, 2).
  const prediction = applyTransform(scan(POINTS), { yaw: degToRad(90), shift: [1, 0.5, 2], scale: 1 })
  nearVec(prediction.points['a']!, [1, 0.5, 2])
  nearVec(prediction.points['b']!, [1, 0.5, -2])
  const fit = fitRegistration(truthRoom(), prediction, RIGID)
  near(radToDeg(fit.yaw), -90, 1e-9)
  nearVec(fit.shift, [2, -0.5, -1])
  assert.equal(fit.scale, 1)
  assert.equal(fit.scaled, false)
  assert.ok(fit.rmsResidualM < 1e-12 && fit.maxResidualM < 1e-12, `${fit.rmsResidualM}`)
  assert.deepEqual(fit.points, ['a', 'b', 'c', 'd'])
  assert.deepEqual([fit.roomId, fit.scanId], ['r', 'scan-a'])
})

test('the turn is a turn about the vertical: every whole-degree yaw from -179 to 180 (360 of them) is undone to within 1e-7 degrees and 1e-9 m, and the height shift is separate', () => {
  let tried = 0
  for (let degrees = -179; degrees <= 180; degrees++) {
    const prediction = applyTransform(scan(POINTS), { yaw: degToRad(degrees), shift: [0.3, -0.7, 0.2], scale: 1 })
    const fit = fitRegistration(truthRoom(), prediction, RIGID)
    const wrapped = ((radToDeg(fit.yaw) + degrees + 180) % 360 + 360) % 360 - 180
    near(wrapped, 0, 1e-7) // the fit is the inverse turn, whichever side of 180 it falls on
    assert.ok(fit.rmsResidualM < 1e-9, `${degrees}: ${fit.rmsResidualM}`)
    assert.ok(radToDeg(fit.yaw) > -180 - 1e-9 && radToDeg(fit.yaw) <= 180 + 1e-9)
    tried++
  }
  assert.equal(tried, 360)
  const raised = applyTransform(scan(POINTS), { yaw: 0, shift: [0, 0.3, 0], scale: 1 })
  nearVec(fitRegistration(truthRoom(), raised, RIGID).shift, [0, -0.3, 0])
})

test('a prediction put in the truth\'s frame is on its points: boxes, planes and yaws come back where they were', () => {
  const original = scan(POINTS, {
    boxes: [{ id: 'chair', label: 'chair', center: [1, 0.45, 1], size: [0.5, 0.9, 0.4], yaw: degToRad(30) }, { id: 'lamp', label: 'lamp', center: [2, 1, 2], size: null, yaw: 0 }],
    planes: [{ id: 'wall', kind: 'wall', center: [2, 1.3, 0], size: [4, 2.6], yaw: 0 }],
  })
  const moved = applyTransform(original, { yaw: degToRad(-20), shift: [0.36, 0.1, -0.48], scale: 1 })
  assert.notDeepEqual(moved.boxes[0]!.center, original.boxes[0]!.center)
  const back = register(moved, fitRegistration(truthRoom(), moved, RIGID))
  nearVec(back.boxes[0]!.center, original.boxes[0]!.center)
  near(back.boxes[0]!.yaw, original.boxes[0]!.yaw)
  nearVec(back.boxes[0]!.size!, [0.5, 0.9, 0.4])
  assert.equal(back.boxes[1]!.size, null, 'a box with no size has none after it')
  nearVec(back.planes[0]!.center, [2, 1.3, 0])
  near(back.planes[0]!.yaw, 0)
  nearVec(back.planes[0]!.size, [4, 2.6])
})

test('applying a transform turns, scales and shifts centres, planes and points, scales lengths and measured distances, and leaves the rest', () => {
  const original = scan({ a: [1, 0, 0] }, {
    scanId: 'scan-z', capturedAt: '2026-01-01T10:00:00Z', pipeline: 'pipeline x', notes: ['a note'],
    boxes: [{ id: 'b', label: 'table', center: [1, 0.4, 0], size: [2, 0.8, 1], yaw: 0.1, score: 0.7 }],
    planes: [{ id: 'p', kind: 'floor', center: [0, 0, 0], size: [3, 4], yaw: 0, score: 0.5 }],
    measurements: [{ a: 'a', b: 'b', distanceM: 2 }],
  })
  const moved = applyTransform(original, { yaw: Math.PI / 2, shift: [1, 2, 3], scale: 2 })
  // R_y(90) takes (x, y, z) to (z, y, -x): the box centre (1, 0.4, 0) goes to (0, 0.4, -1), scaled to (0, 0.8, -2), shifted to (1, 2.8, 1).
  nearVec(moved.boxes[0]!.center, [1, 2.8, 1])
  nearVec(moved.boxes[0]!.size!, [4, 1.6, 2])
  near(moved.boxes[0]!.yaw, 0.1 + Math.PI / 2)
  assert.equal(moved.boxes[0]!.score, 0.7)
  nearVec(moved.planes[0]!.size, [6, 8])
  assert.equal(moved.planes[0]!.score, 0.5)
  nearVec(moved.points['a']!, [1, 2, 1])
  assert.deepEqual(moved.measurements, [{ a: 'a', b: 'b', distanceM: 4 }])
  assert.deepEqual([moved.scanId, moved.capturedAt, moved.pipeline, moved.notes], ['scan-z', '2026-01-01T10:00:00Z', 'pipeline x', ['a note']])
  assert.deepEqual(original.boxes[0]!.center, [1, 0.4, 0], 'the prediction it was given is not changed')
})

test('registering leaves the named points and measured distances as the prediction gave them, so the scale error is its own', () => {
  const prediction = applyTransform(scan(POINTS, { measurements: [{ a: 'a', b: 'b', distanceM: 4.4 }] }), { yaw: 0.3, shift: [1, 0, 1], scale: 1.1 })
  const fit = fitRegistration(truthRoom(), prediction, SCALED)
  near(fit.scale, 1 / 1.1, 1e-9)
  const registered = register(prediction, fit)
  assert.deepEqual(registered.points, prediction.points)
  assert.deepEqual(registered.measurements, prediction.measurements)
})

test('a scale is fitted only when asked for: a prediction at 0.8 of the truth\'s lengths is refused without it, and found to be 1.25 with it', () => {
  const small = applyTransform(scan(POINTS), { yaw: degToRad(10), shift: [0.2, 0, 0.1], scale: 0.8 })
  const refused = message(() => fitRegistration(truthRoom(), small, RIGID))
  assert.match(refused, /the points disagree after the best fit: 0\.\d{3} m rms, above the 0\.100 m allowed/)
  assert.match(refused, /With a uniform scale of 1\.250 they agree to 0\.000 m: the prediction's scale differs from the truth's\. Add --register-scale to fit it/)
  const fit = fitRegistration(truthRoom(), small, SCALED)
  near(fit.scale, 1.25, 1e-9)
  assert.equal(fit.scaled, true)
  assert.ok(fit.rmsResidualM < 1e-9)
  const registered = register(applyTransform(scan(POINTS, { boxes: [{ id: 'x', label: 'chair', center: [1, 0.5, 1], size: [0.5, 1, 0.5], yaw: 0 }] }), { yaw: degToRad(10), shift: [0.2, 0, 0.1], scale: 0.8 }), fit)
  nearVec(registered.boxes[0]!.size!, [0.5, 1, 0.5], 1e-9)
  nearVec(registered.boxes[0]!.center, [1, 0.5, 1], 1e-9)
})

test('noise on the points raises the residual, step by step, and the fit stays close to the truth', () => {
  const rand = mulberry32(2026)
  const draws = Object.keys(POINTS).map(() => [gaussian(rand), gaussian(rand), gaussian(rand)] as Vec3)
  const known: Transform = { yaw: degToRad(20), shift: [0.36, 0, -0.48], scale: 1 }
  const residuals = [0, 0.01, 0.02, 0.04, 0.08].map((sigma) => {
    const noisy: Record<string, Vec3> = {}
    Object.entries(POINTS).forEach(([name, point], index) => {
      noisy[name] = [point[0] + draws[index]![0]! * sigma, point[1] + draws[index]![1]! * sigma, point[2] + draws[index]![2]! * sigma]
    })
    const prediction = applyTransform(scan(noisy), known)
    return fitRegistration(truthRoom(), prediction, RIGID, )
  })
  for (let step = 1; step < residuals.length; step++) assert.ok(residuals[step]!.rmsResidualM > residuals[step - 1]!.rmsResidualM, residuals.map((fit) => fit.rmsResidualM).join(', '))
  assert.ok(residuals[0]!.rmsResidualM < 1e-9)
  // 0.04 m of noise on each coordinate leaves about 0.04 m rms after the fit, and moves the turn by about a degree.
  assert.ok(residuals[3]!.rmsResidualM < 0.06 && residuals[3]!.rmsResidualM > 0.01, `${residuals[3]!.rmsResidualM}`)
  assert.ok(Math.abs(radToDeg(residuals[3]!.yaw) + 20) < 2, `${radToDeg(residuals[3]!.yaw)}`)
})

// ── Refusals ────────────────────────────────────────────────────────────────────────────────────

test('refusal: a truth with no named points, a prediction with none, and names that do not meet', () => {
  assert.match(message(() => fitRegistration(truthRoom({}), scan(POINTS), RIGID)), /the truth room has no named points to register by: add "points" to its file \(at least 3, spread around the room\)/)
  assert.match(message(() => fitRegistration(truthRoom(), scan({}), RIGID)), /the prediction names no points: give "points" with the truth's point names \(at least 3\)/)
  assert.match(message(() => fitRegistration(truthRoom(), scan({ p: [0, 0, 0], q: [1, 0, 0], r: [0, 0, 1] }), RIGID)), /no point name is shared: the truth names "a", "b", "c", "d", the prediction names "p", "q", "r"/)
})

test('refusal: fewer than 3 shared names, even when the lists are long', () => {
  const prediction = scan({ a: [0, 0, 0], b: [4, 0, 0], x: [1, 1, 1], y: [2, 2, 2] })
  assert.match(message(() => fitRegistration(truthRoom(), prediction, RIGID)), /2 shared point names \("a", "b"\); registration needs at least 3, not on one line\. The truth names "a", "b", "c", "d", the prediction names "a", "b", "x", "y"/)
  assert.match(message(() => fitRegistration(truthRoom(), scan({ a: [0, 0, 0] }), RIGID)), /1 shared point name \("a"\); registration needs at least 3/)
  assert.equal(MIN_REGISTRATION_POINTS, 3)
})

test('names that only one side has are not used and are listed, and three shared names are enough', () => {
  const prediction = applyTransform(scan({ ...POINTS, extra: [9, 9, 9] }), { yaw: 0.2, shift: [1, 0, 1], scale: 1 })
  const { d: _left, ...withoutD } = prediction.points
  const fit = fitRegistration(truthRoom(), { ...prediction, points: { ...withoutD, extra: prediction.points['extra']! } }, RIGID)
  assert.deepEqual(fit.points, ['a', 'b', 'c'])
  assert.deepEqual([fit.truthOnly, fit.predictionOnly], [['d'], ['extra']])
  assert.ok(fit.rmsResidualM < 1e-9)
})

test('refusal: points on one line in the horizontal plane, and points that are too close together', () => {
  const line = { a: [0, 0, 0] as Vec3, b: [2, 1, 0] as Vec3, c: [4, 2, 0] as Vec3 }
  const onALine = message(() => fitRegistration(truthRoom(line), scan(line), RIGID))
  assert.match(onALine, /the 3 shared points lie within 0\.25 m of one line in the horizontal plane \(the line from "a" to "c"\): a turn cannot be told from its mirror image\. Name a point off that line/)
  const nearLine = { ...line, c: [4, 2, 0.2] as Vec3 }
  assert.match(message(() => fitRegistration(truthRoom(nearLine), scan(nearLine), RIGID)), /lie within 0\.25 m of one line/)
  const apart = { ...line, c: [4, 2, 0.7] as Vec3 }
  assert.ok(fitRegistration(truthRoom(apart), scan(apart), RIGID).rmsResidualM < 1e-9, 'a point 0.35 m off the line through the widest pair is enough')
  const close = { a: [0, 0, 0] as Vec3, b: [0.3, 0, 0] as Vec3, c: [0, 0, 0.3] as Vec3 }
  assert.match(message(() => fitRegistration(truthRoom(close), scan(close), RIGID)), /all within 0\.5 m of one another in the horizontal plane: a turn cannot be read from them/)
  assert.deepEqual([MIN_SPAN_M, MIN_OFF_LINE_M], [0.5, 0.25])
})

test('refusal: points that are one above another in the prediction give no turn', () => {
  const stacked = { a: [1, 0, 1] as Vec3, b: [1, 1, 1] as Vec3, c: [1, 2, 1] as Vec3, d: [1, 3, 1] as Vec3 }
  assert.match(message(() => fitRegistration(truthRoom(), scan(stacked), RIGID)), /the prediction's points coincide in the horizontal plane: no turn can be read from them/)
})

test('refusal: a mirror image of the prediction fits where the prediction does not, and the message says to convert the frame', () => {
  const mirrored = scan(Object.fromEntries(Object.entries(POINTS).map(([name, [x, y, z]]) => [name, [-x, y, z] as Vec3])))
  const refused = message(() => fitRegistration(truthRoom(), mirrored, RIGID))
  assert.match(refused, /the points disagree after the best fit: \d\.\d{3} m rms, above the 0\.100 m allowed/)
  assert.match(refused, /A mirror image of the prediction fits to 0\.000 m: its frame is probably left-handed or has an axis flipped\. Convert it to a right-handed frame with \+Y up\./)
})

test('refusal: one point in the wrong place is named; a looser limit lets it through, a tighter one stops an honest fit', () => {
  const blunder = applyTransform(scan({ ...POINTS, c: [4, 0, 3.5] }), { yaw: degToRad(15), shift: [0.5, 0, 0.5], scale: 1 })
  const refused = message(() => fitRegistration(truthRoom(), blunder, RIGID))
  assert.match(refused, /the points disagree after the best fit: 0\.\d{3} m rms, above the 0\.100 m allowed \(the worst is "c", 0\.\d{3} m\)\. A named point is probably in the wrong place in the truth or in the prediction: check "c"\./)
  const lenient = fitRegistration(truthRoom(), blunder, defaultRegisterOptions({ maxResidualM: 0.5 }))
  assert.equal(lenient.worstPoint, 'c')
  assert.ok(lenient.rmsResidualM > DEFAULT_MAX_RESIDUAL_M && lenient.maxResidualM > lenient.rmsResidualM)
  const honest = applyTransform(scan({ ...POINTS, c: [4, 0, 3.05] }), { yaw: 0.1, shift: [0, 0, 0], scale: 1 })
  assert.ok(fitRegistration(truthRoom(), honest, RIGID).rmsResidualM < DEFAULT_MAX_RESIDUAL_M)
  assert.match(message(() => fitRegistration(truthRoom(), honest, defaultRegisterOptions({ maxResidualM: 0.001 }))), /above the 0\.001 m allowed/)
  assert.equal(DEFAULT_MAX_RESIDUAL_M, 0.1)
})

test('refusal: a prediction that is not level shows as a disagreement in height, which is why the fit is a turn about the vertical and not a full rotation', () => {
  // The same room seen from a frame that is leaned 8 degrees about x: a turn about the vertical and a shift cannot undo that.
  const lean = degToRad(8)
  const tilted = scan(Object.fromEntries(Object.entries(POINTS).map(([name, [x, y, z]]) => [name, [x, y * Math.cos(lean) - z * Math.sin(lean), y * Math.sin(lean) + z * Math.cos(lean)] as Vec3])))
  const refused = message(() => fitRegistration(truthRoom(), tilted, RIGID))
  assert.match(refused, /Most of the disagreement is in height \(0\.\d{3} m of 0\.\d{3} m\): the prediction's up axis may not be gravity, or a point's height is wrong\. Level the prediction first\./)
  const level = applyTransform(scan(POINTS), { yaw: 0.3, shift: [1, 0, 1], scale: 1 })
  assert.ok(fitRegistration(truthRoom(), level, RIGID).rmsResidualM < 1e-9, 'a level prediction of any turn fits exactly')
})

test('refusal: with a scale asked for, points that run the other way are not a scaled copy of the room', () => {
  const truth = { a: [0, 0, 0] as Vec3, b: [1, 2.6, 0] as Vec3, c: [0, 1.3, 0.5] as Vec3 }
  const upsideDown = scan({ a: [0, 2.6, 0], b: [1, 0, 0], c: [0, 1.3, 0.5] })
  assert.match(message(() => fitRegistration(truthRoom(truth), upsideDown, SCALED)), /do not follow the truth's \(a fitted scale of -?\d\.\d{3} is not above 0\): it is not a scaled copy of the room/)
})

// ── Registering a set of predictions ────────────────────────────────────────────────────────────

test('every refusal of a run is listed with its room and scan, and nothing is returned; a prediction for a room with no truth passes through', () => {
  const good = scan(POINTS, { scanId: 'scan-a' })
  const noPoints = scan({}, { scanId: 'scan-b' })
  const few = scan({ a: [0, 0, 0] }, { scanId: 'scan-c' })
  const stranger = scan({}, { roomId: 'elsewhere' })
  const refusal = message(() => registerPredictions([truthRoom()], [good, noPoints, few, stranger], RIGID))
  assert.match(refusal, /^registration refused for 2 predictions, so nothing was scored:\n {2}r\/scan-b: the prediction names no points.*\n {2}r\/scan-c: 1 shared point name/)
  const ok = registerPredictions([truthRoom()], [good, stranger], RIGID)
  assert.deepEqual(ok.fits.map((fit) => fit.scanId), ['scan-a'])
  assert.equal(ok.sets[1], stranger)
  assert.equal(registerPredictions([truthRoom()], [], RIGID).sets.length, 0)
})

// ── Undoing a known offset ──────────────────────────────────────────────────────────────────────

/** The offset the document's example uses: 0.6 m (a 0.36 by 0.48 shift on the floor) and 20 degrees. */
const OFFSET: Transform = { yaw: degToRad(20), shift: [0.36, 0, -0.48], scale: 1 }

const numbersOf = (overall: RoomResult): Record<string, number | null> => ({
  f1At25: overall.detection.byIou[0]!.f1, f1At5: overall.detection.byIou[1]!.f1,
  apAt25: overall.detection.ap.available ? overall.detection.ap.byIou[0]!.ap : null, apAt5: overall.detection.ap.available ? overall.detection.ap.byIou[1]!.ap : null,
  idP: overall.identity?.precision ?? null, idR: overall.identity?.recall ?? null,
  lay25: overall.layout?.byIou[0]!.f1 ?? null, lay5: overall.layout?.byIou[1]!.f1 ?? null,
  held: overall.relations?.held ?? null, scale: overall.scale?.meanAbsErrorPct ?? null,
})

function threeWays(noise: typeof NOISE_NONE, seed = 1) {
  const run = generateSynthetic({ seed, noise, scans: 2 })
  const offset = run.sets.map((set) => applyTransform(set, OFFSET))
  const registered = registerPredictions(run.truths, offset, RIGID)
  const alignedRegistered = registerPredictions(run.truths, run.sets, RIGID)
  return {
    run,
    registeredSets: registered.sets,
    aligned: numbersOf(evaluate(run.truths, run.sets, OPTIONS).overall),
    offset: numbersOf(evaluate(run.truths, offset, OPTIONS).overall),
    registered: numbersOf(evaluate(run.truths, registered.sets, OPTIONS).overall),
    alignedRegistered: numbersOf(evaluate(run.truths, alignedRegistered.sets, OPTIONS).overall),
    meanIou: {
      aligned: evaluate(run.truths, run.sets, OPTIONS).overall.detection.byIou[0]!.meanIou!,
      registered: evaluate(run.truths, registered.sets, OPTIONS).overall.detection.byIou[0]!.meanIou!,
    },
    fits: registered.fits,
  }
}

test('a scan 0.6 m and 20 degrees off the truth frame scores like the aligned scan once registered: exactly, when the points are exact', () => {
  const { aligned, offset, registered, fits } = threeWays(NOISE_NONE)
  for (const [key, value] of Object.entries(aligned)) near(registered[key], value!, 1e-9)
  assert.ok(offset['f1At25']! < 0.25 && offset['f1At5']! < 0.2, `offset: ${offset['f1At25']}, ${offset['f1At5']}`)
  assert.ok(offset['idP']! < 0.25, 'the sightings no longer depict their objects, so the matcher\'s pairs are wrong')
  assert.ok(offset['held']! < 3, 'and few relations hold')
  assert.equal(fits.length, 6)
  for (const fit of fits) {
    assert.ok(fit.rmsResidualM < 1e-9)
    assert.ok(Math.abs(radToDeg(fit.yaw) + 20) < 1e-9, `${radToDeg(fit.yaw)}`)
  }
})

test('with 1 cm of noise on the points the fit is not exact: boxes land within 5 cm and 1 degree of the aligned scan\'s, and the scores within 0.1', () => {
  for (const seed of [1, 2, 3]) {
    const { run: synthetic, registeredSets, aligned, offset, registered, alignedRegistered, meanIou, fits } = threeWays(NOISE_PRESETS.low, seed)
    // Where the objects are, against the aligned scan box by box. The aligned scan has an error of its own (1 cm and 0.3 degrees of registration, which a fit removes too).
    synthetic.sets.forEach((set, index) => {
      set.boxes.forEach((box, at) => {
        const placed = registeredSets[index]!.boxes[at]!
        assert.ok(Math.hypot(box.center[0] - placed.center[0], box.center[1] - placed.center[1], box.center[2] - placed.center[2]) <= 0.05, `seed ${seed} ${set.roomId}/${set.scanId}/${box.id}`)
        const turn = (((radToDeg(box.yaw - placed.yaw) + 180) % 360) + 360) % 360 - 180
        assert.ok(Math.abs(turn) <= 1, `seed ${seed} ${box.id}: ${turn} degrees`)
      })
    })
    // What the scores say: a box at the edge of a threshold can cross it, so they move a little and the overlap of the matches hardly at all.
    for (const key of ['f1At25', 'f1At5', 'apAt25', 'apAt5', 'idP', 'idR', 'lay25', 'lay5']) {
      assert.ok(Math.abs(registered[key]! - aligned[key]!) <= 0.1, `seed ${seed} ${key}: ${registered[key]} against ${aligned[key]}`)
    }
    assert.ok(Math.abs(meanIou.registered - meanIou.aligned) <= 0.02, `seed ${seed}: ${meanIou.registered} against ${meanIou.aligned}`)
    // Registering is the same whichever frame a scan began in: the offset scan and the aligned one end at the same place, exactly.
    for (const [key, value] of Object.entries(alignedRegistered)) near(registered[key], value!, 1e-9)
    assert.ok(offset['f1At25']! < 0.3, `seed ${seed}: the offset scan scores ${offset['f1At25']}`)
    for (const fit of fits) assert.ok(fit.rmsResidualM > 0 && fit.rmsResidualM < 0.03, `${fit.rmsResidualM}`)
  }
})

test('the scale error is the prediction\'s own and does not move with registration, with or without a fitted scale', () => {
  const run = generateSynthetic({ seed: 1, noise: { ...NOISE_NONE, scaleFactor: 1.1 }, scans: 2 })
  const plain = evaluate(run.truths, run.sets, OPTIONS).overall.scale!
  near(plain.meanSignedErrorPct, 10, 1e-7)
  const scaled = registerPredictions(run.truths, run.sets, SCALED)
  for (const fit of scaled.fits) near(fit.scale, 1 / 1.1, 1e-9)
  const after = evaluate(run.truths, scaled.sets, OPTIONS).overall
  near(after.scale!.meanSignedErrorPct, 10, 1e-7)
  assert.deepEqual(after.detection.byIou.map((at) => at.f1), [1, 1], 'while the boxes, lengths and all, are exactly where the truth has them')
  assert.match(message(() => registerPredictions(run.truths, run.sets, RIGID)), /Add --register-scale to fit it/)
})

// ── The command line ────────────────────────────────────────────────────────────────────────────

function run(args: string[]): { code: number; out: string; err: string } {
  let out = ''
  let err = ''
  const io: Io = { stdout: (text) => void (out += text), stderr: (text) => void (err += text) }
  return { code: main(args, io), out, err }
}

function inTemporaryFolder(body: (folder: string) => void): void {
  const folder = mkdtempSync(join(tmpdir(), 'eval-rooms-registration-'))
  try {
    body(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const cells = (line: string): string[] => line.trim().split(/\s+/)

/** The score table of a printed run: the one with an F1 column. */
function scoreRows(out: string): string[] {
  const lines = out.split('\n')
  const start = lines.findIndex((line) => line.startsWith('room ') && line.includes('F1@'))
  assert.ok(start >= 0, out)
  const rows: string[] = []
  for (const line of lines.slice(start + 2)) {
    if (/^-+(\s+-+)*$/.test(line.trim())) continue
    if (cells(line).length !== cells(lines[start]!).length) break
    rows.push(line)
  }
  return rows
}

/** The rows of the registration table of a printed run: room, scan, points, yaw, shifts, [scale], rms, max. */
function registrationRows(out: string): string[][] {
  const lines = out.split('\n')
  const start = lines.findIndex((line) => line.startsWith('room ') && line.includes('yaw deg'))
  assert.ok(start >= 0, out)
  return lines.slice(start + 2).filter((line) => line.trim() !== '' && !/^Report written/.test(line)).map(cells)
}

/** Writes the synthetic truth and scans to files, and a second folder of the same scans moved by OFFSET, as a pipeline in another frame would write them. */
function writeFolders(folder: string, noise: string, move: Transform, keepPoints = true): { truth: string; aligned: string; moved: string } {
  const data = join(folder, 'data')
  assert.equal(run(['--synthetic', '--seed', '1', '--noise', noise, '--out', data]).code, 0)
  const aligned = join(data, 'pred', noise)
  const moved = join(folder, 'moved')
  mkdirSync(moved)
  for (const name of readdirSync(aligned)) {
    const set = parsePredictionBoxes(JSON.parse(readFileSync(join(aligned, name), 'utf8')), name)
    const placed = applyTransform(set, move)
    writeFileSync(join(moved, name), fileText(predictionsToJson(keepPoints ? placed : { ...placed, points: {} })))
  }
  return { truth: join(data, 'truth'), aligned, moved }
}

test('--register end to end: scans written 0.6 m and 20 degrees off are scored as the aligned ones once registered, and the fits are printed', () => {
  inTemporaryFolder((folder) => {
    const { truth, aligned, moved } = writeFolders(folder, 'low', OFFSET)
    const base = run(['--truth', truth, '--pred', aligned])
    const off = run(['--truth', truth, '--pred', moved])
    const header = cells(off.out.split('\n').find((line) => line.startsWith('room ') && line.includes('F1@'))!)
    const f1 = header.indexOf('F1@.25')
    assert.equal(cells(scoreRows(base.out).at(-1)!)[f1], '1.00')
    assert.ok(Number(cells(scoreRows(off.out).at(-1)!)[f1]) < 0.3, 'without --register the offset scans score badly')
    assert.doesNotMatch(off.out, /Registration/, 'and nothing about registration is printed')

    const report = join(folder, 'report.json')
    const registered = run(['--truth', truth, '--pred', moved, '--register', '--json', report])
    assert.equal(registered.code, 0, registered.err)
    assert.deepEqual(scoreRows(registered.out), scoreRows(base.out), 'the same table as the aligned scans, to the digit it prints')
    assert.match(registered.out, /Predictions are registered to the truth's frame from named points \(a turn about the vertical axis and a shift\)\./)
    assert.match(registered.out, /\nRegistration: each prediction was turned about the vertical axis and shifted to put its named points on the truth's\. .* a fit above 0\.1 m is refused\./)

    const rows = registrationRows(registered.out)
    assert.deepEqual(rows.map((row) => row.slice(0, 2).join('/')), ['bedroom-narrow/scan-a', 'bedroom-narrow/scan-b', 'living-rect/scan-a', 'living-rect/scan-b', 'office-l/scan-a', 'office-l/scan-b'])
    for (const row of rows) {
      assert.ok(Math.abs(Number(row[3]) + 20) < 1, `yaw ${row[3]}`)
      assert.ok(Number(row[7]) < 0.05 && Number(row[8]) < 0.05, `residual ${row[7]}, ${row[8]}`)
      assert.equal(row.length, 9)
    }

    const json = JSON.parse(readFileSync(report, 'utf8'))
    assert.deepEqual(json.register, { scale: false, maxResidualM: 0.1 })
    const fits = json.runs[0].registration
    assert.equal(fits.length, 6)
    assert.ok(Math.abs(fits[0].yawDeg + 20) < 1 && fits[0].scaled === false && fits[0].scale === 1)
    assert.ok(Array.isArray(fits[0].points) && fits[0].points.length >= 3 && fits[0].worstPoint !== undefined)
    assert.equal(JSON.stringify(json).includes(folder), false, 'the report names no path of this machine')
    assert.equal(run(['--truth', truth, '--pred', aligned, '--json', join(folder, 'plain.json')]).code, 0)
    const plain = JSON.parse(readFileSync(join(folder, 'plain.json'), 'utf8'))
    assert.equal('register' in plain || 'registration' in plain.runs[0], false, 'without --register the report has no registration keys')
  })
})

test('--register refuses a prediction with no points and says which one, scoring nothing', () => {
  inTemporaryFolder((folder) => {
    const { truth, moved } = writeFolders(folder, 'none', OFFSET, false)
    const result = run(['--truth', truth, '--pred', moved, '--register'])
    assert.equal(result.code, 1)
    assert.equal(result.out, '', 'nothing is printed to stdout')
    assert.match(result.err, /^eval-rooms: registration refused for 6 predictions, so nothing was scored:\n {2}bedroom-narrow\/scan-a: the prediction names no points/)
    assert.equal(result.err.split('\n').filter((line) => /^ {2}\w+[\w-]*\/scan-[ab]:/.test(line)).length, 6)
  })
})

test('--register needs a scale asked for when the prediction\'s lengths differ, says so, and prints the scale it fitted', () => {
  inTemporaryFolder((folder) => {
    const { truth, moved } = writeFolders(folder, 'none', { yaw: degToRad(20), shift: [0.36, 0, -0.48], scale: 1.08 })
    const refused = run(['--truth', truth, '--pred', moved, '--register'])
    assert.equal(refused.code, 1)
    assert.match(refused.err, /With a uniform scale of 0\.926 they agree to 0\.000 m: the prediction's scale differs from the truth's\. Add --register-scale to fit it/)
    const accepted = run(['--truth', truth, '--pred', moved, '--register', '--register-scale'])
    assert.equal(accepted.code, 0, accepted.err)
    assert.match(accepted.out, /turned about the vertical axis, scaled and shifted/)
    const rows = registrationRows(accepted.out)
    for (const row of rows) assert.equal(row[7], '0.9259', `scale ${row[7]}`)
    assert.ok(rows.every((row) => row.length === 10), 'with a scale there is one more column')
    assert.equal(cells(scoreRows(accepted.out).at(-1)!)[4], '1.00', 'the boxes are put back at the size the truth has')
    const loose = run(['--truth', truth, '--pred', moved, '--register', '--register-max-residual', '0.5'])
    assert.equal(loose.code, 0, 'a looser limit lets a rigid fit through, and its residual is printed')
    assert.ok(registrationRows(loose.out).every((row) => Number(row[7]) > 0.1), 'the residual that was let through is printed')
  })
})

test('--register --register-scale --thing-sizes passes the fitted box sizes to the identity matcher', () => {
  inTemporaryFolder((folder) => {
    const truth = join(folder, 'truth.json')
    const pred = join(folder, 'pred')
    const report = join(folder, 'report.json')
    mkdirSync(pred)
    writeFileSync(truth, fileText(truthToJson({
      ...truthRoom(), boxes: [{ id: 'sofa', label: 'sofa', center: [2, 0.5, 1.5], size: [2, 1, 1], yaw: 0 }],
    })))
    // Half-scale scans. After fitting, both sightings depict the sofa but are 1.1 m apart along its 1 m depth.
    // They cannot overlap. Only the fitted 2 m width gives enough reach (1.2 m) to match them.
    const points: Record<string, Vec3> = { a: [0, 0, 0], b: [2, 0, 0], c: [2, 0, 1.5], d: [0, 1.25, 0] }
    for (const [scanId, z] of [['scan-a', 0.475], ['scan-b', 1.025]] as const) {
      const set = scan(points, { scanId, boxes: [{ id: 's', label: 'sofa', center: [1, 0.25, z], size: [1, 0.5, 0.5], yaw: 0 }] })
      writeFileSync(join(pred, `${scanId}.json`), fileText(predictionsToJson(set)))
    }

    const score = (...extra: string[]) => {
      const result = run(['--truth', truth, '--pred', pred, '--register', '--register-scale', ...extra, '--json', report])
      assert.equal(result.code, 0, result.err)
      const json = JSON.parse(readFileSync(report, 'utf8'))
      assert.equal(json.register.scale, true)
      assert.equal(json.options.thingSizes, extra.includes('--thing-sizes'))
      nearVec(json.runs[0].registration.map((fit: { scale: number }) => fit.scale), [2, 2])
      const { things, truePairs, correctPairs } = json.runs[0].overall.identity
      return { things, truePairs, correctPairs }
    }
    assert.deepEqual(score(), { things: 2, truePairs: 1, correctPairs: 0 })
    assert.deepEqual(score('--thing-sizes'), { things: 1, truePairs: 1, correctPairs: 1 })
  })
})

test('--register works on the synthetic rooms, refuses their wrong scale, and prints nothing before it knows', () => {
  const medium = run(['--synthetic', '--seed', '1', '--noise', 'medium', '--register'])
  assert.equal(medium.code, 0, medium.err)
  assert.equal(registrationRows(medium.out).length, 6)
  const high = run(['--synthetic', '--seed', '1', '--noise', 'all', '--register'])
  assert.equal(high.code, 1)
  assert.equal(high.out, '', 'no step of the ladder is printed when one is refused')
  assert.match(high.err, /registration refused for 6 predictions, so nothing was scored:/)
  assert.match(high.err, /Add --register-scale to fit it/)
  const scaled = run(['--synthetic', '--seed', '1', '--noise', 'all', '--register', '--register-scale'])
  assert.equal(scaled.code, 0, scaled.err)
  assert.match(scaled.out, /Pooled over all rooms and scans, from no noise to the most:/)
})

test('the flags: --register-scale and --register-max-residual need --register, and the limit must be above 0', () => {
  for (const [args, expected] of [
    [['--synthetic', '--register-scale'], /--register-scale needs --register/],
    [['--synthetic', '--register-max-residual', '0.2'], /--register-max-residual needs --register/],
    [['--synthetic', '--register', '--register-max-residual', '0'], /--register-max-residual must be a number above 0, not "0"/],
    [['--synthetic', '--register', '--register-max-residual', 'x'], /--register-max-residual must be a number above 0/],
    [['--synthetic', '--register=yes'], /--register takes no value/],
  ] as Array<[string[], RegExp]>) {
    const result = run(args)
    assert.equal(result.code, 2, args.join(' '))
    assert.match(result.err, expected)
  }
  const parsed = parseArgs(['--register', '--register-scale', '--register-max-residual=0.25'])
  assert.deepEqual([parsed.register, parsed.registerScale, parsed.registerMaxResidual], [true, true, 0.25])
  assert.deepEqual([parseArgs([]).register, parseArgs([]).registerScale, parseArgs([]).registerMaxResidual], [false, false, undefined])
})

test('without --register the output is what it was: nothing about registration, and the same JSON keys', () => {
  const plain = run(['--synthetic', '--seed', '1', '--noise', 'medium'])
  assert.doesNotMatch(plain.out, /egistration|registered/)
  assert.equal(plain.out, run(['--synthetic', '--seed', '1', '--noise', 'medium']).out)
})

test('the entry point runs with --register as a process', () => {
  const child = spawnSync(process.execPath, ['--no-warnings', join(ROOT, 'scripts', 'eval-rooms.mjs'), '--synthetic', '--noise', 'low', '--register'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.match(child.stdout, /\nRegistration: each prediction was turned about the vertical axis and shifted/)
  assert.equal(child.stderr, '')
})

// ── The document ────────────────────────────────────────────────────────────────────────────────

/** The example of the document: the synthetic scans of seed 1 at low noise, in the truth's frame, 0.6 m and 20 degrees off it, and registered. */
function exampleTable(): string {
  const { aligned, offset, registered } = threeWays(NOISE_PRESETS.low)
  const two = (value: number | null): string => (value === null ? '-' : value.toFixed(2))
  const rows = [
    ['in the truth\'s frame', aligned], ['0.6 m and 20 degrees off', offset], ['the same, with --register', registered],
  ] as Array<[string, Record<string, number | null>]>
  const body = rows.map(([label, n]) => [label, two(n['f1At25']!), two(n['f1At5']!), two(n['idP']!), two(n['idR']!), two(n['lay25']!), `${n['held']}/12`])
  const header = ['scans', 'F1@.25', 'F1@.5', 'idP', 'idR', 'lay@.25', 'rel']
  const widths = header.map((text, i) => Math.max(text.length, ...body.map((row) => row[i]!.length)))
  const line = (cellsOf: string[]): string => cellsOf.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ').trimEnd()
  return [line(header), line(widths.map((width) => '-'.repeat(width))), ...body.map(line)].join('\n')
}

test('the document\'s example and its numbers are the code\'s', () => {
  assert.ok(DOC.includes(`\`\`\`text\n${exampleTable()}\n\`\`\``), `the example table in the document is:\n${exampleTable()}`)
  assert.ok(DOC.includes(`at least ${MIN_REGISTRATION_POINTS} named points`) || DOC.includes(`at least ${MIN_REGISTRATION_POINTS} points`), 'the number of points')
  assert.ok(DOC.includes(`within ${MIN_OFF_LINE_M} m of one line`), 'the distance off a line')
  assert.ok(DOC.includes(`within ${MIN_SPAN_M} m of one another`), 'the span')
  assert.ok(DOC.includes(`${DEFAULT_MAX_RESIDUAL_M.toFixed(2)} m`), 'the residual limit')
})

test('the two file examples in the document register: three named points each, and a residual of a few centimetres', () => {
  const block = (marker: string): unknown => {
    const at = DOC.indexOf(`<!-- eval-rooms-example: ${marker} -->`)
    const open = DOC.indexOf('```json\n', at)
    return JSON.parse(DOC.slice(open + 8, DOC.indexOf('\n```', open + 8)))
  }
  const truth = parseTruthRoom(block('truth'), 'the truth example')
  const prediction = parsePredictionBoxes(block('predictions'), 'the predictions example')
  assert.equal(Object.keys(truth.points).length, MIN_REGISTRATION_POINTS)
  const fit = fitRegistration(truth, prediction, RIGID)
  assert.deepEqual(fit.points, ['wall-start', 'wall-end', 'far-corner'])
  assert.ok(fit.rmsResidualM > 0 && fit.rmsResidualM < 0.05, `${fit.rmsResidualM}`)
  assert.ok(Math.abs(radToDeg(fit.yaw)) < 2, `${radToDeg(fit.yaw)}`)
})

test('the document quotes the registered ladder and the refusal of a wrong scale exactly as the command prints them', () => {
  const scaled = run(['--synthetic', '--seed', '1', '--noise', 'all', '--register', '--register-scale'])
  const lines = scaled.out.split('\n')
  const start = lines.findIndex((line) => line.startsWith('Pooled over all rooms')) + 1
  const ladder = lines.slice(start, lines.findIndex((line, index) => index > start && line === '')).join('\n')
  assert.ok(ladder.startsWith('noise   F1@.25'), ladder)
  assert.ok(DOC.includes(`\`\`\`text\n${ladder}\n\`\`\``), `the registered ladder in the document is:\n${ladder}`)
  const refused = run(['--synthetic', '--seed', '1', '--noise', 'all', '--register'])
  const firstLine = refused.err.split('\n')[0]!
  assert.equal(firstLine, 'eval-rooms: registration refused for 6 predictions, so nothing was scored:')
  assert.ok(DOC.includes(firstLine.replace('eval-rooms: ', '')), 'the document quotes the refusal')
})
