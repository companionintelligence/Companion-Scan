/**
 * Which options the installed COLMAP takes (server/colmap/colmap_options.ts).
 *
 * The 4.1.1 help is what Homebrew's COLMAP 4.1.1 printed on a Mac on 2026-12-02 (tests/fixtures/colmap-help). On that
 * build every COLMAP stage stopped on its first step: it has no `--SiftExtraction.max_image_size`, and it rejects
 * `--FeatureMatching.type SIFT`. The 3.13 help is built from the names the code documents for 3.13.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { colmap313Help, colmap411Help, helpListing, helpReader } from './colmap_help_fixtures.ts'

import {
  assessColmapHelp,
  type ColmapCommand,
  colmapOptionsProblem,
  COLMAP_3_13_SPELLING,
  forgetColmapOptions,
  type HelpAnswer,
  keptColmapOptions,
  matcherTypeFor,
  parseColmapHelp,
  readColmapOptions,
  STAGE_COMMANDS,
  STAGE_OPTIONS,
} from '../../../server/colmap/colmap_options.ts'
import {
  exhaustiveMatcherArgs,
  featureExtractorArgs,
  growMapperArgs,
  mapperArgs,
  matchesImporterArgs,
} from '../../../server/colmap/colmap_poses.ts'
import { jointReaderArgs, type SessionCameraPrior } from '../../../server/colmap/colmap_sessions.ts'
import { probeCapabilities } from '../../../server/capabilities.ts'
import { bundleAdjusterArgs, pointTriangulatorArgs } from '../../../server/colmap/pose_refine.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const COMMANDS = Object.keys(STAGE_OPTIONS) as ColmapCommand[]

function answersFrom(help: (command: ColmapCommand) => string): Record<ColmapCommand, HelpAnswer> {
  return Object.fromEntries(COMMANDS.map((command) => [command, { text: help(command), code: 0 }])) as Record<ColmapCommand, HelpAnswer>
}

// ─── Reading a help ──────────────────────────────────────────────────────────

test('parseColmapHelp reads each option, its default and the version from COLMAP 4.1.1\'s own help', () => {
  const help = parseColmapHelp(colmap411Help('exhaustive_matcher'))
  assertEquals(help.version, '4.1.1')
  assertEquals(help.options.get('--FeatureMatching.type'), 'SIFT_BRUTEFORCE')
  assertEquals(help.options.get('--database_path'), null, 'an option with no default')
  // The log lines before the list are not options, and neither is `-h [ --help ]`.
  assert(![...help.options.keys()].some((name) => !name.startsWith('--')))
})

// ─── What the stages pass ────────────────────────────────────────────────────

test('STAGE_OPTIONS holds every option the command builders pass', () => {
  const prior: SessionCameraPrior = {
    sessionId: 'sess-a',
    width: 640,
    height: 480,
    params: [500, 320, 240, 0],
    source: 'keyframe-fov',
    fovFrames: 3,
    focalSpreadPx: 0,
    ignored: { placeholder: 0, implausible: 0 },
  }
  const params = { featureType: 'SIFT', matcherType: 'SIFT', maxImageSize: 1600 }
  const lines = [
    featureExtractorArgs(params, 'db', 'images', ['--ImageReader.single_camera', '1', '--ImageReader.camera_params', '1,2,3,4']),
    featureExtractorArgs(params, 'db', 'images', jointReaderArgs('list.txt', prior), 'PINHOLE'),
    exhaustiveMatcherArgs(params, 'db'),
    matchesImporterArgs(params, 'db', 'pairs.txt'),
    mapperArgs('db', 'images', 'out'),
    growMapperArgs('db', 'images', 'in', 'out'),
    // The registration into a kept reference (registerToReference, colmap_reference.ts) adds this to the grow pass.
    [...growMapperArgs('db', 'images', 'in', 'out'), '--Mapper.fix_existing_frames', '1'],
    pointTriangulatorArgs('db', 'images', 'in', 'out', { loose: true }),
    pointTriangulatorArgs('db', 'images', 'in', 'out', { loose: false }),
    bundleAdjusterArgs('in', 'out', { refineFocal: true }),
  ]
  for (const line of lines) {
    const command = line[0] as ColmapCommand
    assert(command in STAGE_OPTIONS, `${command} is a command the stages run`)
    for (const option of line.filter((word) => word.startsWith('--'))) {
      if (option === COLMAP_3_13_SPELLING.maxImageSizeOption) continue
      assert(STAGE_OPTIONS[command].includes(option), `${command} ${option} is passed but not in STAGE_OPTIONS`)
    }
  }
})

test('every option the stages pass is in COLMAP 4.1.1\'s help, but the longest image edge', () => {
  for (const command of COMMANDS) {
    const listed = parseColmapHelp(colmap411Help(command)).options
    for (const option of STAGE_OPTIONS[command]) assert(listed.has(option), `COLMAP 4.1.1 ${command} lists ${option}`)
  }
  const extractor = parseColmapHelp(colmap411Help('feature_extractor')).options
  assert(extractor.has('--FeatureExtraction.max_image_size'))
  assert(!extractor.has('--SiftExtraction.max_image_size'), 'the option every stage passed before, and the reason they all failed')
})

// ─── The spelling ────────────────────────────────────────────────────────────

test('COLMAP 4.1.1 is spelt the 4.x way, with nothing missing', () => {
  const options = assessColmapHelp(answersFrom(colmap411Help))
  assertEquals(options.version, '4.1.1')
  assertEquals(options.spelling, { maxImageSizeOption: '--FeatureExtraction.max_image_size', siftMatcherType: 'SIFT_BRUTEFORCE' })
  assertEquals([options.missing, options.unreadable], [{}, {}])
  for (const commands of Object.values(STAGE_COMMANDS)) assertEquals(colmapOptionsProblem(options, commands), null)
})

test('COLMAP 3.13 is spelt the 3.13 way, with nothing missing', () => {
  const options = assessColmapHelp(answersFrom(colmap313Help))
  assertEquals(options.spelling, COLMAP_3_13_SPELLING)
  assertEquals([options.missing, options.unreadable], [{}, {}])
})

test('SIFT brute force is passed under the name the binary uses; any other matcher as the operator wrote it', () => {
  const four = assessColmapHelp(answersFrom(colmap411Help)).spelling
  assertEquals(matcherTypeFor(four, 'SIFT'), 'SIFT_BRUTEFORCE')
  assertEquals(matcherTypeFor(four, 'SIFT_BRUTEFORCE'), 'SIFT_BRUTEFORCE')
  assertEquals(matcherTypeFor(four, 'SIFT_LIGHTGLUE'), 'SIFT_LIGHTGLUE')
  assertEquals(matcherTypeFor(COLMAP_3_13_SPELLING, 'SIFT_BRUTEFORCE'), 'SIFT')
})

test('a matcher default that names neither spelling follows the release the image-size option comes from', () => {
  const help = (command: ColmapCommand) =>
    command === 'exhaustive_matcher' || command === 'matches_importer'
      ? colmap411Help(command).replace('(=SIFT_BRUTEFORCE)', '(=SIFT_LIGHTGLUE)')
      : colmap411Help(command)
  assertEquals(assessColmapHelp(answersFrom(help)).spelling.siftMatcherType, 'SIFT_BRUTEFORCE')
})

// ─── A COLMAP the stages cannot use ──────────────────────────────────────────

test('a COLMAP without the stages\' option names (3.12) is refused per stage, naming each option', () => {
  // 3.12 has neither FeatureExtraction.* nor FeatureMatching.*: its extractor and matchers lack the generic options.
  const help = (command: ColmapCommand) => {
    const kept = STAGE_OPTIONS[command].filter((option) => !/^--Feature(Extraction|Matching)\./.test(option))
    return helpListing(command === 'feature_extractor' ? [...kept, '--SiftExtraction.max_image_size'] : kept)
  }
  const options = assessColmapHelp(answersFrom(help))
  assertEquals(options.missing.feature_extractor, ['--FeatureExtraction.type', '--FeatureExtraction.use_gpu'])
  assertEquals(options.missing.exhaustive_matcher, ['--FeatureMatching.type', '--FeatureMatching.use_gpu'])
  assertEquals(options.missing.point_triangulator, undefined)
  const problem = colmapOptionsProblem(options, STAGE_COMMANDS['colmap-poses'])!
  assertStringIncludes(problem.skippedReason, 'feature_extractor --FeatureExtraction.type')
  assertStringIncludes(problem.skippedReason, 'exhaustive_matcher --FeatureMatching.use_gpu')
  assertStringIncludes(problem.remediation, 'COLMAP 3.13 or 4.x')
})

test('a stage is held back only by the commands it runs', () => {
  const help = (command: ColmapCommand) =>
    command === 'bundle_adjuster'
      ? helpListing(STAGE_OPTIONS.bundle_adjuster.filter((option) => option !== '--BundleAdjustment.refine_extra_params'))
      : colmap411Help(command)
  const options = assessColmapHelp(answersFrom(help))
  assertEquals(colmapOptionsProblem(options, STAGE_COMMANDS['colmap-poses']), null)
  const refine = colmapOptionsProblem(options, STAGE_COMMANDS['pose-refine'])!
  assertEquals(refine.skippedReason, 'COLMAP 4.1.1 does not take an option the stage passes: bundle_adjuster --BundleAdjustment.refine_extra_params')
})

test('a feature extractor with neither image-size option is missing it, under both names', () => {
  const help = (command: ColmapCommand) => (command === 'feature_extractor' ? helpListing(STAGE_OPTIONS.feature_extractor) : colmap411Help(command))
  const options = assessColmapHelp(answersFrom(help))
  assertEquals(options.missing.feature_extractor, ['--FeatureExtraction.max_image_size or --SiftExtraction.max_image_size'])
})

test('a help that lists nothing, or cannot be read, is no answer, and the stage waits for one', () => {
  const answers = answersFrom(colmap411Help)
  answers.mapper = { text: 'Segmentation fault\n', code: 139 }
  answers.feature_extractor = { problem: '`feature_extractor -h` timed out after 30 s' }
  const options = assessColmapHelp(answers)
  assertEquals(options.unreadable, {
    mapper: '`mapper -h` printed no option list (exit 139)',
    feature_extractor: '`feature_extractor -h` timed out after 30 s',
  })
  const problem = colmapOptionsProblem(options, STAGE_COMMANDS['colmap-poses'])!
  assertStringIncludes(problem.skippedReason, 'could not read which options COLMAP takes')
  assertStringIncludes(problem.skippedReason, 'timed out')
  assertEquals(colmapOptionsProblem(options, ['exhaustive_matcher', 'bundle_adjuster']), null)
})

// ─── Once per binary ─────────────────────────────────────────────────────────

/** For the tests that run a stand-in COLMAP. */
const needsSh = { skip: process.platform === 'win32' && 'the stand-in COLMAP is a sh script' }

