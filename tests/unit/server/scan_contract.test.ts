/**
 * The Scan contract (tests/fixtures/scan-contract): the calls a phone makes for one scan, made against a spawned server
 * with the mock engine, and the server's readers given the documents the fixtures hold. companion-unity's capture and
 * perception tests read a copy of the same files and build each request with the app's own code, so a field that
 * changes on either side fails the other side's tests. The folder's README says how a file reads.
 */
import { assert, assertEquals, assertGreater, equal } from './assert.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { scenePlanSource } from '../../../server/floor_plan.ts'
import { planPoseRefine } from '../../../server/colmap/pose_refine.ts'
import { MAX_CHECKED_METADATA_CHARS } from '../../../server/world/patch_validate.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { storedKeyframeIndices } from '../../../server/wp-a-keyframes.ts'
import { PART_WRITE_QUIET_MS } from '../../../server/session_deletion.ts'
import { PART_SUFFIX } from '../../../server/world/scan_store.ts'
import { REPLACED_DIR } from '../../../server/world/scan_replace.ts'
import { UPLOAD_KEY_HEADER, UPLOAD_KEY_MAX_CHARS, UPLOAD_REPLAY_WINDOW_MS, UPLOAD_REPLAYED_HEADER } from '../../../server/scan_upload_replay.ts'
import { asScaleMode, scaleKindOfMode } from '../../../src/world/scale-mode.ts'
import { emptyGlb } from './georef_server_support.ts'
import { depthDescriptor, png16 } from './png16.ts'
import { type Reply, type RunningServer, SIGN_IN_ON, companionSession, startServer } from './server_core_harness.ts'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const FIXTURES = new URL('tests/fixtures/scan-contract/', REPO_ROOT)
/** Where companion-unity keeps its copy, under its checkout. */
const UNITY_COPY = 'Packages/com.companionintelligence.capture/Tests/Fixtures~/scan-contract'
const ROOM_JPEG = await fs.readFile(new URL('public/test-fixtures/room.jpg', REPO_ROOT))

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Fields = Record<string, string>
type Values = Record<string, Json[]>

interface Shape {
  fields: Fields
  values?: Values
  example: Json
}

interface Part {
  kind: 'file' | 'json' | 'text'
  required: boolean
  contentType?: string
  fileName?: string
  shape?: string
  values?: string[]
}

interface CallFixture {
  version: number
  call: string
  request: {
    body: 'none' | 'json' | 'form'
    signIn: 'never' | 'guarded' | 'self'
    headers?: Record<string, string>
    query?: Record<string, string>
    fields?: Fields
    example?: Json
    parts?: Record<string, Part>
  }
  reply: {
    status: number[]
    pending?: number[]
    restored?: number[]
    refused?: number[]
    missing?: number[]
    contentType?: string
    fields?: Fields
    values?: Values
    example?: Json
    errorFields?: Fields
    errors?: Array<{ status: number; code: string; retry: boolean }>
  }
}

interface Limits {
  version: number
  uploadScanMaxBytes: number
  uploadScanMetadataRoomBytes: number
  uploadScanMaxGlbBytes: number
  sidecarMaxCheckedChars: number
  uploadKeyHeader: string
  uploadReplayedHeader: string
  uploadReplayWindowMs: number
  uploadKeyMaxChars: number
  keyframeMaxBytes: number
  maxKeyframesPerSession: number
  inferMaxImageBytes: number
  inferModelLoadWaitMs: number
  inferTimeoutMs: number
  inferClientTimeoutMinMs: number
  sceneSources: string[]
}

async function fixture<T>(name: string): Promise<T> {
  return JSON.parse(await fs.readFile(new URL(name, FIXTURES), 'utf8')) as T
}

const limits = await fixture<Limits>('limits.json')
const keyframeMeta = await fixture<Shape & { version: number }>('keyframe-meta.json')
const sidecar = await fixture<Shape & { version: number }>('scan-sidecar.json')
const calls = {
  health: await fixture<CallFixture>('health.json'),
  status: await fixture<CallFixture>('authenticate-status.json'),
  whoami: await fixture<CallFixture>('authenticate-whoami.json'),
  sessionCreate: await fixture<CallFixture>('session-create.json'),
  keyframeUpload: await fixture<CallFixture>('keyframe-upload.json'),
  scanUpload: await fixture<CallFixture>('scan-upload.json'),
  finalize: await fixture<CallFixture>('session-finalize.json'),
  sessionRead: await fixture<CallFixture>('session-read.json'),
  keyframeImage: await fixture<CallFixture>('keyframe-image.json'),
  infer: await fixture<CallFixture>('infer.json'),
  withdrawal: await fixture<CallFixture>('withdrawal.json'),
}

// ─── Reading a fixture's fields (the README's "How a file reads") ───────────────────────────────────────────────────

interface FieldSpec {
  types: string[]
  optional: boolean
}

function specOf(text: string): FieldSpec {
  const optional = text.endsWith('?')
  return { types: (optional ? text.slice(0, -1) : text).split('|'), optional }
}

function jsonType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

/** The path a field sits under: `a.b` is under `a`, `a[]` under `a`, `a[].b` under `a[]`, and `b` under the document (''). */
function parentOf(path: string): string {
  if (path.endsWith('[]')) return path.slice(0, -2)
  const dot = path.lastIndexOf('.')
  return dot < 0 ? '' : path.slice(0, dot)
}

function shown(path: string): string {
  return path === '' ? 'the document' : path
}

