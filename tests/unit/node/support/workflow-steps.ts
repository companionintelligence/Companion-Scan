/**
 * A workflow step's script, and running it the way the runner would, for the tests of the build and release workflows
 * (tests/unit/node/store_builds.test.ts, native_release.test.ts). No YAML parser is installed: the workflows are laid
 * out alike, a job's steps at six spaces and a step's keys at eight.
 *
 * Not a test file: it has no `.test.ts` name, so no runner collects it. The runner's `${{ }}` expressions are not
 * evaluated here: a test gives a step's environment as the runner would have filled it.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The script of the step named `name` in a job's text: its `run:` block without the indentation, or its one line. */
export function stepScript(job: string, name: string): string {
  const step = job.split(/^ {6}- /m).find((text) => text.startsWith(`name: ${name}\n`))
  assert.ok(step, `a step named "${name}"`)
  const block = step.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)?.[1]?.replace(/^ {10}/gm, '')
  const script = block ?? step.match(/^ {8}run: (?!\|)(.+)$/m)?.[1]
  assert.ok(script, `the step "${name}" runs a script`)
  return script
}

export interface StepRun {
  /** The exit status. */
  status: number | null
  /** What it printed, stdout then stderr. */
  log: string
  /** What it added to the run's summary. */
  summary: string
  /** What it set in $GITHUB_OUTPUT. */
  outputs: string
}

/**
 * Runs a step's script with `bash -e`, as a run step without a shell of its own is, in `cwd` (an empty folder of its
 * own unless given), with only PATH, the runner's three files and folders, and `env`. No start-up file of this
 * machine's is read: bash takes the socket Node gives a child as stdin for a remote shell's, and reads ~/.bashrc.
 */
export function runStep(script: string, { env = {}, cwd, shell = 'bash' }: { env?: Record<string, string>; cwd?: string; shell?: string } = {}): StepRun {
  const temp = mkdtempSync(join(tmpdir(), 'step-'))
  try {
    const summary = join(temp, 'summary')
    const outputs = join(temp, 'outputs')
    writeFileSync(summary, '')
    writeFileSync(outputs, '')
    const result = spawnSync(shell, ['--noprofile', '--norc', '-e', '-c', script], {
      cwd: cwd ?? temp,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '', RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs, ...env },
    })
    return { status: result.status, log: `${result.stdout}${result.stderr}`, summary: readFileSync(summary, 'utf8'), outputs: readFileSync(outputs, 'utf8') }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
