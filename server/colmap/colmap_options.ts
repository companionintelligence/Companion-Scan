/**
 * Which options the installed COLMAP takes, read from its own help, and the names the COLMAP stages pass them under.
 *
 * COLMAP checks every option name and every enum value on its command line and stops at the first it does not know
 * (`Failed to parse options`, exit 1). Two of the names the stages need changed between 3.13 and 4.x:
 *
 *   what                                  COLMAP 3.13                         COLMAP 4.x
 *   the longest image edge                --SiftExtraction.max_image_size     --FeatureExtraction.max_image_size
 *   SIFT features matched by brute force  --FeatureMatching.type SIFT         --FeatureMatching.type SIFT_BRUTEFORCE
 *
 * The 3.13 column was measured on conda-forge's 3.13.0 (the comments at `featureExtractorArgs` and `resolveParams` in
 * colmap_poses.ts). The 4.x column was measured on Homebrew's 4.1.1 on a Mac on 2026-12-02: its `feature_extractor -h`
 * lists `--FeatureExtraction.max_image_size` and no `--SiftExtraction.max_image_size`, its matchers' `-h` give
 * `--FeatureMatching.type` the default `SIFT_BRUTEFORCE`, and `--FeatureMatching.type SIFT` stops with "Unknown string
 * value: SIFT for enum: FeatureMatcherType". Every other option in {@link STAGE_OPTIONS} is in 4.1.1's help under the
 * same name. 3.12, Ubuntu's apt package, has neither `FeatureExtraction.*` nor `FeatureMatching.*`, so no spelling here
 * suits it, and the check below says so.
 *
 * So nothing assumes a version. `<colmap> <command> -h` lists every option a command takes, with its default, and
 * {@link readColmapOptions} reads that once per binary (keyed by its real path, size and modification time, so a binary
 * upgraded in place is read again). The longest image edge is passed under whichever of the two names the binary lists,
 * SIFT brute-force matching is spelled as the binary's own default spells it, and every other option the stages pass
 * must be listed too. The runners pass the names it found and skip, with {@link colmapOptionsProblem}'s words, when a
 * command they run lacks one; GET /capabilities reports a COLMAP stage ready only when the commands it runs have every
 * option (server/capabilities.ts).
 */
import { runWithDeadline } from '../run_with_deadline.ts'
import * as fs from 'node:fs/promises'

/** The COLMAP commands the stages run. */
export type ColmapCommand =
  | 'feature_extractor'
  | 'exhaustive_matcher'
  | 'matches_importer'
  | 'mapper'
  | 'point_triangulator'
  | 'bundle_adjuster'

/**
 * Required options per command, except the version-specific longest image edge. Joint repeatability flags are optional.
 * The command lines are built in colmap_poses.ts, colmap_sessions.ts, colmap_reference.ts and pose_refine.ts, and
 * tests/unit/server/colmap_options.test.ts holds this list to what they build.
 */
export const STAGE_OPTIONS: Readonly<Record<ColmapCommand, readonly string[]>> = {
  feature_extractor: [
    '--database_path',
    '--image_path',
    '--image_list_path',
    '--ImageReader.single_camera',
    '--ImageReader.single_camera_per_folder',
    '--ImageReader.camera_params',
    '--ImageReader.camera_model',
    '--FeatureExtraction.type',
    '--FeatureExtraction.use_gpu',
  ],
  exhaustive_matcher: ['--database_path', '--FeatureMatching.type', '--FeatureMatching.use_gpu'],
  matches_importer: ['--database_path', '--match_list_path', '--match_type', '--FeatureMatching.type', '--FeatureMatching.use_gpu'],
  mapper: [
    '--database_path',
    '--image_path',
    '--input_path',
    '--output_path',
    '--Mapper.init_min_num_inliers',
    '--Mapper.abs_pose_min_num_inliers',
    '--Mapper.min_num_matches',
    '--Mapper.init_min_tri_angle',
    '--Mapper.tri_min_angle',
    '--Mapper.fix_existing_frames',
  ],
  point_triangulator: [
    '--database_path',
    '--image_path',
    '--input_path',
    '--output_path',
    '--clear_points',
    '--refine_intrinsics',
    '--Mapper.min_num_matches',
    '--Mapper.tri_ignore_two_view_tracks',
    '--Mapper.filter_max_reproj_error',
    '--Mapper.tri_merge_max_reproj_error',
    '--Mapper.tri_complete_max_reproj_error',
    '--Mapper.tri_create_max_angle_error',
    '--Mapper.tri_continue_max_angle_error',
  ],
  bundle_adjuster: [
    '--input_path',
    '--output_path',
    '--BundleAdjustment.refine_focal_length',
    '--BundleAdjustment.refine_principal_point',
    '--BundleAdjustment.refine_extra_params',
  ],
}