/**
 * What in `value` does not fit `fields`: a missing required field, a field of another type, and, when `closed` (a
 * request), a field the contract does not list. An object or array with nothing listed under it is not looked into.
 */
function shapeProblems(value: unknown, fields: Fields, closed: boolean): string[] {
  const specs = new Map(Object.entries(fields).map(([path, text]) => [path, specOf(text)]))
  const members = new Map<string, string[]>()
  for (const path of specs.keys()) {
    if (path.endsWith('[]')) continue
    const parent = parentOf(path)
    members.set(parent, [...(members.get(parent) ?? []), path])
  }
  const problems: string[] = []
  const walk = (node: unknown, path: string): void => {
    const type = jsonType(node)
    if (path !== '') {
      const spec = specs.get(path)
      if (!spec) {
        if (closed) problems.push(`${path} is not in the contract`)
        return
      }
      if (!spec.types.includes(type) && !(type === 'integer' && spec.types.includes('number'))) {
        problems.push(`${path} is ${type}, and the contract says ${spec.types.join('|')}`)
        return
      }
    }
    if (type === 'object') {
      const listed = members.get(path) ?? []
      if (listed.length === 0 && path !== '') return
      const object = node as Record<string, unknown>
      for (const child of listed) {
        const key = child.slice(path === '' ? 0 : path.length + 1)
        if (!(key in object) && !specs.get(child)!.optional) problems.push(`${child} is missing`)
      }
      for (const [key, child] of Object.entries(object)) walk(child, path === '' ? key : `${path}.${key}`)
    } else if (type === 'array') {
      if (path === '' ? !specs.has('[]') : !specs.has(`${path}[]`)) return
      for (const item of node as unknown[]) walk(item, `${path}[]`)
    }
  }
  walk(value, '')
  return problems
}

/** Every value at `path` in `value` (`[]` steps into each element). */
function valuesAt(value: unknown, path: string): unknown[] {
  const steps: string[] = []
  for (const token of path.split('.')) {
    let name = token
    let arrays = 0
    while (name.endsWith('[]')) {
      name = name.slice(0, -2)
      arrays++
    }
    if (name) steps.push(name)
    for (let i = 0; i < arrays; i++) steps.push('[]')
  }
  let found: unknown[] = [value]
  for (const step of steps) {
    const next: unknown[] = []
    for (const node of found) {
      if (step === '[]') {
        if (Array.isArray(node)) next.push(...node)
      } else if (node && typeof node === 'object' && !Array.isArray(node) && step in node) {
        next.push((node as Record<string, unknown>)[step])
      }
    }
    found = next
  }
  return found
}

function valueProblems(value: unknown, values: Values | undefined): string[] {
  const problems: string[] = []
  for (const [path, allowed] of Object.entries(values ?? {})) {
    for (const found of valuesAt(value, path)) {
      if (!allowed.some((one) => equal(one, found))) problems.push(`${path} is ${JSON.stringify(found)}, not one of ${JSON.stringify(allowed)}`)
    }
  }
  return problems
}

function assertFits(value: unknown, fields: Fields, closed: boolean, what: string, values?: Values): void {
  const problems = [...shapeProblems(value, fields, closed), ...valueProblems(value, values)]
  assertEquals(problems, [], `${what}: ${JSON.stringify(value)}`)
}

// ─── The folder ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function readme(): Promise<{ version: number; files: string[] }> {
  const text = await fs.readFile(new URL('README.md', FIXTURES), 'utf8')
  const version = /^Contract version: (\d+)$/m.exec(text)
  assert(version, 'the README states the contract version')
  const section = text.split(/^## /m).find((part) => part.startsWith('Files'))
  assert(section, 'the README has a Files section')
  const files = [...section.matchAll(/^- `([^`]+)`/gm)].map((match) => match[1]!)
  return { version: Number(version[1]), files }
}

/**
 * A fixture folder's files, sorted, without dotfiles: a Finder `.DS_Store` is git-ignored, so git never shows one, and
 * companion-unity's ScanContractTests and tools/sync-scan-contract.sh skip them too.
 */
async function fixtureFiles(folder: URL): Promise<string[]> {
  return (await fs.readdir(folder)).filter((name) => !name.startsWith('.')).sort()
}

test('the README names every fixture and the contract version, and every fixture carries that version', async () => {
  const { version, files } = await readme()
  const inFolder = (await fixtureFiles(FIXTURES)).filter((name) => name !== 'README.md')
  assertEquals([...files].sort(), inFolder, 'the Files list is the folder')
  for (const name of files) {
    const json = await fixture<{ version?: unknown }>(name)
    assertEquals(json.version, version, `${name} is of contract version ${version}`)
  }
})

test('with COMPANION_UNITY_DIR set, companion-unity holds the same fixtures, byte for byte', async (t) => {
  const unity = process.env['COMPANION_UNITY_DIR']
  if (!unity) {
    t.skip('COMPANION_UNITY_DIR is not set')
    return
  }
  const copy = new URL(`${UNITY_COPY}/`, pathToFileURL(unity.endsWith('/') ? unity : `${unity}/`))
  const ours = await fixtureFiles(FIXTURES)
  assertEquals(await fixtureFiles(copy), ours, `${UNITY_COPY} holds the same files: run tools/sync-scan-contract.sh there`)
  for (const name of ours) {
    const a = await fs.readFile(new URL(name, FIXTURES))
    const b = await fs.readFile(new URL(name, copy))
    assert(a.equals(b), `${name} differs from companion-unity's copy: run tools/sync-scan-contract.sh there`)
  }
})

