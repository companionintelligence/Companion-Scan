/**
 * A panoptic-scan request does not choose the model the server downloads and loads.
 *
 * The worker hands its --model to `from_pretrained`, which fetches any Hugging Face repo it is named and loads it. That
 * is the operator's choice (PANOPTIC_MODEL, else the default checkpoint), so a `model` in a job's payload is not read.
 * Nothing in the web app or the phone flows sends one. A failed run's stderr tail, which names the venv, the worker
 * checkout and the model cache, reaches the job's error with those folders cut to file names: commitWorldJob in
 * server/main.ts does that for every failed job (FN-118), and this pins it for the panoptic worker's tail.
 *
 *   node --test tests/unit/server/panoptic_model_request.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { dedupeKeyFor } from '../../../server/world/job_request.ts'
import { emptyGlb } from './georef_server_support.ts'
import { defaultWorldTokens, type RunningServer, startServer, waitForJob } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const SCAN = '1700000000004_panoptic.glb'
const SESSION = 'sess-panoptic-model-0001'
const OPERATOR_MODEL = 'operator/configured-panoptic'
const REQUESTED_MODEL = 'anyone/any-repo'

/**
 * A stand-in for the panoptic venv's python: it writes its arguments to `argvFile`, one a line, then fails the way a
 * model load does, with a traceback naming the worker it was given, its own venv and a model cache under `root`.
 */
function failingInterpreter(root: string, argvFile: string): string {
  const cache = `${root}/hf-cache/hub/models--anyone--any-repo/snapshots/0123abc`
  return [
    '#!/bin/sh',
    `for arg in "$@"; do printf '%s\\n' "$arg"; done > '${argvFile}'`,
    'venv=$(cd "$(dirname "$0")/.." && pwd)',
    'echo "device: cpu (CPU, fp32)" >&2',
    'echo "Traceback (most recent call last):" >&2',
    'echo "  File \\"$1\\", line 295, in main" >&2',
    'echo "    model = Mask2FormerForUniversalSegmentation.from_pretrained(args.model, torch_dtype=dtype)" >&2',
    'echo "  File \\"$venv/lib/python3.12/site-packages/transformers/modeling_utils.py\\", line 3000, in from_pretrained" >&2',
    `echo "OSError: Error no file named model.safetensors found in directory ${cache}." >&2`,
    'exit 1',
    '',
  ].join('\n')
}

/** A session with one keyframe and the scan made from it, left where the server finds them at boot. */
async function seedScan(dirs: { scansDir: string; sessionsDir: string }): Promise<void> {
  await fs.mkdir(`${dirs.sessionsDir}/${SESSION}`, { recursive: true })
  await fs.writeFile(`${dirs.sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION }))
  await fs.writeFile(`${dirs.sessionsDir}/${SESSION}/kf-00000.jpg`, 'x')
  await fs.writeFile(`${dirs.scansDir}/${SCAN}`, emptyGlb())
  await fs.writeFile(`${dirs.scansDir}/${SCAN.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: SESSION, name: 'Panoptic' }))
}

/** The seeded scan's id in the default world. */
async function seededScanId(server: RunningServer): Promise<string> {
  await defaultWorldTokens(server)
  const rows = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
  const scanId = rows.find((row) => row.filename === SCAN)?.scanId
  assert(scanId, `the seeded scan is a row: ${JSON.stringify(rows)}\n${server.log()}`)
  return scanId
}