const COMMANDS = Object.keys(STAGE_OPTIONS) as ColmapCommand[]

/** The commands each stage runs, so a stage is held back only by a command it uses. */
export const STAGE_COMMANDS = {
  /** `runColmapPoses`, colmap_poses.ts. */
  'colmap-poses': ['feature_extractor', 'exhaustive_matcher', 'mapper'],
  /** `runColmapJointPoses`, colmap_joint.ts: pairs when the poses say which can overlap, every pair otherwise. */
  'colmap-joint': ['feature_extractor', 'exhaustive_matcher', 'matches_importer', 'mapper'],
  /** The photo method of `place-register`, server/register/place_register_sfm.ts with colmap_reference.ts. */
  'place-register': ['feature_extractor', 'matches_importer', 'mapper'],
  /** `runPoseRefine`, pose_refine.ts. */
  'pose-refine': ['feature_extractor', 'matches_importer', 'point_triangulator', 'bundle_adjuster'],
} as const satisfies Record<string, readonly ColmapCommand[]>

/** The two names of the longest image edge, the newer first: a build that listed both would get the one 4.x uses. */
const MAX_IMAGE_SIZE_OPTIONS = ['--FeatureExtraction.max_image_size', '--SiftExtraction.max_image_size'] as const

/** How one COLMAP names what the stages need that changed between releases (this file's header). */
export interface ColmapSpelling {
  /** `feature_extractor`'s option for the longest image edge. */
  maxImageSizeOption: (typeof MAX_IMAGE_SIZE_OPTIONS)[number]
  /** The `--FeatureMatching.type` that means SIFT features matched by brute force. */
  siftMatcherType: 'SIFT' | 'SIFT_BRUTEFORCE'
}

/**
 * COLMAP 3.13's names: what the stages passed before they read the binary, and what a test's stand-in COLMAP (a
 * replaced spawn) is taken to be.
 */
export const COLMAP_3_13_SPELLING: ColmapSpelling = {
  maxImageSizeOption: '--SiftExtraction.max_image_size',
  siftMatcherType: 'SIFT',
}

/**
 * The `--FeatureMatching.type` to pass for `requested`. SIFT matched by brute force is called `SIFT` in 3.13 and
 * `SIFT_BRUTEFORCE` in 4.x, and the stages' default (`resolveParams`, or `COLMAP_MATCHER_TYPE`) may be either name, so
 * it is passed as this COLMAP spells it. Any other type is the operator's own choice and is passed as it is.
 */
export function matcherTypeFor(spelling: ColmapSpelling, requested: string): string {
  return requested === 'SIFT' || requested === 'SIFT_BRUTEFORCE' ? spelling.siftMatcherType : requested
}

// ─── Reading the help ────────────────────────────────────────────────────────

/** What one `<command> -h` says: each option it lists, with the default it shows (or null), and the version it names. */
export interface ColmapHelp {
  options: Map<string, string | null>
  version: string | null
}

