/**
 * The tables the harness prints, and the JSON report it can write. A ratio that has nothing to divide by prints as `-`.
 */
import { FORMAT_VERSION, REPORT_FORMAT } from './format.ts'
import { radToDeg } from './geometry.ts'
import type { Evaluation, EvalOptions, RoomResult } from './metrics.ts'
import type { RegisterOptions, RegistrationFit } from './registration.ts'

const dash = '-'

/** A threshold as a column name: 0.25 is `.25`. */
const short = (threshold: number): string => String(threshold).replace(/^0\./, '.')

const ratioText = (value: number | null | undefined): string => (value === null || value === undefined ? dash : value.toFixed(2))

interface Column {
  header: string
  cell: (room: RoomResult) => string
  left?: boolean
}

function columns(rooms: readonly RoomResult[], options: EvalOptions): Column[] {
  const thresholds = options.ious
  const some = (test: (room: RoomResult) => boolean): boolean => rooms.some(test)
  const list: Column[] = [
    { header: 'room', cell: (room) => room.roomId, left: true },
    { header: 'scans', cell: (room) => String(room.scans.length) },
    { header: 'truth', cell: (room) => String(room.detection.truthObjects) },
    { header: 'pred', cell: (room) => String(room.detection.predictedObjects) },
    ...thresholds.map((threshold, index): Column => ({ header: `F1@${short(threshold)}`, cell: (room) => ratioText(room.detection.byIou[index]?.f1) })),
  ]
  if (some((room) => room.detection.ap.available)) {
    thresholds.forEach((threshold, index) => list.push({ header: `AP@${short(threshold)}`, cell: (room) => ratioText(room.detection.ap.available ? room.detection.ap.byIou[index]?.ap : null) }))
  }
  list.push(
    { header: 'idP', cell: (room) => ratioText(room.identity?.precision) },
    { header: 'idR', cell: (room) => ratioText(room.identity?.recall) },
    { header: 'scale%', cell: (room) => (room.scale?.meanAbsErrorPct == null ? dash : room.scale.meanAbsErrorPct.toFixed(1)) },
  )
  if (some((room) => room.layout !== null)) {
    thresholds.forEach((threshold, index) => list.push({ header: `lay@${short(threshold)}`, cell: (room) => ratioText(room.layout?.byIou[index]?.f1) }))
  }
  if (some((room) => room.relations !== null)) list.push({ header: 'rel', cell: (room) => (room.relations ? `${room.relations.held}/${room.relations.truth}` : dash) })
  return list
}

/** A table of the rooms and the pooled row, as lines of text. */
export function tableLines(evaluation: Evaluation, options: EvalOptions): string[] {
  const rows = [...evaluation.rooms, ...(evaluation.rooms.length > 1 ? [evaluation.overall] : [])]
  const cols = columns(rows, options)
  const widths = cols.map((col) => Math.max(col.header.length, ...rows.map((room) => col.cell(room).length)))
  const pad = (text: string, index: number): string => (cols[index]!.left ? text.padEnd(widths[index]!) : text.padStart(widths[index]!))
  const line = (cells: string[]): string => cells.map(pad).join('  ').trimEnd()
  const lines = [line(cols.map((col) => col.header)), line(widths.map((width) => '-'.repeat(width)))]
  for (const room of rows) {
    if (room === evaluation.overall && rows.length > 1) lines.push(line(widths.map((width) => '-'.repeat(width))))
    lines.push(line(cols.map((col) => col.cell(room))))
  }
  return lines
}

/** What a reader needs to know to trust or discount the numbers: what was left out, set aside or missing. */
export function noteLines(evaluation: Evaluation): string[] {
  const lines: string[] = []
  if (evaluation.rooms.some((room) => !room.detection.ap.available)) {
    lines.push('AP is skipped where predictions carry no score on every box.')
  }
  if (evaluation.overall.detection.unsizedPredictions > 0) {
    lines.push(`${evaluation.overall.detection.unsizedPredictions} predictions have no size and are left out of the overlap metrics.`)
  }
  if (evaluation.rooms.some((room) => room.identity === null)) lines.push('Identity needs two scans of a room: rooms with one show -.')
  if (evaluation.rooms.some((room) => room.scale === null)) lines.push('Scale needs named distances in the truth and in the prediction: rooms without them show -.')
  for (const room of evaluation.rooms) {
    const scale = room.scale
    if (scale && scale.measured < scale.expected) lines.push(`${room.roomId}: ${scale.measured} of ${scale.expected} scale pairs were measured.`)
    for (const note of new Set(room.notes)) lines.push(`${room.roomId}: ${note}.`)
  }
  if (evaluation.roomsWithoutPredictions.length > 0) lines.push(`No predictions for: ${evaluation.roomsWithoutPredictions.join(', ')}.`)
  if (evaluation.predictionsWithoutTruth.length > 0) lines.push(`No truth for the predictions of: ${evaluation.predictionsWithoutTruth.join(', ')}.`)
  return lines
}

