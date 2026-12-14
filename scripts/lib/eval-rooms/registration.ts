/**
 * Registration: putting a prediction in a truth room's frame from the named points both of them give
 * (docs/testing/EVALUATION_ROOMS.md, "Registration"). Off unless asked for (`--register`).
 *
 * The model is a turn about the vertical axis, a shift, and (only when asked for) one uniform scale:
 *
 *     q = scale * R_y(yaw) * p + shift          p in the prediction's frame, q in the truth's
 *
 * `R_y` is `rotateY` in geometry.ts, the turn a box's yaw is: it takes local +x toward -z. This is not a full 3D rotation, and
 * that is the right model here and not a shortcut. Both frames are +Y up (the file formats say so) and a box is a gravity-aligned
 * box turned only about +Y. A rigid transform leaves such a box a box of the same kind only if it keeps +Y pointing up, and that
 * leaves a turn about +Y and a shift: a tilt could not be written into a box. A prediction whose up axis is not gravity has to be
 * levelled first. Its points then agree with no turn and shift, and the fit is refused with that said (see `explain`).
 *
 * The fit is closed-form least squares, Umeyama's solution restricted to turns about the vertical. With the centroids of the
 * points removed, p' and q':
 *
 *     A = sum(q'x p'x + q'z p'z)      B = sum(q'x p'z - q'z p'x)      yaw = atan2(B, A)
 *     scale = (sqrt(A^2 + B^2) + sum(q'y p'y)) / sum(|p'|^2)          (1 unless a scale is asked for)
 *     shift = centroid(q) - scale * R_y(yaw) * centroid(p)
 *
 * Input that cannot give a trustworthy fit is refused with a message that says what to change: no shared point names, fewer than
 * MIN_REGISTRATION_POINTS of them, points that span less than MIN_SPAN_M or lie within MIN_OFF_LINE_M of one line in the
 * horizontal plane (a turn cannot then be told from its mirror image), a fit that is better as a mirror image, and a residual above
 * the allowed one. Nothing here reads the disk.
 */
import { FormatError, type Plane, type PredictionSet, type TruthRoom } from './format.ts'
import { rotateY, type Box3, type Vec3 } from './geometry.ts'

/** The fewest points that can register a prediction: with fewer, a mirror image cannot be told from the real thing. */
export const MIN_REGISTRATION_POINTS = 3
/** The points must be at least this far apart, horizontally, at their widest, metres. */
export const MIN_SPAN_M = 0.5
/** The points must not all lie within this distance of one line in the horizontal plane, metres. */
export const MIN_OFF_LINE_M = 0.25
/** The largest RMS distance a fit may leave between a point and its place in the truth, metres. */
export const DEFAULT_MAX_RESIDUAL_M = 0.1

export interface RegisterOptions {
  /** Also fit one uniform scale. Off: lengths are taken as they are, and a wrong scale is a residual. */
  scale: boolean
  /** The largest RMS residual a fit may leave, metres. */
  maxResidualM: number
}

export function defaultRegisterOptions(overrides: Partial<RegisterOptions> = {}): RegisterOptions {
  return { scale: false, maxResidualM: DEFAULT_MAX_RESIDUAL_M, ...overrides }
}

/** A turn about +Y, then the scale, then the shift: how a point of the prediction's frame lands in the truth's. */
export interface Transform {
  /** Radians, right-hand about +Y: it turns local +x toward -z, as a box's yaw does. */
  yaw: number
  /** Metres. */
  shift: Vec3
  /** The factor on every length; 1 unless the fit was asked for a scale. */
  scale: number
}

export interface RegistrationFit extends Transform {
  roomId: string
  scanId: string
  /** Whether a scale was fitted (so `scale` is a result and not a given 1). */
  scaled: boolean
  /** RMS and largest distance left between a point and its place in the truth, metres. */
  rmsResidualM: number
  maxResidualM: number
  /** The point that is furthest from its place. */
  worstPoint: string
  /** The names the fit used, in the truth's order. */
  points: string[]
  /** Names only the truth has, and names only the prediction has: not used. */
  truthOnly: string[]
  predictionOnly: string[]
}