/**
 * Reads the option list `<command> -h` prints. Each option is a line of its own, indented, in Boost's form:
 * `  --FeatureMatching.type arg (=SIFT_BRUTEFORCE)`. The log lines before it (`I20261202 … COLMAP 4.1.1 (…)`) are not
 * indented, and the version is read from them.
 */
export function parseColmapHelp(text: string): ColmapHelp {
  const options = new Map<string, string | null>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+(--[A-Za-z][\w.]*)(?:\s+arg)?(?:\s+\(=([^)]*)\))?/.exec(line)
    if (match) options.set(match[1]!, match[2] ?? null)
  }
  return { options, version: /COLMAP\s+(\d+(?:\.\d+)+)/.exec(text)?.[1] ?? null }
}

/** What running `<command> -h` gave: the text it printed (both streams), or why there is none. */
export type HelpAnswer = { text: string; code: number } | { problem: string }

// The mapper and two-view estimator default to random seeds. A seed alone
// cannot stabilize a model if concurrent extractors change its image IDs.
// Probe each flag independently so older binaries never receive unknown options.
const JOINT_CONTROLS: Partial<Record<ColmapCommand, Record<string, string>>> = {
  feature_extractor: { '--FeatureExtraction.num_threads': '1' },
  matches_importer: { '--TwoViewGeometry.random_seed': '0' },
  exhaustive_matcher: { '--TwoViewGeometry.random_seed': '0' },
  mapper: { '--Mapper.random_seed': '0', '--Mapper.num_threads': '1' },
}

/** What a COLMAP's help says about the options the stages pass. */
export interface ColmapOptions {
  /** Repeatability controls supported by this binary, used only for joint solves. */
  jointControls?: Partial<Record<ColmapCommand, string[]>>
  /** The version the help names, when it names one. */
  version: string | null
  /** The names to pass. COLMAP 3.13's where the help did not say. */
  spelling: ColmapSpelling
  /** Per command whose help was read: the options the stages pass that it does not list. Absent when there are none. */
  missing: Partial<Record<ColmapCommand, string[]>>
  /** Per command whose help could not be read: why. */
  unreadable: Partial<Record<ColmapCommand, string>>
}

/** Turns each command's help into the answer: the spelling, and what is missing or could not be read. Pure. */
export function assessColmapHelp(answers: Readonly<Record<ColmapCommand, HelpAnswer>>): ColmapOptions {
  const helps: Partial<Record<ColmapCommand, ColmapHelp>> = {}
  const unreadable: Partial<Record<ColmapCommand, string>> = {}
  for (const command of COMMANDS) {
    const answer = answers[command]
    if ('problem' in answer) {
      unreadable[command] = answer.problem
      continue
    }
    const help = parseColmapHelp(answer.text)
    // A binary that prints no option list at all is not saying its options are missing: it is not saying anything.
    if (help.options.size === 0) unreadable[command] = `\`${command} -h\` printed no option list (exit ${answer.code})`
    else helps[command] = help
  }

  const missing: Partial<Record<ColmapCommand, string[]>> = {}
  for (const [command, help] of Object.entries(helps) as Array<[ColmapCommand, ColmapHelp]>) {
    const absent = STAGE_OPTIONS[command].filter((option) => !help.options.has(option))
    if (absent.length > 0) missing[command] = absent
  }

  let maxImageSizeOption = COLMAP_3_13_SPELLING.maxImageSizeOption
  const extractor = helps.feature_extractor
  if (extractor) {
    const listed = MAX_IMAGE_SIZE_OPTIONS.find((option) => extractor.options.has(option))
    if (listed) maxImageSizeOption = listed
    else missing.feature_extractor = [...(missing.feature_extractor ?? []), MAX_IMAGE_SIZE_OPTIONS.join(' or ')]
  }
  // The binary's own default names SIFT brute force in both releases measured: 3.13's only value is `SIFT`, and 4.1.1's
  // default is `SIFT_BRUTEFORCE`. A build whose default is another matcher is taken to spell it the way the release its
  // image-size option comes from does.
  const declared = helps.exhaustive_matcher?.options.get('--FeatureMatching.type') ??
    helps.matches_importer?.options.get('--FeatureMatching.type') ?? null
  const siftMatcherType: ColmapSpelling['siftMatcherType'] = declared === 'SIFT' || declared === 'SIFT_BRUTEFORCE'
    ? declared
    : maxImageSizeOption === '--FeatureExtraction.max_image_size'
    ? 'SIFT_BRUTEFORCE'
    : 'SIFT'

  const version = Object.values(helps).map((help) => help.version).find((v) => v !== null) ?? null
  const jointControls: NonNullable<ColmapOptions['jointControls']> = {}
  for (const command of COMMANDS) {
    const args = Object.entries(JOINT_CONTROLS[command] ?? {})
      .filter(([flag]) => helps[command]?.options.has(flag)).flat()
    if (args.length > 0) jointControls[command] = args
  }
  return { version, spelling: { maxImageSizeOption, siftMatcherType }, missing, unreadable, jointControls }
}