/** An executable that prints `help` for every `<command> -h` and counts its runs in `count`. */
async function helpScript(dir: string, name: string, helpDir: string): Promise<string> {
  const path = `${dir}/${name}`
  await fs.writeFile(
    path,
    `#!/bin/sh\necho run >> '${dir}/count'\ncat '${helpDir}/'"$1"'.txt' >&2\n`,
    { mode: 0o755 },
  )
  return path
}

test('a binary\'s help is read once, and again when the binary changes', needsSh, async () => {
  forgetColmapOptions()
  const dir = await makeTempDir({ prefix: 'colmap-options-' })
  try {
    const helpDir = new URL('../../fixtures/colmap-help/4.1.1', import.meta.url).pathname
    const bin = await helpScript(dir, 'colmap', helpDir)
    const runs = async () => (await fs.readFile(`${dir}/count`, 'utf8')).trim().split('\n').length

    assertEquals(await keptColmapOptions(bin), null, 'nothing is kept before it is read')
    const first = await readColmapOptions(bin)
    assertEquals(first.spelling.maxImageSizeOption, '--FeatureExtraction.max_image_size')
    assertEquals(await runs(), COMMANDS.length, 'one `-h` per command')
    assertEquals(await readColmapOptions(bin), first)
    assertEquals(await runs(), COMMANDS.length, 'the second answer is the kept one')
    assertEquals(await keptColmapOptions(bin), first)

    // Upgraded in place: the same path, another file.
    await fs.appendFile(bin, '# upgraded\n')
    assertEquals(await keptColmapOptions(bin), null, 'a changed binary has no kept answer')
    await readColmapOptions(bin)
    assertEquals(await runs(), 2 * COMMANDS.length)
  } finally {
    forgetColmapOptions()
    await fs.rm(dir, { recursive: true })
  }
})

