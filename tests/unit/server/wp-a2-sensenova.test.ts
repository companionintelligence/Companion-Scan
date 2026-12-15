/**
 * WP-A2 (F32): SenseNova's bash is found the way a shell finds it, through PATH,
 * and a missing one is named in the skip reason. A run past its budget is
 * stopped and reported as an error. The launcher here is a stand-in that records
 * its arguments, so no SenseNova checkout or model is needed.
 *
 * The first timeout test's stand-in launcher is `exec sleep 30`, so the kill
 * reaches the process that is actually running. The real launcher is a bash
 * script that runs python as a child. The launcher runs under
 * server/exit_with_parent.ts, in a process group that supervisor leads
 * (server/subprocess.ts), so SIGKILL takes that child too: the timeout test after
 * it shows it with a launcher that runs `sleep` as a child and waits for it.
 *
 * Run: node --test tests/unit/server/wp-a2-sensenova.test.ts
 */
import { assert } from './assert.ts'
import { assertEquals } from './assert.ts'
import { assertStringIncludes } from './assert.ts'
import { runSenseNovaVision } from '../../../server/sensenova_vision.ts'
import { whichPath } from '../../../server/exec_probe.ts'
import { gone, isRunning, reportingInterpreter } from './fake_worker.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'

const hasBash = (await whichPath('bash')) !== null

/** A launcher that writes its own arguments, one per line, next to itself. */
const RECORDING_LAUNCHER = `#!/bin/sh
out="$(dirname "$0")/args.txt"
: > "$out"
for a in "$@"; do printf '%s\\n' "$a" >> "$out"; done
exit 0
`

/**
 * A launcher that never finishes on its own. `exec` replaces the shell with sleep,
 * so the kill reaches the process that is running.
 */
const HANGING_LAUNCHER = `#!/bin/sh
exec sleep 30
`

/**
 * A launcher that runs its work as a child, as the real one runs python: it
 * writes the child's pid next to itself and waits for it.
 */
const LAUNCHER_WITH_CHILD = `#!/bin/sh
sleep 30 &
echo $! > "$(dirname "$0")/child.pid"
wait
`

