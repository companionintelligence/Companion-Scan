/**
 * Metadata sent with a scan that is longer than MAX_CHECKED_METADATA_CHARS (server/world/patch_validate.ts) is never given to
 * JSON.parse: not by the upload route, and not by the Place hook the route starts (queuePlaceRegisterOnJoin in
 * server/main.ts), which used to parse the text exactly as it came. A parse holds the server's one thread for as long as it
 * runs, and the upload cap lets the metadata be nearly 300 MB. Metadata up to the bound is read as before: stored as sent,
 * filed in its Place, and a second calibrated scan there still gets its place-register proposal.
 *
 * The server runs with record_long_parses.mjs loaded, which writes down every text over the bound that JSON.parse is given.
 *
 * Run: node --test tests/unit/server/upload_metadata_bound.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { type Reply, type RunningServer, startServer } from './server_core_harness.ts'
import { MAX_CHECKED_METADATA_CHARS } from '../../../server/world/patch_validate.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import type { WorldJob, WorldProject } from '../../../src/world/types.ts'

const RECORD_LONG_PARSES = new URL('./record_long_parses.mjs', import.meta.url).href
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const JOB_TIMEOUT_MS = 30_000

/** The server, writing down every JSON.parse of a text longer than the bound. */
function startRecording(): Promise<RunningServer> {
  return startServer({ NODE_OPTIONS: `--import=${RECORD_LONG_PARSES}`, LONG_PARSE_OVER: String(MAX_CHECKED_METADATA_CHARS) })
}