test('GET /capabilities with versions off judges the COLMAP stages on the help already read for the binary, until it changes', needsSh, async () => {
  // The cheap mode (`?versions=0`) runs nothing, so it reads no help: docs/operations/PLATFORM_SUPPORT.md says what that
  // costs. Here with a real file, because the kept answer is keyed on the file's size and time.
  forgetColmapOptions()
  const dir = await makeTempDir({ prefix: 'colmap-options-' })
  try {
    // A COLMAP that takes none of the options the stages pass, as 3.12 lacks some of them.
    const helpDir = `${dir}/help`
    await fs.mkdir(helpDir)
    for (const command of COMMANDS) await fs.writeFile(`${helpDir}/${command}.txt`, helpListing(['--database_path']))
    const bin = await helpScript(dir, 'colmap', helpDir)
    const solve = async () => {
      const report = await probeCapabilities({
        platform: 'linux',
        arch: 'x86_64',
        nodeVersion: '0.0.0-test',
        home: '/home/t',
        env: () => undefined,
        versions: false,
        _isRunnable: (p) => Promise.resolve(p === bin),
        _isDir: () => Promise.resolve(false),
        _isFile: (p) => Promise.resolve(p === bin),
        _listDir: () => Promise.resolve([]),
        _whichPath: (name) => Promise.resolve(name === 'colmap' ? bin : null),
        _run: () => Promise.resolve(null),
      })
      return report.pipelines.find((p) => p.id === 'colmap-poses')!.status
    }

    assertEquals(await solve(), 'ready', 'nothing read yet: judged on the binary being found')
    await readColmapOptions(bin) // as a COLMAP job reads it before its first step (colmapOptionsFor)
    assertEquals(await solve(), 'blocked', 'the help a job read is the one judged on')
    await fs.appendFile(bin, '# upgraded\n')
    assertEquals(await solve(), 'ready', 'a changed binary has no kept answer')
  } finally {
    forgetColmapOptions()
    await fs.rm(dir, { recursive: true })
  }
})

test('an answer whose help could not be read is not kept: the next run asks again', needsSh, async () => {
  forgetColmapOptions()
  const dir = await makeTempDir({ prefix: 'colmap-options-' })
  try {
    const bin = `${dir}/colmap`
    await fs.writeFile(bin, `#!/bin/sh\necho run >> '${dir}/count'\nexec sleep 5\n`, { mode: 0o755 })
    const slow = await readColmapOptions(bin, { timeoutMs: 200 })
    assertStringIncludes(slow.unreadable.feature_extractor ?? '', 'timed out')
    assertEquals(await keptColmapOptions(bin), null)
  } finally {
    forgetColmapOptions()
    await fs.rm(dir, { recursive: true })
  }
})

test('a replaced reader is asked every time and nothing it says is kept', async () => {
  forgetColmapOptions()
  let asked = 0
  const reader = helpReader((command) => {
    asked++
    return colmap411Help(command)
  })
  await readColmapOptions(process.execPath, { _readHelp: reader })
  await readColmapOptions(process.execPath, { _readHelp: reader })
  assertEquals(asked, 2 * COMMANDS.length)
  assertEquals(await keptColmapOptions(process.execPath), null)
})