/** The 3.13 answer, with nothing missing: what a test's stand-in COLMAP is taken to be. */
export function assumedColmapOptions(): ColmapOptions {
  return { version: null, spelling: { ...COLMAP_3_13_SPELLING }, missing: {}, unreadable: {} }
}

// ─── Once per binary ─────────────────────────────────────────────────────────

/** How long one `<command> -h` may take. COLMAP 4.1.1 answered six of them in about 2 s on a loaded Mac: this is a hang, not a slow answer. Untuned. */
const HELP_PROBE_MS = 30_000

/** Runs `<bin> <command> -h`: the seam the tests replace. */
export type HelpReader = (bin: string, command: ColmapCommand) => Promise<HelpAnswer>

const decoder = new TextDecoder()

/** Both streams, because COLMAP 4.1.1 prints its help on stderr and an older build may print it on stdout. */
async function runHelp(bin: string, command: ColmapCommand, timeoutMs: number): Promise<HelpAnswer> {
  try {
    const out = await runWithDeadline(bin, { args: [command, '-h'], stdout: 'piped', stderr: 'piped' }, timeoutMs)
    if (out.timeoutReason) return { problem: `\`${command} -h\` ${out.timeoutReason}` }
    return { text: `${decoder.decode(out.stdout)}\n${decoder.decode(out.stderr)}`, code: out.code }
  } catch (error) {
    return { problem: `\`${command} -h\` could not be started (${error instanceof Error ? error.message : String(error)})` }
  }
}

/** What a binary is, for the cache: the file its path resolves to, with its size and modification time. Null when it cannot be read. */
async function stampOf(bin: string): Promise<string | null> {
  try {
    const real = await fs.realpath(bin)
    const stat = await fs.stat(real)
    return `${real}\n${stat.size}\n${stat.mtimeMs}`
  } catch {
    return null
  }
}

const read = new Map<string, { stamp: string; options: Promise<ColmapOptions> }>()

/** Every command's help, read at once, and what it says. */
async function readAll(bin: string, readHelp: HelpReader): Promise<ColmapOptions> {
  const answers = await Promise.all(COMMANDS.map(async (command) => [command, await readHelp(bin, command)] as const))
  return assessColmapHelp(Object.fromEntries(answers) as Record<ColmapCommand, HelpAnswer>)
}

/**
 * What the COLMAP at `bin` (a path, as `locateColmapBin` gives it) says about the options the stages pass. Its six
 * commands' help is read at once, and the answer is kept for as long as the binary is the same file. An answer with a
 * help that could not be read is not kept: a hang under load is a moment, not a property of the binary. Nor is one a
 * replaced reader (`_readHelp`) gave, which is a test's.
 */