async function makeFixture(
  root: string,
  launcher: string,
): Promise<{ repo: string; sessionDir: string; outputDir: string; modelPath: string }> {
  const repo = `${root}/repo`
  await fs.mkdir(`${repo}/scripts`, { recursive: true })
  await fs.writeFile(`${repo}/scripts/run_sensenova_vision.sh`, launcher)
  const sessionDir = `${root}/sess-sensenova-0001`
  await fs.mkdir(sessionDir, { recursive: true })
  await fs.writeFile(`${sessionDir}/kf-00000.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
  // The model path must name something: one that names nothing is a skip (wp-runners-skips.test.ts).
  const modelPath = `${root}/models/sensenova-test`
  await fs.mkdir(modelPath, { recursive: true })
  return { repo, sessionDir, outputDir: `${root}/out`, modelPath }
}

test('SenseNova: a bare "bash" resolves through PATH, so the launcher actually runs', { skip: !hasBash }, async () => {
    const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
    try {
      const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, RECORDING_LAUNCHER)
      const result = await runSenseNovaVision({
        sessionDir,
        outputDir,
        task: 'recon3d',
        repoDir: repo,
        modelPath,
        bashBin: 'bash',
      })

      assertEquals(result.status, 'error', 'the recording launcher writes no prediction')
      assert(result.error?.includes('produced no valid') === true, result.error ?? result.remediation)
      const recorded = (await fs.readFile(`${repo}/scripts/args.txt`, 'utf8')).split('\n')
      assert(recorded.includes('inference'))
      assert(recorded.includes('recon3d'))
      assert(recorded.includes('--model_path'))
      assert(recorded.includes(modelPath))
    } finally {
      await fs.rm(root, { recursive: true })
    }
  })

test('SenseNova: a bare bash name that is not on PATH is skipped, and the skip names it', async () => {
  const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
  try {
    const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, RECORDING_LAUNCHER)
    const result = await runSenseNovaVision({
      sessionDir,
      outputDir,
      task: 'recon3d',
      repoDir: repo,
      modelPath,
      bashBin: 'wp-a2-no-such-shell',
    })

    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.remediation ?? '', 'wp-a2-no-such-shell')
    assertStringIncludes(result.remediation ?? '', 'PATH')
  } finally {
    await fs.rm(root, { recursive: true })
  }
})

test('SenseNova: an absolute bash path that does not exist is skipped, and the skip names that path', async () => {
  const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
  try {
    const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, RECORDING_LAUNCHER)
    const missing = `${root}/no-such-dir/bash`
    const result = await runSenseNovaVision({
      sessionDir,
      outputDir,
      task: 'recon3d',
      repoDir: repo,
      modelPath,
      bashBin: missing,
    })

    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.remediation ?? '', missing)
    // SENSENOVA_BASH already holds a full path, so the fix must not send the operator to PATH.
    assert(!(result.remediation ?? '').includes('on PATH'), 'the remediation asks for a full path that is already set')
  } finally {
    await fs.rm(root, { recursive: true })
  }
})

test('SenseNova: a run past SENSENOVA_TIMEOUT_MS is killed and reported as an error', { skip: !hasBash }, async () => {
    const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
    const previous = process.env.SENSENOVA_TIMEOUT_MS
    try {
      process.env.SENSENOVA_TIMEOUT_MS = '300'
      const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, HANGING_LAUNCHER)
      const started = performance.now()
      const result = await runSenseNovaVision({
        sessionDir,
        outputDir,
        task: 'recon3d',
        repoDir: repo,
        modelPath,
        bashBin: 'bash',
      })
      const took = performance.now() - started

      assertEquals(result.status, 'error')
      assertStringIncludes(result.error ?? '', 'timed out after 300 ms and was stopped')
      assert(took < 10_000, `took ${took}ms, so the launcher was not stopped`)
    } finally {
      if (previous === undefined) delete process.env.SENSENOVA_TIMEOUT_MS
      else process.env.SENSENOVA_TIMEOUT_MS = previous
      await fs.rm(root, { recursive: true })
    }
  })

test('SenseNova: a run past its budget is stopped with the child its launcher started', { skip: !hasBash || process.platform === 'win32' }, async () => {
  const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
  const previous = process.env.SENSENOVA_TIMEOUT_MS
  let child = 0
  try {
    // Leave time for the supervisor to start bash on a busy test host.
    process.env.SENSENOVA_TIMEOUT_MS = '2000'
    const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, LAUNCHER_WITH_CHILD)
    const result = await runSenseNovaVision({ sessionDir, outputDir, task: 'recon3d', repoDir: repo, modelPath, bashBin: 'bash' })

    assertEquals(result.status, 'error')
    assertStringIncludes(result.error ?? '', 'timed out after 2 s and was stopped')
    child = Number((await fs.readFile(`${repo}/scripts/child.pid`, 'utf8')).trim())
    assert(Number.isSafeInteger(child) && child > 0, 'the launcher wrote its child\'s pid')
    assert(await gone(child), `the launcher's child ${child} outlived the kill`)
  } finally {
    if (child > 0 && isRunning(child)) process.kill(child, 'SIGKILL')
    if (previous === undefined) delete process.env.SENSENOVA_TIMEOUT_MS
    else process.env.SENSENOVA_TIMEOUT_MS = previous
    await fs.rm(root, { recursive: true })
  }
})

test('SenseNova: the launcher runs under server/exit_with_parent.ts, which leads its process group', { skip: process.platform === 'win32' }, async () => {
  // So the supervisor stops the launcher and its python when the server is killed outright, as the launcher does not
  // watch its stdin as this repo's workers do (that stop is tests/unit/server/process_groups.test.ts).
  const root = await makeTempDir({ prefix: 'wp-a2-sensenova-' })
  try {
    const { repo, sessionDir, outputDir, modelPath } = await makeFixture(root, RECORDING_LAUNCHER)
    const bash = await reportingInterpreter(root)
    const result = await runSenseNovaVision({ sessionDir, outputDir, task: 'recon3d', repoDir: repo, modelPath, bashBin: bash.bin })

    assertEquals(result.status, 'error', 'the stand-in exits 1')
    const started = await bash.report()
    assertEquals(started.pgid, started.ppid, 'the launcher\'s parent leads its process group')
    assertStringIncludes(started.parent, `server/exit_with_parent.ts sensenova ${bash.bin} ${repo}/scripts/run_sensenova_vision.sh inference recon3d`)
  } finally {
    await fs.rm(root, { recursive: true })
  }
})
