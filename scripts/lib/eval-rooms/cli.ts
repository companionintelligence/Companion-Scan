/**
 * The command line of the room evaluation harness (scripts/eval-rooms.mjs). `main` takes the arguments and two writers and
 * returns the exit code, so a test can run it without a process: 0 when it scored, 1 when a file was wrong, 2 for a
 * mistake in the arguments.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FormatError, fileText, predictionsToJson, truthToJson, type TruthRoom } from './format.ts'
import { loadPredictions, loadTruth, type Skipped } from './load.ts'
import { DEFAULT_IOUS, DEFAULT_LAYOUT_THICKNESS_M, defaultOptions, evaluate, thingsFromScans, type EvalOptions, type LabelMode } from './metrics.ts'
import { ladderLines, noteLines, reportJson, tableLines, type RunReport } from './render.ts'
import { NOISE_PRESETS, NOISE_PRESET_NAMES, generateSynthetic, type NoiseModel, type NoisePreset } from './synthetic.ts'

export interface Io {
  stdout: (text: string) => void
  stderr: (text: string) => void
}

export const USAGE = `Score predictions against hand-checked rooms (docs/testing/EVALUATION_ROOMS.md).

Synthetic rooms, to check the harness (no files needed):
  node scripts/eval-rooms.mjs --synthetic [--seed N] [--noise none|low|medium|high|all] [--scans N] [--out DIR]

Your own rooms:
  node scripts/eval-rooms.mjs --truth <file|folder> --pred <file|folder> [--room ID]

Options:
  --iou 0.25,0.5         overlap thresholds (default 0.25,0.5)
  --labels aware|ignore  a match needs the same label, or not (default aware)
  --identity-iou X       overlap at which a sighting depicts a truth object (default: the lowest --iou)
  --thing-sizes          give the Thing matcher each sighting's box (size and turn), as a scan's sidecar does; with --out, also write the Things it made
  --layout-thickness M   thickness given to planes for the layout overlap, metres (default ${DEFAULT_LAYOUT_THICKNESS_M})
  --json FILE            also write the report as JSON
  --seed N               seed of the synthetic rooms and noise (default 1)
  --noise NAME           noise preset of the synthetic run (default medium); all runs each in turn
  --scans N              scans per synthetic room, 2 or more for identity (default 2)
  --out DIR              write the synthetic truth and predictions as files under DIR
  --room ID              the room of a single prediction file whose name does not give it
  --help
`

class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export interface Args {
  help: boolean
  synthetic: boolean
  seed: number
  noise: string
  scans: number
  out?: string
  truth?: string
  pred?: string
  room?: string
  ious: number[]
  labels: LabelMode
  layoutThickness: number
  identityIou?: number
  thingSizes: boolean
  json?: string
}

const BOOLEAN_FLAGS = new Set(['synthetic', 'help', 'thing-sizes'])
const VALUE_FLAGS = new Set(['seed', 'noise', 'scans', 'out', 'truth', 'pred', 'room', 'iou', 'labels', 'layout-thickness', 'identity-iou', 'json'])

/** Every option the command line takes, with its leading dashes. */
export const OPTION_NAMES: readonly string[] = [...BOOLEAN_FLAGS, ...VALUE_FLAGS].map((name) => `--${name}`)

function number(flag: string, text: string, test: (value: number) => boolean, expected: string): number {
  const value = Number(text)
  if (text.trim() === '' || !Number.isFinite(value) || !test(value)) throw new UsageError(`--${flag} must be ${expected}, not "${text}"`)
  return value
}