test('every example fits its own fields and values', () => {
  assertFits(keyframeMeta.example, keyframeMeta.fields, true, 'keyframe-meta.json', keyframeMeta.values)
  assertFits(sidecar.example, sidecar.fields, true, 'scan-sidecar.json', sidecar.values)
  for (const [name, call] of Object.entries(calls)) {
    if (call.request.fields) assertFits(call.request.example, call.request.fields, true, `${name} request`)
    if (call.reply.fields) assertFits(call.reply.example, call.reply.fields, true, `${name} reply`, call.reply.values)
  }
})

test('the shape check finds a renamed, retyped, missing or unlisted field, and lets an optional one be absent', () => {
  const fields: Fields = { 'index': 'integer', 'pose': 'object', 'pose.x': 'number', 'list': 'array?', 'list[]': 'object', 'list[].id': 'string', 'free': 'object?' }
  assertEquals(shapeProblems({ index: 1, pose: { x: 0.5 } }, fields, true), [])
  assertEquals(shapeProblems({ index: 1, pose: { x: 2 }, free: { anything: [1] } }, fields, true), [], 'an integer is a number; an object with nothing listed under it is not looked into')
  assertEquals(shapeProblems({ idx: 1, pose: { x: 0.5 } }, fields, true), ['index is missing', 'idx is not in the contract'])
  assertEquals(shapeProblems({ index: 1.5, pose: { x: 0.5 } }, fields, true), ['index is number, and the contract says integer'])
  assertEquals(shapeProblems({ index: 1, pose: { x: 0.5 }, list: [{ id: 'a' }, {}] }, fields, true), ['list[].id is missing'])
  assertEquals(shapeProblems({ index: 1, pose: { x: 0.5 }, extra: true }, fields, false), [], 'a reply may carry more')
  assertEquals(valueProblems({ a: [{ b: 'x' }, { b: 'y' }] }, { 'a[].b': ['x'] }), ['a[].b is "y", not one of ["x"]'])
})

// ─── The server's readers, given the fixtures' documents ─────────────────────────────────────────────────────────────

test('limits.json is what the server holds to', async () => {
  const main = await fs.readFile(new URL('server/main.ts', REPO_ROOT), 'utf8')
  const constant = (name: string): number => {
    const match = new RegExp(`const ${name} = (?:Number\\(process\\.env\\.${name} \\?\\? ''\\) \\|\\| )?([0-9_]+)`).exec(main)
    assert(match, `server/main.ts sets ${name}`)
    return Number(match[1]!.replaceAll('_', ''))
  }
  assertEquals(constant('UPLOAD_MAX_SCAN_BYTES'), limits.uploadScanMaxBytes)
  assertEquals(constant('UPLOAD_MAX_FRAME_BYTES'), limits.keyframeMaxBytes)
  assertEquals(constant('INFER_MAX_IMAGE_BYTES'), limits.inferMaxImageBytes)
  assertEquals(constant('MAX_KEYFRAMES_PER_SESSION'), limits.maxKeyframesPerSession)
  assertEquals(constant('ENGINE_LOAD_WAIT_MS'), limits.inferModelLoadWaitMs)
  assertEquals(constant('INFER_TIMEOUT_MS'), limits.inferTimeoutMs)
  assertGreater(limits.inferClientTimeoutMinMs, limits.inferModelLoadWaitMs + limits.inferTimeoutMs,
    'a client waits longer than the server can take before it answers, so a slow call ends in its 503 or 504')
  assertEquals(limits.uploadScanMaxGlbBytes + limits.uploadScanMetadataRoomBytes, limits.uploadScanMaxBytes)
  assertEquals(limits.sidecarMaxCheckedChars, MAX_CHECKED_METADATA_CHARS)
  assertGreater(limits.uploadScanMetadataRoomBytes, limits.sidecarMaxCheckedChars, 'the room holds the largest sidecar the server checks, and the form around it')
  assertEquals([limits.uploadKeyHeader, limits.uploadReplayedHeader, limits.uploadReplayWindowMs, limits.uploadKeyMaxChars],
    [UPLOAD_KEY_HEADER, UPLOAD_REPLAYED_HEADER, UPLOAD_REPLAY_WINDOW_MS, UPLOAD_KEY_MAX_CHARS])
  // The /infer failures the mock engine cannot be made to give here, as main.ts answers them.
  for (const { status, code } of calls.infer.reply.errors!.filter((e) => e.status >= 500)) {
    assert(new RegExp(`code: '${code}' \\}, ${status}\\)`).test(main), `server/main.ts answers /infer with ${status} ${code}`)
  }
})