export interface RunReport {
  name: string
  /** The noise settings of a synthetic run. */
  noise?: unknown
  evaluation: Evaluation
  /** The fits that put each prediction in the truth's frame, when the run registered them. */
  registration?: readonly RegistrationFit[]
}

export interface ReportContext {
  mode: 'synthetic' | 'files'
  seed?: number
  scans?: number
  options: EvalOptions
  skipped?: Array<{ file: string; reason: string }>
  /** What the run was asked to register with; absent when it did not register. */
  register?: RegisterOptions
}

/** The JSON of a report. Nothing in it depends on the clock, the machine or a path. */
export function reportJson(context: ReportContext, runs: readonly RunReport[]): unknown {
  return {
    format: REPORT_FORMAT,
    version: FORMAT_VERSION,
    mode: context.mode,
    ...(context.seed === undefined ? {} : { seed: context.seed }),
    ...(context.scans === undefined ? {} : { scansPerRoom: context.scans }),
    options: context.options,
    ...(context.register ? { register: context.register } : {}),
    ...(context.skipped && context.skipped.length > 0 ? { skippedFiles: context.skipped } : {}),
    runs: runs.map((run) => ({
      name: run.name,
      ...(run.noise === undefined ? {} : { noise: run.noise }),
      ...(run.registration ? { registration: run.registration.map(fitJson) } : {}),
      ...run.evaluation,
    })),
  }
}

/** A fit as the report keeps it: degrees and metres, no path of any machine. */
export function fitJson(fit: RegistrationFit): unknown {
  return {
    roomId: fit.roomId,
    scanId: fit.scanId,
    yawDeg: radToDeg(fit.yaw),
    shiftM: fit.shift,
    scale: fit.scale,
    scaled: fit.scaled,
    rmsResidualM: fit.rmsResidualM,
    maxResidualM: fit.maxResidualM,
    worstPoint: fit.worstPoint,
    points: fit.points,
    truthOnly: fit.truthOnly,
    predictionOnly: fit.predictionOnly,
  }
}

/** A number with a fixed number of decimals, and no minus sign on a zero. */
const fixed = (value: number, digits: number): string => {
  const text = value.toFixed(digits)
  return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text
}

/** The fits as a table, one row per scan: the turn and shift that were applied, and the residual that was left. */
export function registrationLines(fits: readonly RegistrationFit[]): string[] {
  const scaled = fits.some((fit) => fit.scaled)
  const header = ['room', 'scan', 'points', 'yaw deg', 'shift x', 'shift y', 'shift z', ...(scaled ? ['scale'] : []), 'rms m', 'max m']
  const body = fits.map((fit) => [
    fit.roomId, fit.scanId, String(fit.points.length), fixed(radToDeg(fit.yaw), 2),
    fixed(fit.shift[0], 3), fixed(fit.shift[1], 3), fixed(fit.shift[2], 3),
    ...(scaled ? [fixed(fit.scale, 4)] : []), fixed(fit.rmsResidualM, 3), fixed(fit.maxResidualM, 3),
  ])
  const widths = header.map((text, i) => Math.max(text.length, ...body.map((row) => row[i]!.length)))
  const line = (cells: string[]): string => cells.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ').trimEnd()
  return [line(header), line(widths.map((width) => '-'.repeat(width))), ...body.map(line)]
}

/** One row per run, the pooled numbers: how the metrics move as the noise grows. */
export function ladderLines(runs: readonly RunReport[], options: EvalOptions): string[] {
  const rows = runs.map((run) => run.evaluation.overall)
  const header = [
    'noise',
    ...options.ious.map((threshold) => `F1@${short(threshold)}`),
    ...options.ious.map((threshold) => `AP@${short(threshold)}`),
    'idP', 'idR', 'scale%',
  ]
  const body = rows.map((room, index) => [
    runs[index]!.name,
    ...options.ious.map((_, i) => ratioText(room.detection.byIou[i]?.f1)),
    ...options.ious.map((_, i) => ratioText(room.detection.ap.available ? room.detection.ap.byIou[i]?.ap : null)),
    ratioText(room.identity?.precision),
    ratioText(room.identity?.recall),
    room.scale?.meanAbsErrorPct == null ? dash : room.scale.meanAbsErrorPct.toFixed(1),
  ])
  const widths = header.map((text, i) => Math.max(text.length, ...body.map((row) => row[i]!.length)))
  const line = (cells: string[]): string => cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ').trimEnd()
  return [line(header), line(widths.map((width) => '-'.repeat(width))), ...body.map(line)]
}