export async function readColmapOptions(
  bin: string,
  opts: { timeoutMs?: number; _readHelp?: HelpReader } = {},
): Promise<ColmapOptions> {
  if (opts._readHelp) return await readAll(bin, opts._readHelp)
  const stamp = await stampOf(bin)
  const kept = stamp === null ? undefined : read.get(bin)
  if (kept && kept.stamp === stamp) return await kept.options
  const options = readAll(bin, (b, command) => runHelp(b, command, opts.timeoutMs ?? HELP_PROBE_MS))
  if (stamp !== null) read.set(bin, { stamp, options })
  const answer = await options
  if (Object.keys(answer.unreadable).length > 0 && read.get(bin)?.options === options) read.delete(bin)
  return answer
}

/** The answer already read for `bin`, when its file has not changed since, without running anything. */
export async function keptColmapOptions(bin: string): Promise<ColmapOptions | null> {
  const kept = read.get(bin)
  if (!kept || kept.stamp !== (await stampOf(bin))) return null
  return await kept.options
}

/** Forgets every answer. For tests. */
export function forgetColmapOptions(): void {
  read.clear()
}

/**
 * The options a runner works with: a replaced spawn is a test's stand-in COLMAP, which is taken to be 3.13 unless the test
 * gives help to read (`_colmapHelp`); otherwise the binary's own help, read once.
 */
export async function colmapOptionsFor(
  bin: string,
  seams: { _spawn?: unknown; _colmapHelp?: HelpReader },
): Promise<ColmapOptions> {
  if (seams._colmapHelp) return await readAll(bin, seams._colmapHelp)
  if (seams._spawn) return assumedColmapOptions()
  return await readColmapOptions(bin)
}

// ─── Saying so ───────────────────────────────────────────────────────────────

/** What to do about a COLMAP whose options do not suit the stages. */
export const COLMAP_OPTIONS_REMEDIATION =
  'Install COLMAP 3.13 or 4.x (docs/operations/COLMAP_SETUP.md; Ubuntu\'s apt gives 3.12, which lacks options the stages pass), ' +
  'or set COLMAP_BIN to one.'

/**
 * Why a stage that runs `commands` cannot use this COLMAP, in the words a runner's skip and GET /capabilities give, or
 * null when it can. The words name options and commands, never a path: the place-register result is stored in the world.
 */
export function colmapOptionsProblem(
  options: ColmapOptions,
  commands: readonly ColmapCommand[],
): { skippedReason: string; remediation: string } | null {
  const missing = commands.flatMap((command) => (options.missing[command] ?? []).map((option) => `${command} ${option}`))
  if (missing.length > 0) {
    return {
      skippedReason: `${options.version ? `COLMAP ${options.version}` : 'This COLMAP'} does not take ` +
        `${missing.length === 1 ? 'an option' : 'options'} the stage passes: ${missing.join(', ')}`,
      remediation: COLMAP_OPTIONS_REMEDIATION,
    }
  }
  const unreadable = commands.flatMap((command) => (options.unreadable[command] ? [options.unreadable[command]] : []))
  if (unreadable.length > 0) {
    return {
      skippedReason: `could not read which options COLMAP takes: ${unreadable.join('; ')}`,
      remediation: 'Check that `colmap feature_extractor -h` lists its options in a shell, or set COLMAP_BIN to a COLMAP 3.13 or 4.x binary.',
    }
  }
  return null
}

/**
 * `params` as this COLMAP spells them. The matcher type is set in place, so a manifest that records `params` records the
 * name that was run, as it records the binary. The answer is the parameters the builders read: `params` with the name
 * of the longest image edge added, for `featureExtractorArgs`.
 */
export function spellParams<P extends { matcherType: string }>(
  params: P,
  spelling: ColmapSpelling,
): P & { maxImageSizeOption: ColmapSpelling['maxImageSizeOption'] } {
  params.matcherType = matcherTypeFor(spelling, params.matcherType)
  return { ...params, maxImageSizeOption: spelling.maxImageSizeOption }
}