test('the sidecar example is read as the contract says: its detections, its scene and its source', () => {
  const example = sidecar.example as Record<string, Json>
  const [sofa, ...others] = readSidecarDetections(example['detections'])
  assertEquals(others, [])
  assert(sofa)
  assertEquals([sofa.label, sofa.worldPos, sofa.objectId, sofa.description], ['sofa', { x: 1, y: 0.4, z: -2 }, 'sofa_001', 'grey fabric sofa'])
  assertEquals([sofa.labelSource, sofa.origin, sofa.placement, sofa.obb?.basis], ['vision', 'vision', 'scene-plane', 'bbox-at-distance'])
  const detection = (example['detections'] as Json[])[0] as Record<string, Json>
  for (const [path, allowed] of Object.entries(sidecar.values!).filter(([path]) => path.startsWith('detections[]'))) {
    const field = path.slice('detections[].'.length)
    for (const value of allowed) {
      const changed = structuredClone(detection) as Record<string, Json>
      if (field === 'obb.basis') (changed['obb'] as Record<string, Json>)['basis'] = value
      else changed[field] = value
      const [read] = readSidecarDetections([changed])
      const kept = field === 'obb.basis' ? read?.obb?.basis : (read as unknown as Record<string, unknown> | undefined)?.[field]
      assertEquals(kept, value, `the server keeps ${path} ${JSON.stringify(value)}`)
    }
  }

  const scene = scenePlanSource(example)
  assert(scene, 'the floor plane is read')
  assertEquals([scene.source, scene.planes.length, scene.volumes.length, scene.detections.length], ['arkit', 1, 1, 1])
  for (const source of limits.sceneSources) {
    const graph = { ...(example['sceneGraph'] as Record<string, Json>), source }
    assertEquals(scenePlanSource({ ...example, sceneGraph: graph })?.source, source, `the server takes ${source}`)
  }
  assertEquals(scenePlanSource({ ...example, sceneGraph: { ...(example['sceneGraph'] as Record<string, Json>), source: 'android-xr' } })?.source, undefined,
    'a source the contract does not list is not taken')
  assertEquals(sidecar.values!['sceneGraph.source'], limits.sceneSources)
  const mode = asScaleMode(example['scaleMode'])
  assert(mode, 'the scale mode is one the server knows')
  assertEquals(scaleKindOfMode(mode), example['scaleKind'], 'and the scale kind is the one that mode has')
})

test('intrinsics.perFrame is the name the pose refinement reads: a refocusing lens is not held to one focal length', () => {
  const example = keyframeMeta.example as Record<string, Json>
  const intrinsics = example['intrinsics'] as Record<string, Json>
  const size = { width: intrinsics['width'] as number, height: intrinsics['height'] as number }
  const plan = (perFrame: boolean) => {
    const records = Array.from({ length: 10 }, (_, i) => {
      const own: Record<string, Json> = { ...intrinsics, fx: (intrinsics['fx'] as number) * (i === 9 ? 1.025 : 1) }
      if (!perFrame) delete own['perFrame']
      return { ...example, index: i, file: `kf-${String(i).padStart(5, '0')}.jpg`, intrinsics: own }
    })
    return planPoseRefine('sess-contract', records as unknown as Parameters<typeof planPoseRefine>[1], new Map(records.map((r) => [r.file, size])))
  }
  const refocusing = plan(true)
  assert(refocusing.ok, refocusing.ok ? '' : refocusing.skippedReason)
  assertEquals(refocusing.policy, 'reported')
  assert(!plan(false).ok, 'without perFrame, 2.5% apart is more than one lens')
})