/** A registration that was refused. A kind of FormatError, so the command line reports it as one: exit 1, nothing scored. */
export class RegistrationError extends FormatError {
  constructor(message: string) {
    super(message)
    this.name = 'RegistrationError'
  }
}

interface Pair {
  name: string
  truth: Vec3
  prediction: Vec3
}

interface Solution {
  yaw: number
  scale: number
  shift: Vec3
  rms: number
  max: number
  worst: string
  /** RMS of the vertical parts of the residuals, metres. */
  verticalRms: number
}

type Failure = { failed: 'horizontal-coincident' } | { failed: 'scale'; scale: number }

const isFailure = (result: Solution | Failure): result is Failure => 'failed' in result

/** The least-squares turn, shift and (optionally) scale that take the prediction's points onto the truth's. */
function solve(pairs: readonly Pair[], withScale: boolean, mirrored: boolean): Solution | Failure {
  const n = pairs.length
  const p = pairs.map((pair): Vec3 => (mirrored ? [-pair.prediction[0], pair.prediction[1], pair.prediction[2]] : pair.prediction))
  const q = pairs.map((pair) => pair.truth)
  const mean = (points: readonly Vec3[]): Vec3 => [
    points.reduce((sum, point) => sum + point[0], 0) / n,
    points.reduce((sum, point) => sum + point[1], 0) / n,
    points.reduce((sum, point) => sum + point[2], 0) / n,
  ]
  const pBar = mean(p)
  const qBar = mean(q)
  let a = 0
  let b = 0
  let correlationY = 0
  let spreadH = 0
  let spread = 0
  for (let i = 0; i < n; i++) {
    const px = p[i]![0] - pBar[0]
    const py = p[i]![1] - pBar[1]
    const pz = p[i]![2] - pBar[2]
    const qx = q[i]![0] - qBar[0]
    const qy = q[i]![1] - qBar[1]
    const qz = q[i]![2] - qBar[2]
    a += qx * px + qz * pz
    b += qx * pz - qz * px
    correlationY += qy * py
    spreadH += px * px + pz * pz
    spread += px * px + py * py + pz * pz
  }
  if (!(spreadH > 1e-12)) return { failed: 'horizontal-coincident' }
  const yaw = Math.atan2(b, a)
  const scale = withScale ? (Math.hypot(a, b) + correlationY) / spread : 1
  if (!(scale > 0)) return { failed: 'scale', scale }
  const turned = rotateY(pBar, yaw)
  const shift: Vec3 = [qBar[0] - scale * turned[0], qBar[1] - scale * turned[1], qBar[2] - scale * turned[2]]
  let sumSquares = 0
  let verticalSquares = 0
  let max = 0
  let worst = pairs[0]!.name
  for (let i = 0; i < n; i++) {
    const placed = rotateY(p[i]!, yaw)
    const dx = scale * placed[0] + shift[0] - q[i]![0]
    const dy = scale * placed[1] + shift[1] - q[i]![1]
    const dz = scale * placed[2] + shift[2] - q[i]![2]
    const distance = Math.hypot(dx, dy, dz)
    sumSquares += distance * distance
    verticalSquares += dy * dy
    if (distance > max) {
      max = distance
      worst = pairs[i]!.name
    }
  }
  return { yaw, scale, shift, rms: Math.sqrt(sumSquares / n), max, worst, verticalRms: Math.sqrt(verticalSquares / n) }
}

/** How far apart the points are at their widest in the horizontal plane, and how far the furthest of them is from the line through that widest pair. */
function horizontalSpread(pairs: readonly Pair[]): { span: number; offLine: number; from: string; to: string } {
  let span = 0
  let from = pairs[0]!.name
  let to = pairs[0]!.name
  let ends: [Vec3, Vec3] = [pairs[0]!.truth, pairs[0]!.truth]
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const distance = Math.hypot(pairs[i]!.truth[0] - pairs[j]!.truth[0], pairs[i]!.truth[2] - pairs[j]!.truth[2])
      if (distance > span) {
        span = distance
        from = pairs[i]!.name
        to = pairs[j]!.name
        ends = [pairs[i]!.truth, pairs[j]!.truth]
      }
    }
  }
  if (!(span > 0)) return { span, offLine: 0, from, to }
  const [start, end] = ends
  let offLine = 0
  for (const pair of pairs) {
    const cross = (end[0] - start[0]) * (pair.truth[2] - start[2]) - (end[2] - start[2]) * (pair.truth[0] - start[0])
    offLine = Math.max(offLine, Math.abs(cross) / span)
  }
  return { span, offLine, from, to }
}