/** The lengths of the texts over the bound the server has parsed so far. */
async function longParses(server: RunningServer): Promise<number[]> {
  const text = await fs.readFile(`${server.root}/long-parses.txt`, 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map(Number)
}

/**
 * What the scanner sends with a scan calibrated in `projectId`. With `length`, a field nobody reads pads the text to exactly
 * that many characters.
 */
function calibratedMetadata(projectId: string, name: string, capturedAt: string, length?: number): string {
  const meta = {
    projectId,
    areaId: null,
    sessionId: null,
    scanName: name,
    capturedAt,
    exportedAt: capturedAt,
    projectTransform: IDENTITY,
    calibrationMethod: 'two-point-ground',
    calibrationStatus: 'provisional',
    calibration: { method: 'two-point-ground', status: 'provisional', sessionToProject: IDENTITY, calibratedAt: capturedAt },
    detectionCount: 0,
    labels: [],
    detections: [],
    pad: '',
  }
  const plain = JSON.stringify(meta)
  if (length === undefined) return plain
  meta.pad = 'x'.repeat(length - plain.length)
  const padded = JSON.stringify(meta)
  assertEquals(padded.length, length)
  return padded
}

async function upload(server: RunningServer, glb: Uint8Array, name: string, metadata: string): Promise<Reply> {
  const form = new FormData()
  form.append('file', new Blob([glb as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), `${name}.glb`)
  form.append('metadata', metadata)
  return await server.request('POST', '/upload-scan', { body: form })
}

const scanGlb = () => pointCloudGlb([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1])

test('upload metadata one character over the bound is never parsed, by the upload or by the Place hook after it, and the scan is still stored and flagged', async () => {
  const server = await startRecording()
  try {
    // A Place the registry knows, so the hook that runs after the reply has every reason to read the metadata for it.
    const { projectId } = (await server.post('/projects', { name: 'Flat' })).json<{ projectId: string }>()
    const huge = calibratedMetadata(projectId, 'Huge', '2026-12-02T09:00:00.000Z', MAX_CHECKED_METADATA_CHARS + 1)
    const reply = await upload(server, await scanGlb(), 'huge', huge)
    assertEquals(reply.status, 200, reply.text)
    const { filename, projectTransformRejected } = reply.json<{ filename: string; projectTransformRejected?: string }>()
    assertStringIncludes(projectTransformRejected ?? '', 'too long')
    const sidecar = await fs.readFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, 'utf8')
    assert(sidecar.length < 2000, 'the phone\'s text is not copied into the sidecar')
    // The hook starts before the reply and reads its text before its first await, so a parse of it would be written
    // down by now.
    assertEquals(await longParses(server), [], 'no text over the bound was given to JSON.parse')
  } finally {
    await server.stop()
  }
})

test('a sidecar of nested lists stays about the length it was sent at when its scan is moved to a Place', async () => {
  const server = await startServer()
  try {
    // About 200,000 characters. Printed with an indent, every number sits on a line of its own behind 200 spaces.
    const metadata = `{"nested":${'['.repeat(100)}[${'0,'.repeat(99_999)}0]${']'.repeat(100)}}`
    const reply = await upload(server, await scanGlb(), 'nested', metadata)
    assertEquals(reply.status, 200, reply.text)
    const { filename } = reply.json<{ filename: string }>()
    const sidecarPath = `${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`
    assertEquals(await fs.readFile(sidecarPath, 'utf8'), metadata, 'stored as sent')

    const { projectId } = (await server.post('/projects', { name: 'Flat' })).json<{ projectId: string }>()
    const row = (await server.get('/worlds/default')).json<WorldProject>().scans.find((scan) => scan.filename === filename)
    assert(row, 'the scan is listed')
    const moved = await server.request('PATCH', `/projects/${projectId}/scans/${row.scanId}`, { json: { acceptFrameMismatch: true } })
    assertEquals(moved.status, 200, moved.text)
    const sidecar = await fs.readFile(sidecarPath, 'utf8')
    assertEquals((JSON.parse(sidecar) as { projectId?: string }).projectId, projectId, 'the move is written')
    assert(sidecar.length < metadata.length + 1000, `${sidecar.length} characters on disk for ${metadata.length} sent`)
  } finally {
    await server.stop()
  }
})

test('upload metadata at the bound is read as before: stored as sent, filed in its Place, and the second calibrated scan there gets its proposal', async () => {
  const server = await startRecording()
  try {
    const { projectId } = (await server.post('/projects', { name: 'Flat' })).json<{ projectId: string }>()
    const slug = (await server.get(`/projects/${projectId}/world`)).json<WorldProject>().shareSlug
    const glb = await scanGlb()
    const first = await upload(server, glb, 'first', calibratedMetadata(projectId, 'First', '2026-12-01T09:00:00.000Z'))
    assertEquals(first.status, 200, first.text)

    const atTheBound = calibratedMetadata(projectId, 'Second', '2026-12-02T09:00:00.000Z', MAX_CHECKED_METADATA_CHARS)
    const second = await upload(server, glb, 'second', atTheBound)
    assertEquals(second.status, 200, second.text)
    const { filename, projectTransformRejected } = second.json<{ filename: string; projectTransformRejected?: string }>()
    assertEquals(projectTransformRejected, undefined)
    assertEquals(await fs.readFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, 'utf8'), atTheBound, 'the sidecar is the text as sent')

    const row = (await server.get(`/worlds/${slug}`)).json<WorldProject>().scans.find((scan) => scan.filename === filename)
    assert(row, 'the scan is filed in the Place its metadata names')
    // The hook read the Place from the metadata, so the scan that joined a Place with a calibrated scan gets a proposal.
    const deadline = Date.now() + JOB_TIMEOUT_MS
    let job: WorldJob | undefined
    while (!job && Date.now() < deadline) {
      job = (await server.get(`/worlds/${slug}/jobs`)).json<WorldJob[]>().find((candidate) => candidate.type === 'place-register' && candidate.scanId === row.scanId)
      if (!job) await new Promise((resolve) => setTimeout(resolve, 200))
    }
    assert(job, `a place-register job for the second scan\n${server.log()}`)
    assertEquals(job.payload?.['source'], 'joined-place')
    assertEquals(await longParses(server), [], 'nothing longer than the bound was parsed')
  } finally {
    await server.stop()
  }
})