export function parseArgs(argv: readonly string[]): Args {
  const given = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (!token.startsWith('--')) throw new UsageError(`unexpected argument "${token}"`)
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]
    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) throw new UsageError(`--${name} takes no value`)
      given.set(name, 'true')
    } else if (VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[++i]
      if (value === undefined) throw new UsageError(`--${name} needs a value`)
      given.set(name, value)
    } else {
      throw new UsageError(`unknown option --${name}`)
    }
  }
  const ious = (given.get('iou') ?? DEFAULT_IOUS.join(',')).split(',').map((text) => number('iou', text, (value) => value > 0 && value <= 1, 'a list of numbers above 0 and at most 1'))
  const labels = given.get('labels') ?? 'aware'
  if (labels !== 'aware' && labels !== 'ignore') throw new UsageError(`--labels must be aware or ignore, not "${labels}"`)
  const args: Args = {
    help: given.has('help'),
    synthetic: given.has('synthetic'),
    seed: number('seed', given.get('seed') ?? '1', (value) => Number.isInteger(value) && value >= 0, 'a whole number, 0 or more'),
    noise: given.get('noise') ?? 'medium',
    scans: number('scans', given.get('scans') ?? '2', (value) => Number.isInteger(value) && value >= 1 && value <= 26, 'a whole number from 1 to 26'),
    ious,
    labels,
    thingSizes: given.has('thing-sizes'),
    layoutThickness: number('layout-thickness', given.get('layout-thickness') ?? String(DEFAULT_LAYOUT_THICKNESS_M), (value) => value > 0, 'a number above 0'),
  }
  for (const key of ['out', 'truth', 'pred', 'room', 'json'] as const) {
    const value = given.get(key)
    if (value !== undefined) args[key] = value
  }
  if (given.has('identity-iou')) args.identityIou = number('identity-iou', given.get('identity-iou')!, (value) => value > 0 && value <= 1, 'a number above 0 and at most 1')
  if (args.noise !== 'all' && !NOISE_PRESET_NAMES.includes(args.noise as NoisePreset)) throw new UsageError(`--noise must be ${[...NOISE_PRESET_NAMES, 'all'].join(', ')}, not "${args.noise}"`)
  return args
}

function optionsOf(args: Args): EvalOptions {
  return defaultOptions({ ious: args.ious, labels: args.labels, layoutThicknessM: args.layoutThickness, thingSizes: args.thingSizes, ...(args.identityIou === undefined ? {} : { identityIou: args.identityIou }) })
}

const thresholdText = (ious: readonly number[]): string => ious.map((threshold) => String(threshold).replace(/^0\./, '.')).join(', ')

function headerLine(options: EvalOptions): string {
  return `Overlap thresholds ${thresholdText(options.ious)}; optimal one-to-one matching; labels ${options.labels === 'aware' ? 'must agree' : 'ignored'}. Counts are pooled over scans.`
}

/** One line that says what a noise preset does. */
export function describeNoise(noise: NoiseModel): string {
  const percent = (value: number): string => `${Math.round(value * 1000) / 10}%`
  return [
    `position ${noise.positionSigmaM} m`, `size ${percent(noise.sizeSigmaFraction)}`, `yaw ${noise.yawSigmaDeg} deg`, `drop ${percent(noise.dropRate)}`,
    `label confusion ${percent(noise.labelConfusionRate)}`, `split ${percent(noise.splitRate)}`, `duplicate ${percent(noise.duplicateRate)}`,
    `clutter ${noise.clutterRate}/object`, `scale x${noise.scaleFactor}`, `scan offset ${noise.scanOffsetM} m and ${noise.scanYawSigmaDeg} deg`,
  ].join(', ')
}

function writeSynthetic(out: string, truths: readonly TruthRoom[], preset: string, sets: ReturnType<typeof generateSynthetic>['sets']): void {
  mkdirSync(join(out, 'truth'), { recursive: true })
  mkdirSync(join(out, 'pred', preset), { recursive: true })
  for (const truth of truths) writeFileSync(join(out, 'truth', `${truth.roomId}.json`), fileText(truthToJson(truth)))
  for (const set of sets) writeFileSync(join(out, 'pred', preset, `${set.roomId}.${set.scanId}.json`), fileText(predictionsToJson(set)))
}

/**
 * The Things Scan's matcher made of each room's scans, as world files (`worlds/<preset>/<roomId>.json`: a worldId, its
 * things and their observations, the shape of a Scan world file) to score with --truth and --pred. With --thing-sizes they
 * carry their extents, so the overlap metrics can read them.
 */
function writeWorlds(out: string, preset: string, truths: readonly TruthRoom[], sets: ReturnType<typeof generateSynthetic>['sets'], thingSizes: boolean): void {
  mkdirSync(join(out, 'worlds', preset), { recursive: true })
  for (const truth of truths) {
    const scans = sets.filter((set) => set.roomId === truth.roomId)
    if (scans.length === 0) continue
    const made = thingsFromScans(truth.roomId, scans, thingSizes)
    const world = { worldId: truth.roomId, things: made.things, thingObservations: made.observations }
    writeFileSync(join(out, 'worlds', preset, `${truth.roomId}.json`), `${JSON.stringify(world, null, 2)}\n`)
  }
}