const metres = (value: number): string => value.toFixed(3)
const names = (list: readonly string[]): string => (list.length === 0 ? 'none' : list.slice(0, 8).map((name) => `"${name}"`).join(', ') + (list.length > 8 ? `, and ${list.length - 8} more` : ''))

/**
 * Why a fit that left too much residual probably did, as one sentence that says what to change. The first that applies: a mirror
 * image of the prediction fits, a uniform scale would make them agree, most of the disagreement is in height, or else one point.
 */
function explain(pairs: readonly Pair[], options: RegisterOptions, solution: Solution): string {
  const mirrored = solve(pairs, options.scale, true)
  if (!isFailure(mirrored) && mirrored.rms <= options.maxResidualM) {
    return `A mirror image of the prediction fits to ${metres(mirrored.rms)} m: its frame is probably left-handed or has an axis flipped. Convert it to a right-handed frame with +Y up.`
  }
  if (!options.scale) {
    const scaled = solve(pairs, true, false)
    if (!isFailure(scaled) && scaled.rms <= options.maxResidualM) {
      return `With a uniform scale of ${scaled.scale.toFixed(3)} they agree to ${metres(scaled.rms)} m: the prediction's scale differs from the truth's. Add --register-scale to fit it, or correct the prediction.`
    }
  }
  if (solution.verticalRms >= 0.7 * solution.rms) {
    return `Most of the disagreement is in height (${metres(solution.verticalRms)} m of ${metres(solution.rms)} m): the prediction's up axis may not be gravity, or a point's height is wrong. Level the prediction first.`
  }
  return `A named point is probably in the wrong place in the truth or in the prediction: check "${solution.worst}".`
}

/**
 * The fit of one scan of a room, or a `RegistrationError` that says why it was refused. The points used are those whose names
 * both give. The truth's are in the truth's frame, the prediction's in its own.
 */
export function fitRegistration(truth: TruthRoom, set: PredictionSet, options: RegisterOptions): RegistrationFit {
  const truthNames = Object.keys(truth.points)
  const predictionNames = Object.keys(set.points)
  if (truthNames.length === 0) throw new RegistrationError('the truth room has no named points to register by: add "points" to its file (at least 3, spread around the room)')
  if (predictionNames.length === 0) {
    throw new RegistrationError('the prediction names no points: give "points" with the truth\'s point names (at least 3), placed in the prediction\'s own frame. Only the plain prediction format carries points; a Scan world file, a sidecar and spatial entities do not')
  }
  const shared = truthNames.filter((name) => name in set.points)
  const truthOnly = truthNames.filter((name) => !(name in set.points))
  const predictionOnly = predictionNames.filter((name) => !(name in truth.points))
  if (shared.length === 0) throw new RegistrationError(`no point name is shared: the truth names ${names(truthNames)}, the prediction names ${names(predictionNames)}`)
  if (shared.length < MIN_REGISTRATION_POINTS) {
    throw new RegistrationError(`${shared.length} shared point name${shared.length === 1 ? '' : 's'} (${names(shared)}); registration needs at least ${MIN_REGISTRATION_POINTS}, not on one line. The truth names ${names(truthNames)}, the prediction names ${names(predictionNames)}`)
  }
  const pairs = shared.map((name): Pair => ({ name, truth: truth.points[name]!, prediction: set.points[name]! }))
  const spread = horizontalSpread(pairs)
  if (spread.span < MIN_SPAN_M) {
    throw new RegistrationError(`the ${pairs.length} shared points are all within ${MIN_SPAN_M} m of one another in the horizontal plane: a turn cannot be read from them. Name points spread across the room`)
  }
  if (spread.offLine < MIN_OFF_LINE_M) {
    throw new RegistrationError(`the ${pairs.length} shared points lie within ${MIN_OFF_LINE_M} m of one line in the horizontal plane (the line from "${spread.from}" to "${spread.to}"): a turn cannot be told from its mirror image. Name a point off that line`)
  }
  const solution = solve(pairs, options.scale, false)
  if (isFailure(solution)) {
    throw new RegistrationError(solution.failed === 'horizontal-coincident'
      ? 'the prediction\'s points coincide in the horizontal plane: no turn can be read from them'
      : `the prediction's points do not follow the truth's (a fitted scale of ${solution.scale.toFixed(3)} is not above 0): it is not a scaled copy of the room`)
  }
  if (solution.rms > options.maxResidualM) {
    throw new RegistrationError(`the points disagree after the best fit: ${metres(solution.rms)} m rms, above the ${metres(options.maxResidualM)} m allowed (the worst is "${solution.worst}", ${metres(solution.max)} m). ${explain(pairs, options, solution)}`)
  }
  return {
    roomId: truth.roomId,
    scanId: set.scanId,
    scaled: options.scale,
    yaw: solution.yaw,
    shift: solution.shift,
    scale: solution.scale,
    rmsResidualM: solution.rms,
    maxResidualM: solution.max,
    worstPoint: solution.worst,
    points: shared,
    truthOnly,
    predictionOnly,
  }
}

