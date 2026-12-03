/**
 * COLMAP's own help, for the tests of server/colmap/colmap_options.ts and of the runners that read it.
 *
 * 4.1.1's is real: tests/fixtures/colmap-help/4.1.1 holds what Homebrew's COLMAP 4.1.1 printed on a Mac on 2026-12-02.
 * 3.13's is made here from the names the code documents for 3.13 (`STAGE_OPTIONS`, and the 3.13 spelling of the two that
 * differ), because no 3.13 binary was at hand to capture. The stand-in COLMAP executables (fake_colmap_cli.ts,
 * fake_refine_cli.ts) answer `-h` with it.
 *
 * Not a test file: `npm run test:server` runs only `*.test.ts`.
 */
import { type ColmapCommand, COLMAP_3_13_SPELLING, type HelpReader, STAGE_OPTIONS } from '../../../server/colmap/colmap_options.ts'
import * as fs from 'node:fs'

/** What COLMAP 4.1.1 printed for `<command> -h`, both streams. */
export function colmap411Help(command: ColmapCommand): string {
  return fs.readFileSync(new URL(`../../fixtures/colmap-help/4.1.1/${command}.txt`, import.meta.url), 'utf8')
}

/** A help in Boost's form, the one COLMAP prints: one indented line per option, with its default when it has one. */
export function helpListing(options: ReadonlyArray<string | readonly [string, string]>): string {
  const lines = options.map((option) => (typeof option === 'string' ? `  ${option} arg` : `  ${option[0]} arg (=${option[1]})`))
  return ['  -h [ --help ]', '  --project_path arg', ...lines].join('\n') + '\n'
}

/** A COLMAP 3.13 help, from the names the code documents: every option the stages pass, spelt as 3.13 spells them. */
export function colmap313Help(command: ColmapCommand): string {
  const options: Array<string | readonly [string, string]> = STAGE_OPTIONS[command].map((option) =>
    option === '--FeatureMatching.type' ? [option, COLMAP_3_13_SPELLING.siftMatcherType] as const : option
  )
  if (command === 'feature_extractor') options.push(COLMAP_3_13_SPELLING.maxImageSizeOption)
  return helpListing(options)
}

/** A reader that answers every command from `help`, as a COLMAP that printed it and exited 0. */
export function helpReader(help: (command: ColmapCommand) => string): HelpReader {
  return (_bin, command) => Promise.resolve({ text: help(command), code: 0 })
}

/**
 * Answers `<command> -h` (or `--help`) for a stand-in COLMAP executable, as COLMAP 3.13 would: true once the help is
 * written, when the process should exit. Waits for the write, because a pipe's write is not done when it returns.
 */
export async function answerHelp(args: readonly string[]): Promise<boolean> {
  if (args.length !== 2 || (args[1] !== '-h' && args[1] !== '--help') || !(args[0]! in STAGE_OPTIONS)) return false
  await new Promise<void>((resolve) => process.stdout.write(colmap313Help(args[0] as ColmapCommand), () => resolve()))
  return true
}