function writeReport(path: string | undefined, io: Io, json: unknown): void {
  if (path === undefined) return
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`)
  io.stdout(`\nReport written to ${path}\n`)
}

/** The notes under a table, set apart from it by a blank line, or nothing when there are none. */
function printNotes(io: Io, lines: readonly string[]): void {
  if (lines.length > 0) io.stdout(`\n${lines.join('\n')}\n`)
}

function runSynthetic(args: Args, io: Io): number {
  if (args.truth !== undefined || args.pred !== undefined || args.room !== undefined) throw new UsageError('--synthetic cannot be combined with --truth, --pred or --room')
  const options = optionsOf(args)
  const names: NoisePreset[] = args.noise === 'all' ? [...NOISE_PRESET_NAMES] : [args.noise as NoisePreset]
  const runs: RunReport[] = []
  io.stdout(`Synthetic rooms, seed ${args.seed}, ${args.scans} scans per room. ${headerLine(options)}\n`)
  for (const name of names) {
    const noise = NOISE_PRESETS[name]
    const run = generateSynthetic({ seed: args.seed, noise, scans: args.scans })
    if (args.out !== undefined) writeSynthetic(args.out, run.truths, name, run.sets)
    if (args.out !== undefined && args.thingSizes) writeWorlds(args.out, name, run.truths, run.sets, true)
    const evaluation = evaluate(run.truths, run.sets, options)
    runs.push({ name, noise, evaluation })
    io.stdout(`\nNoise ${name}: ${describeNoise(noise)}\n`)
    io.stdout(`${tableLines(evaluation, options).join('\n')}\n`)
    printNotes(io, noteLines(evaluation))
  }
  if (runs.length > 1) io.stdout(`\nPooled over all rooms and scans, from no noise to the most:\n${ladderLines(runs, options).join('\n')}\n`)
  if (args.out !== undefined) io.stdout(`\nSynthetic truth and predictions${args.thingSizes ? ', and the Things the matcher made of them,' : ''} written under ${args.out}\n`)
  writeReport(args.json, io, reportJson({ mode: 'synthetic', seed: args.seed, scans: args.scans, options }, runs))
  return 0
}

function runFiles(args: Args, io: Io): number {
  if (args.truth === undefined || args.pred === undefined) throw new UsageError('give --synthetic, or both --truth and --pred')
  const options = optionsOf(args)
  const truth = loadTruth(args.truth)
  const predictions = loadPredictions(args.pred, args.room === undefined ? {} : { roomId: args.room })
  const skipped: Skipped[] = [...truth.skipped, ...predictions.skipped]
  const evaluation = evaluate(truth.rooms, predictions.sets, options)
  io.stdout(`${truth.rooms.length} truth rooms, ${predictions.sets.length} prediction sets. ${headerLine(options)}\n\n`)
  if (evaluation.rooms.length === 0) {
    io.stderr(`eval-rooms: none of the prediction sets (${[...new Set(predictions.sets.map((set) => set.roomId))].join(', ')}) is for a truth room (${truth.rooms.map((room) => room.roomId).join(', ')})\n`)
    return 1
  }
  io.stdout(`${tableLines(evaluation, options).join('\n')}\n`)
  printNotes(io, noteLines(evaluation))
  for (const item of skipped) io.stderr(`skipped ${item.file}: ${item.reason}\n`)
  writeReport(args.json, io, reportJson({ mode: 'files', options, skipped }, [{ name: 'files', evaluation }]))
  return 0
}

export function main(argv: readonly string[], io: Io): number {
  try {
    const args = parseArgs(argv)
    if (args.help) {
      io.stdout(USAGE)
      return 0
    }
    return args.synthetic ? runSynthetic(args, io) : runFiles(args, io)
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`eval-rooms: ${error.message}\n\n${USAGE}`)
      return 2
    }
    if (error instanceof FormatError || (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === 'string')) {
      io.stderr(`eval-rooms: ${(error as Error).message}\n`)
      return 1
    }
    throw error
  }
}