/**
 * The prediction as seen from another frame: every centre, plane and named point is turned, scaled and shifted, every length is
 * scaled, and every yaw is turned. Distances read off the prediction (`measurements`) scale with it. It is how registration puts a
 * prediction in the truth's frame, and how a test makes a prediction that is off it.
 */
export function applyTransform(set: PredictionSet, transform: Transform): PredictionSet {
  const { yaw, shift, scale } = transform
  const place = (point: Vec3): Vec3 => {
    const turned = rotateY(point, yaw)
    return [turned[0] * scale + shift[0], turned[1] * scale + shift[1], turned[2] * scale + shift[2]]
  }
  const points: Record<string, Vec3> = {}
  for (const [name, point] of Object.entries(set.points)) points[name] = place(point)
  return {
    ...set,
    boxes: set.boxes.map((box): Box3 => ({
      ...box,
      center: place(box.center),
      size: box.size === null ? null : [box.size[0] * scale, box.size[1] * scale, box.size[2] * scale],
      yaw: box.yaw + yaw,
    })),
    planes: set.planes.map((plane): Plane => ({ ...plane, center: place(plane.center), size: [plane.size[0] * scale, plane.size[1] * scale], yaw: plane.yaw + yaw })),
    points,
    measurements: set.measurements.map((measurement) => ({ ...measurement, distanceM: measurement.distanceM * scale })),
    notes: [...set.notes],
  }
}

/**
 * The prediction in the truth's frame. Its named points and measured distances stay as it gave them: the scale error is the
 * prediction's own, whatever a fitted scale did to its lengths, and a turn and a shift change no distance.
 */
export function register(set: PredictionSet, fit: Transform): PredictionSet {
  return { ...applyTransform(set, fit), points: set.points, measurements: set.measurements }
}

/**
 * Every prediction of a room that has a truth, in that truth's frame, with the fit of each. A prediction for a room with no truth
 * passes through (the evaluation names it). If any fit is refused nothing is returned: the error lists each refusal with its
 * room and scan, so one run shows them all.
 */
export function registerPredictions(truths: readonly TruthRoom[], sets: readonly PredictionSet[], options: RegisterOptions): { sets: PredictionSet[]; fits: RegistrationFit[] } {
  const byRoom = new Map(truths.map((truth) => [truth.roomId, truth]))
  const registered: PredictionSet[] = []
  const fits: RegistrationFit[] = []
  const refusals: string[] = []
  for (const set of sets) {
    const truth = byRoom.get(set.roomId)
    if (!truth) {
      registered.push(set)
      continue
    }
    try {
      const fit = fitRegistration(truth, set, options)
      fits.push(fit)
      registered.push(register(set, fit))
    } catch (error) {
      if (!(error instanceof RegistrationError)) throw error
      refusals.push(`${set.roomId}/${set.scanId}: ${error.message}`)
    }
  }
  if (refusals.length > 0) {
    throw new RegistrationError(`registration refused for ${refusals.length} prediction${refusals.length === 1 ? '' : 's'}, so nothing was scored:\n  ${refusals.join('\n  ')}`)
  }
  return { sets: registered, fits }
}