test('storedKeyframeIndices lists the frames a session holds, with its gaps, and none for a missing folder', async () => {
  const dir = await makeTempDir({ prefix: 'scan-contract-' })
  try {
    for (const name of ['kf-00003.jpg', 'kf-00000.jpg', 'kf-00001.jpg', 'kf-00002.depth', 'notes.txt']) await fs.writeFile(`${dir}/${name}`, 'x')
    await fs.mkdir(`${dir}/kf-00009.jpg`)
    assertEquals(await storedKeyframeIndices(dir), [0, 1, 3])
    assertEquals(await storedKeyframeIndices(`${dir}/gone`), [])
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

// ─── The calls ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A keyframe upload as keyframe-upload.json has it: the JPEG, its record, and a depth map (a 16-bit PNG) when there is one. */
function keyframeForm(meta: Json, index: number, depthPng?: Uint8Array<ArrayBuffer>): FormData {
  const parts = calls.keyframeUpload.request.parts!
  const form = new FormData()
  const image = parts['image']!
  form.append('image', new Blob([ROOM_JPEG], { type: image.contentType }), image.fileName!.replace('{index}', String(index)))
  form.append('meta', JSON.stringify(meta))
  if (depthPng) {
    const depth = parts['depth']!
    form.append('depth', new Blob([depthPng], { type: depth.contentType }), depth.fileName!.replace('{index}', String(index)))
  }
  return form
}

function uploadForm(glb: Uint8Array<ArrayBuffer>, metadata: Json): FormData {
  const file = calls.scanUpload.request.parts!['file']!
  const form = new FormData()
  form.append('file', new Blob([glb], { type: file.contentType }), 'ios-scan-2026-12-02T10-15-30.glb')
  form.append('metadata', JSON.stringify(metadata))
  return form
}

function uploadKey(sessionId: string, glb: Uint8Array): string {
  return `${sessionId}:${createHash('sha256').update(glb).digest('hex')}`
}

/** A POST that declares `length` bytes and sends none: the server answers from the header. */
function declaredOnly(server: RunningServer, path: string, length: number): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let settled = false
    const request = http.request({
      host: '127.0.0.1',
      port: server.port,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=contract', 'Content-Length': String(length) },
    }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { text += chunk })
      response.on('end', () => {
        settled = true
        request.destroy()
        try {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', (error) => {
      if (!settled) reject(error)
    })
    request.flushHeaders()
  })
}

function assertReply(reply: Reply, call: CallFixture, what: string): void {
  assert(call.reply.status.includes(reply.status), `${what} answered ${reply.status}: ${reply.text}`)
  if (call.reply.fields) assertFits(reply.json(), call.reply.fields, false, what, call.reply.values)
}

async function jobsOfType(server: RunningServer, type: string): Promise<number> {
  const jobs = (await server.get('/worlds/default/jobs')).json<Array<{ type: string }>>()
  return jobs.filter((job) => job.type === type).length
}

/** The scans stored, as GET /scans lists them (not the files an optimize job writes beside one). */
async function scanFiles(server: RunningServer): Promise<string[]> {
  return (await server.get('/scans')).json<Array<{ filename: string }>>().map((scan) => scan.filename).sort()
}

/** Waits until no job is queued or running: a scan with a job running on it is deleted only once the job has ended (202). */
async function jobsSettled(server: RunningServer): Promise<void> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<Array<{ status: string }>>()
    if (jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('the jobs the uploads queued did not finish')
}

/**
 * Withdraws `path` as a client does: an answer in withdrawal.json's `reply.pending` or `reply.restored` is asked again,
 * once the jobs have settled, until the answer is one in its `reply.status`. Every answer, in order.
 */
async function withdraw(server: RunningServer, path: string): Promise<number[]> {
  const { status: gone, pending = [], restored = [] } = calls.withdrawal.reply
  const answers: number[] = []
  while (answers.length < 10) {
    const reply = await server.request('DELETE', path)
    answers.push(reply.status)
    if (gone.includes(reply.status)) return answers
    assert(pending.includes(reply.status) || restored.includes(reply.status), `DELETE ${path} answered ${reply.status}: ${reply.text}`)
    if (restored.includes(reply.status)) assertEquals(reply.json<{ restored?: boolean }>().restored, true, 'a restored answer says so')
    await jobsSettled(server)
  }
  throw new Error(`DELETE ${path} was still pending when asked ${answers.length} times: ${answers.join(', ')}`)
}

test('one scan, call by call, as the fixtures have it: each answer has the fields the clients read', async (t) => {
  const server = await startServer()
  try {
    await t.test('GET /health and GET /authenticate/status', async () => {
      assertReply(await server.get('/health'), calls.health, 'GET /health')
      const status = await server.get('/authenticate/status')
      assertReply(status, calls.status, 'GET /authenticate/status')
      assertEquals(status.json(), { enabled: false })
    })

    const opened = await server.post('/sessions', calls.sessionCreate.request.example)
    assertReply(opened, calls.sessionCreate, 'POST /sessions')
    const sessionId = opened.json<{ sessionId: string }>().sessionId
    const sessionDir = `${server.sessionsDir}/${sessionId}`

    await t.test('POST /sessions/:id/keyframes keeps every field of the record as it was sent', async () => {
      const reply = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: keyframeForm(keyframeMeta.example, 0) })
      assertReply(reply, calls.keyframeUpload, 'POST /sessions/:id/keyframes')
      assertEquals(reply.json(), { ok: true, index: 0 })
      const [line, ...more] = (await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8')).split('\n').filter(Boolean)
      assertEquals(more, [])
      const kept = JSON.parse(line!) as Record<string, Json>
      for (const [key, value] of Object.entries(keyframeMeta.example as Record<string, Json>)) {
        assertEquals(kept[key], value, `keyframes.jsonl keeps ${key}`)
      }
      assertEquals([kept['file'], kept['bytes']], ['kf-00000.jpg', ROOM_JPEG.byteLength])
    })

    await t.test('an empty camera image cannot create a frame or replace a valid frame on retry', async () => {
      const before = await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8')
      for (const index of [1, 0]) {
        const body = keyframeForm({ ...(keyframeMeta.example as Record<string, Json>), index }, index)
        body.set('image', new Blob([], { type: 'image/jpeg' }), 'empty.jpg')
        const reply = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body })
        assertEquals(reply.status, 400)
        assertEquals(reply.json(), { error: 'Empty image field' })
      }
      assertEquals(await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8'), before)
      assertEquals((await fs.readdir(sessionDir)).filter(name => name.endsWith('.jpg')), ['kf-00000.jpg'])
      assertEquals(new Uint8Array(await fs.readFile(`${sessionDir}/kf-00000.jpg`)), new Uint8Array(ROOM_JPEG))
    })

    // Index 2, so that index 1 stays a gap for the reads below.
    const depthIndex = 2
    await t.test('a keyframe with a measured depth map: the depth part and meta.depth as the contract has them', async () => {
      const depth = depthDescriptor({ farM: 5 }) as Record<string, Json>
      const png = png16(depth['width'] as number, depth['height'] as number, (x, y) => 1500 + 10 * x + y)
      const send = async (descriptor: Record<string, Json>, what: string) => {
        const meta = { ...(keyframeMeta.example as Record<string, Json>), index: depthIndex, depth: descriptor }
        const reply = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: keyframeForm(meta, depthIndex, png) })
        assertReply(reply, calls.keyframeUpload, what)
        return reply.json<{ depth?: unknown; depthDropped?: unknown }>()
      }

      // A value outside a list the contract gives is dropped with its reason, and the frame kept; each listed one is kept.
      for (const [path, allowed] of Object.entries(keyframeMeta.values ?? {}).filter(([path]) => path.startsWith('depth.'))) {
        const field = path.slice('depth.'.length)
        const other = await send({ ...depth, [field]: `not-${String(allowed[0])}` }, `a depth map whose ${path} the contract does not list`)
        assertEquals([other.depth, typeof other.depthDropped], [undefined, 'string'], `${path} ${JSON.stringify(other)}`)
        for (const value of allowed) {
          const kept = await send({ ...depth, [field]: value }, `a depth map whose ${path} is ${JSON.stringify(value)}`)
          assertEquals([typeof kept.depth, kept.depthDropped], ['string', undefined], `${path} ${JSON.stringify(kept)}`)
        }
      }

      const record = { ...(keyframeMeta.example as Record<string, Json>), index: depthIndex, depth }
      assertFits(record, keyframeMeta.fields, true, 'a keyframe record with a depth map', keyframeMeta.values)
      const reply = await send(depth, 'POST /sessions/:id/keyframes with a depth map')
      assertEquals([typeof reply.depth, reply.depthDropped], ['string', undefined], `the depth map is kept: ${JSON.stringify(reply)}`)
      const lines = (await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8')).split('\n').filter(Boolean).map((text) => JSON.parse(text) as Record<string, Json>)
      const line = lines.find((one) => one['index'] === depthIndex)
      assert(line, 'the frame has its line in keyframes.jsonl')
      const kept = line['depth'] as Record<string, Json>
      for (const [key, value] of Object.entries(depth)) assertEquals(kept[key], value, `keyframes.jsonl keeps depth.${key}`)
      assertEquals(line['depthDropped'], undefined)
    })

    await t.test('the keyframe index runs from 0 to maxKeyframesPerSession - 1', async () => {
      const last = limits.maxKeyframesPerSession - 1
      const meta = (index: number) => ({ ...(keyframeMeta.example as Record<string, Json>), index })
      assertEquals((await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: keyframeForm(meta(last), last) })).status, 200)
      assertEquals((await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: keyframeForm(meta(last + 1), last + 1) })).status, 400)
      assertEquals((await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: keyframeForm(meta(-1), 0) })).status, 400)
    })

    await t.test('GET /sessions/:id lists the indices held, gaps and all', async () => {
      const reply = await server.get(`/sessions/${sessionId}`)
      assertReply(reply, calls.sessionRead, 'GET /sessions/:id')
      assertEquals(reply.json<{ keyframeIndices: number[] }>().keyframeIndices, [0, depthIndex, limits.maxKeyframesPerSession - 1])
    })

    await t.test('GET /sessions/:id/keyframes/kf-NNNNN.jpg serves a frame held, and 404 for an index in a gap', async () => {
      const frame = await server.get(`/sessions/${sessionId}/keyframes/kf-00000.jpg`)
      assert(calls.keyframeImage.reply.status.includes(frame.status), frame.text)
      assertEquals(frame.headers.get('content-type'), calls.keyframeImage.reply.contentType)
      assertEquals(frame.body.byteLength, ROOM_JPEG.byteLength)
      assert(calls.keyframeImage.reply.missing!.includes((await server.get(`/sessions/${sessionId}/keyframes/kf-00001.jpg`)).status))
    })

    const glb = emptyGlb()
    const key = uploadKey(sessionId, glb)
    let filename = ''
    await t.test('POST /upload-scan stores the GLB and keeps the sidecar as it was sent', async () => {
      const reply = await server.request('POST', '/upload-scan', { body: uploadForm(glb, sidecar.example), headers: { [limits.uploadKeyHeader]: key } })
      assertReply(reply, calls.scanUpload, 'POST /upload-scan')
      assertEquals(reply.headers.get(limits.uploadReplayedHeader), null)
      filename = reply.json<{ filename: string }>().filename
      assert(filename.endsWith('.glb'), filename)
      const kept = JSON.parse(await fs.readFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, 'utf8'))
      assertEquals(kept, sidecar.example)
    })

    await t.test('a repeat with the same key and bytes gets the first reply, and nothing is stored or queued again', async () => {
      const files = await scanFiles(server)
      const jobs = await jobsOfType(server, 'optimize-scan')
      const again = await server.request('POST', '/upload-scan', { body: uploadForm(glb, sidecar.example), headers: { [limits.uploadKeyHeader]: key } })
      assertReply(again, calls.scanUpload, 'a repeated POST /upload-scan')
      assertEquals(again.json<{ filename: string }>().filename, filename)
      assertEquals(again.headers.get(limits.uploadReplayedHeader), 'true')
      assertEquals(await scanFiles(server), files)
      assertEquals(await jobsOfType(server, 'optimize-scan'), jobs)

      const changed = { ...(sidecar.example as Record<string, Json>), scanName: 'another' }
      const other = await server.request('POST', '/upload-scan', { body: uploadForm(glb, changed), headers: { [limits.uploadKeyHeader]: key } })
      assertEquals(other.status, 200, other.text)
      assert(other.json<{ filename: string }>().filename !== filename, 'the same key with other bytes is another upload')
      const unnamed = await server.request('POST', '/upload-scan', { body: uploadForm(glb, sidecar.example) })
      assert(unnamed.json<{ filename: string }>().filename !== filename, 'an upload with no key is stored, as before')
      assertEquals((await scanFiles(server)).length, files.length + 2)
    })

    await t.test('a json body goes as application/json, as the fixtures say: sent as anything else it is refused with 415', async () => {
      const json = Object.values(calls).filter((call) => call.request.body === 'json')
      assertEquals(json.map((call) => call.call), ['POST /sessions', 'POST /sessions/:id/finalize'])
      for (const call of json) assertEquals(call.request.headers?.['Content-Type'], 'application/json', `${call.call} names the header`)
      // Bytes, so that fetch adds no type of its own: none at all, then what a client's HTTP stack sends by default (fetch's
      // for a string, Unity's UploadHandlerRaw, URLSession's and HttpURLConnection's), then a JSON type that is not this one.
      const body = new TextEncoder().encode('{}')
      for (const type of [null, 'text/plain;charset=UTF-8', 'application/octet-stream', 'application/x-www-form-urlencoded', 'application/vnd.api+json']) {
        for (const path of ['/sessions', `/sessions/${sessionId}/finalize`]) {
          const reply = await server.request('POST', path, { body, headers: type ? { 'Content-Type': type } : {} })
          assertEquals([reply.status, reply.json<{ code?: string }>().code], [415, 'unsupported-media-type'], `POST ${path} as ${type ?? 'no type'}`)
        }
      }
      assertEquals((await server.request('POST', '/sessions', { body, headers: { 'Content-Type': 'application/json; charset=utf-8' } })).status, 201, 'with any charset')
      assertEquals((await server.request('POST', '/sessions')).status, 201, 'a blank body needs no header')
    })

    await t.test('POST /sessions/:id/finalize names the scan and keeps the counts sent', async () => {
      const body = { ...(calls.finalize.request.example as Record<string, Json>), glbFilename: filename }
      const reply = await server.post(`/sessions/${sessionId}/finalize`, body)
      assertReply(reply, calls.finalize, 'POST /sessions/:id/finalize')
      const record = JSON.parse(await fs.readFile(`${sessionDir}/session.json`, 'utf8')) as Record<string, Json>
      for (const [field, value] of Object.entries(body)) assertEquals(record[field], value, `session.json keeps ${field}`)
      assertEquals(record['keyframeCount'], 3, 'the frames held: 0, depthIndex and the last')
    })

    await t.test('POST /infer answers detections with the fields the clients read, and its failures with a code', async () => {
      const parts = calls.infer.request.parts!
      const form = new FormData()
      form.append('image', new Blob([ROOM_JPEG], { type: parts['image']!.contentType }), parts['image']!.fileName)
      form.append('mode', 'detect')
      const reply = await server.request('POST', '/infer', { body: form })
      assertReply(reply, calls.infer, 'POST /infer')
      assertGreater(reply.json<unknown[]>().length, 0, 'the mock engine finds the room\'s objects')

      const failure = async (body: FormData, status: number, code: string) => {
        const answer = await server.request('POST', '/infer', { body })
        assertEquals([answer.status, answer.json<{ code?: string }>().code], [status, code], answer.text)
        assertFits(answer.json(), calls.infer.reply.errorFields!, false, `/infer ${status}`)
        assert(calls.infer.reply.errors!.some((e) => e.status === status && e.code === code), `${status} ${code} is in infer.json`)
      }
      const notAnImage = new FormData()
      notAnImage.append('image', new Blob([new Uint8Array(64).fill(1)], { type: 'image/jpeg' }), 'capture.jpg')
      await failure(notAnImage, 400, 'bad-image')
      const badMode = new FormData()
      badMode.append('image', new Blob([ROOM_JPEG], { type: 'image/jpeg' }), 'capture.jpg')
      badMode.append('mode', 'segment')
      await failure(badMode, 400, 'bad-request')
      const tooLarge = await declaredOnly(server, '/infer', limits.inferMaxImageBytes + 1)
      assertEquals([tooLarge.status, tooLarge.body['code']], [413, 'too-large'])
    })

    await t.test('the body caps are the ones in limits.json', async () => {
      const scan = await declaredOnly(server, '/upload-scan', limits.uploadScanMaxBytes + 1)
      assertEquals([scan.status, scan.body['maxBytes']], [413, limits.uploadScanMaxBytes])
      const frame = await declaredOnly(server, `/sessions/${sessionId}/keyframes`, limits.keyframeMaxBytes + 1)
      assertEquals([frame.status, frame.body['maxBytes']], [413, limits.keyframeMaxBytes])
    })

    await t.test('withdrawal: each DELETE answers a status that means gone, or one that means pending until it is, and 404 once gone', async () => {
      await jobsSettled(server)
      await withdraw(server, `/scans/${encodeURIComponent(filename)}`)
      assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(filename)}`)).status, 404)
      await withdraw(server, `/sessions/${sessionId}`)
      assertEquals((await server.request('DELETE', `/sessions/${sessionId}`)).status, 404)
      assert(calls.withdrawal.reply.status.includes(404))
      assertEquals(calls.withdrawal.reply.pending, [202], 'a 202 is not gone: the server finishes it later')
      assertEquals(calls.withdrawal.reply.restored, [409], 'a delete that put back a replaced copy is not gone either')
      for (const status of calls.withdrawal.reply.restored!) {
        assert(!calls.withdrawal.reply.status.includes(status) && !calls.withdrawal.reply.pending!.includes(status), `${status} is in one list only`)
      }
    })

    await t.test('withdrawal of a scan an upload was stored over a moment ago: restored first, not gone, and gone when asked again', async () => {
      const opened = await server.post('/sessions', calls.sessionCreate.request.example)
      const id = opened.json<{ sessionId: string }>().sessionId
      // The example sidecar sent twice for one finalized session, its tags keyed by ids minted for them: the Quest app's
      // resave of the same capture, which is stored over the scan (server/world/scan_replace.ts).
      const example = sidecar.example as Record<string, Json>
      const detections = (example['detections'] as Array<Record<string, Json>>)
        .map((detection, index) => ({ ...detection, objectId: `3f2b8c1e-9d4a-4e6b-8c2f-${String(index).padStart(12, '0')}` }))
      const resave = { ...example, sessionId: id, detections }
      const stored = await server.request('POST', '/upload-scan', { body: uploadForm(emptyGlb(), resave) })
      assertReply(stored, calls.scanUpload, 'POST /upload-scan')
      const scan = stored.json<{ filename: string }>().filename
      assertReply(await server.post(`/sessions/${id}/finalize`, { ...(calls.finalize.request.example as Record<string, Json>), glbFilename: scan }), calls.finalize, 'POST /sessions/:id/finalize')
      const again = await server.request('POST', '/upload-scan', { body: uploadForm(emptyGlb(), resave) })
      assertReply(again, calls.scanUpload, 'the resave')
      assertEquals([again.json<{ filename: string }>().filename, again.json<{ replaced?: boolean }>().replaced], [scan, true])

      await jobsSettled(server)
      const answers = await withdraw(server, `/scans/${encodeURIComponent(scan)}`)
      assert(calls.withdrawal.reply.restored!.includes(answers[0]!), `the first delete put the earlier copy back: ${answers.join(', ')}`)
      assert(calls.withdrawal.reply.status.includes(answers.at(-1)!), `asked again until it was gone: ${answers.join(', ')}`)
      assertEquals((await scanFiles(server)).includes(scan), false, 'gone when the client is told so')
      const base = scan.replace(/\.glb$/, '')
      const aside = await fs.readdir(`${server.scansDir}/${REPLACED_DIR}`).catch(() => [] as string[])
      assertEquals(aside.filter((name) => name.startsWith(base)), [], 'and so is the copy it replaced')
    })

    await t.test('withdrawal with withScans=1 while a scan made from the session may still be arriving: pending until it is not', async () => {
      const opened = await server.post('/sessions', calls.sessionCreate.request.example)
      assertReply(opened, calls.sessionCreate, 'POST /sessions')
      const id = opened.json<{ sessionId: string }>().sessionId
      const frame = await server.request('POST', `/sessions/${id}/keyframes`, { body: keyframeForm(keyframeMeta.example, 0) })
      assertEquals(frame.status, 200, frame.text)
      // A scan being stored now: its bytes written a moment ago, no sidecar yet, so it may be this session's
      // (server/world/scan_store.ts writes the bytes, then the sidecar, then renames the .part).
      const part = `${server.scansDir}/1764670531000_ios-scan-arriving.glb${PART_SUFFIX}`
      await fs.writeFile(part, new Uint8Array(16))
      try {
        const path = `/sessions/${id}?withScans=${calls.withdrawal.request.query!['withScans']}`
        const first = await server.request('DELETE', path)
        assert(calls.withdrawal.reply.pending!.includes(first.status), `DELETE ${path} answered ${first.status}: ${first.text}`)
        assertEquals(first.json<{ pending?: boolean }>().pending, true)
        assertEquals((await server.get(`/sessions/${id}`)).status, 404, 'the session\'s own frames went at once')
        const again = await server.request('DELETE', path)
        assert(calls.withdrawal.reply.pending!.includes(again.status), `asked again while it may still arrive: ${again.status}`)
        // Untouched for longer than PART_WRITE_QUIET_MS, the .part was cut off by a crash: it will never be a scan.
        const old = new Date(Date.now() - 2 * PART_WRITE_QUIET_MS)
        await fs.utimes(part, old, old)
        assertEquals((await server.request('DELETE', path)).status, 404, 'nothing is left of it')
      } finally {
        await fs.rm(part, { force: true })
      }
    })
  } catch (error) {
    throw new Error(`${String(error)}\n${server.log()}`, { cause: error })
  } finally {
    await server.stop()
  }
})

test('with sign-in on: the open routes answer anyone, the guarded ones need a session, and whoami says whose it is', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    assertReply(await server.get('/health'), calls.health, 'GET /health with sign-in on')
    const status = await server.get('/authenticate/status')
    assertReply(status, calls.status, 'GET /authenticate/status with sign-in on')
    assertEquals(status.json(), { enabled: true })

    const guarded: Array<[string, string]> = [
      ['POST', '/sessions'],
      ['POST', '/sessions/sess-6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b/keyframes'],
      ['POST', '/sessions/sess-6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b/finalize'],
      ['GET', '/sessions/sess-6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b'],
      ['GET', '/sessions/sess-6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b/keyframes/kf-00000.jpg'],
      ['POST', '/upload-scan'],
      ['POST', '/infer'],
      ['DELETE', '/scans/1764670530000_ios-scan-2026-12-02T10-15-30.glb'],
      ['DELETE', '/sessions/sess-6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b'],
    ]
    for (const fixture of Object.values(calls)) {
      if (fixture.request.signIn !== 'guarded') continue
      const [first] = fixture.call.split(',')
      assert(guarded.some(([method, path]) => first!.startsWith(`${method} `) && pathMatches(first!.slice(method.length + 1), path)), `${fixture.call} is tried below`)
    }
    for (const [method, path] of guarded) {
      assertEquals((await server.request(method, path)).status, 401, `${method} ${path} without a session`)
    }

    const anonymous = await server.get('/authenticate/whoami')
    assert(calls.whoami.reply.refused!.includes(anonymous.status), `whoami without a session answered ${anonymous.status}`)
    const bearer = await companionSession()
    const known = await server.get('/authenticate/whoami', { bearer })
    assertReply(known, calls.whoami, 'GET /authenticate/whoami with a session')
    assertEquals((await server.post('/sessions', {}, { bearer })).status, 201, 'the same session opens a capture session')
  } finally {
    await server.stop()
  }
})

/** Whether a fixture's route (`/sessions/:id/keyframes`) matches a path tried (`/sessions/sess-…/keyframes`). */
function pathMatches(route: string, path: string): boolean {
  const pattern = route.trim()
    .replace(/kf-NNNNN\.jpg/, 'kf-\\d{5}\\.jpg')
    .replace(/:[a-zA-Z]+/g, '[^/]+')
  return new RegExp(`^${pattern}$`).test(path)
}