test('panoptic-scan: a model named in the request is not the one the worker is given', {
  skip: process.platform === 'win32' && 'the stand-in Python is a sh script',
}, async () => {
  // The venv and the worker checkout, outside the server's data folders as an install has them.
  const tools = await makeTempDir({ prefix: 'panoptic-tools-' })
  const argvFile = `${tools}/worker-argv.txt`
  await fs.mkdir(`${tools}/panoptic-venv/bin`, { recursive: true })
  await fs.writeFile(`${tools}/panoptic-venv/bin/python`, failingInterpreter(tools, argvFile), { mode: 0o755 })
  await fs.mkdir(`${tools}/panoptic`, { recursive: true })
  await fs.writeFile(`${tools}/panoptic/panoptic_worker.py`, '')
  const server = await startServer(
    {
      PANOPTIC_PYTHON: `${tools}/panoptic-venv/bin/python`,
      PANOPTIC_DIR: `${tools}/panoptic`,
      PANOPTIC_MODEL: OPERATOR_MODEL,
    },
    seedScan,
  ).catch(async (error) => {
    await fs.rm(tools, { recursive: true }).catch(() => undefined)
    throw error
  })
  try {
    const scanId = await seededScanId(server)

    const queued = await server.post('/worlds/default/jobs', { type: 'panoptic-scan', scanId, payload: { model: REQUESTED_MODEL } })
    assertEquals(queued.status, 202, `${queued.text}\n${server.log()}`)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId)
    assertEquals(job.status, 'failed', `the stand-in exits 1: ${JSON.stringify(job)}\n${server.log()}`)

    const argv = (await fs.readFile(argvFile, 'utf8')).trimEnd().split('\n')
    assertEquals(argv[argv.indexOf('--model') + 1], OPERATOR_MODEL, `the worker gets the operator's model: ${argv.join(' ')}`)
    assertFalse(argv.includes(REQUESTED_MODEL), `the requested repo is nowhere on the command line: ${argv.join(' ')}`)

    // The stderr tail is kept, so the job still says what went wrong and in which file, but in no folder of the server.
    const error = job.error ?? ''
    assertStringIncludes(error, 'panoptic worker exited 1')
    assertStringIncludes(error, 'OSError: Error no file named model.safetensors found in directory 0123abc.')
    assertStringIncludes(error, 'File "modeling_utils.py", line 3000')
    assertStringIncludes(error, 'File "panoptic_worker.py", line 295')
    for (const root of [server.root, tools]) assertFalse(error.includes(root), `the error names no server folder: ${error}`)
    for (const folder of ['/panoptic-venv/', '/site-packages/', '/hf-cache/', '/panoptic/']) {
      assertFalse(error.includes(folder), `the error does not name ${folder}: ${error}`)
    }
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true }).catch(() => undefined)
  }
})

test('panoptic-scan: a skip names the interpreter it looked for by file name, not by its folder', async () => {
  // The harness points PANOPTIC_PYTHON at a file that is not there, so the run is a skip that names it.
  const server = await startServer({}, seedScan)
  try {
    const scanId = await seededScanId(server)
    const queued = await server.post('/worlds/default/jobs', { type: 'panoptic-scan', scanId })
    assertEquals(queued.status, 202, `${queued.text}\n${server.log()}`)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId)
    assertEquals(job.status, 'completed', `a missing interpreter is a skip: ${JSON.stringify(job)}\n${server.log()}`)
    const skip = job.artifacts?.find((artifact) => artifact.type === 'panoptic-skip')
    assertEquals(skip?.metadata?.['reason'], 'panoptic python not found or not executable: python', JSON.stringify(job))
    assertFalse(JSON.stringify(job).includes(server.root), `the job names no server folder: ${JSON.stringify(job)}`)
  } finally {
    await server.stop()
  }
})

test('panoptic-scan: requests that differ only in the model they name are one job', () => {
  const key = (payload?: Record<string, unknown>) => dedupeKeyFor({ type: 'panoptic-scan', scanId: 'scan-a', payload })
  // The runner reads no model from a request, so the model cannot make two requests different work.
  assertEquals(key({ model: REQUESTED_MODEL }), key())
  assertEquals(key({ model: 'small' }), key({ model: 'large' }))
  assertEquals(key({ model: REQUESTED_MODEL }), 'target:scan-a', 'and the key is the one a request with no payload has')
})
