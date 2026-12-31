/** A phone's saved walk is built without being asked for: the real save routes and job queue, with a trainer that does nothing. */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { emptyGlb } from './georef_server_support.ts'
import { startServer, type JobRecord, type RunningServer } from './server_core_harness.ts'

const posix = { skip: process.platform === 'win32' }

async function serverWith(t: TestContext, after: string): Promise<RunningServer> {
  const tools = await mkdtemp(join(tmpdir(), 'auto-build-'))
  t.after(() => rm(tools, { recursive: true, force: true }))
  await writeFile(join(tools, 'brush'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  const server = await startServer({
    SCAN_BUILD_AFTER_MIN: after, SPLAT_BACKEND: 'brush', BRUSH_BIN: join(tools, 'brush'), LINGBOT_MAP_PYTHON: 'missing-interpreter',
  })
  t.after(() => server.stop())
  return server
}

async function phoneWalk(server: RunningServer, frames: number): Promise<() => Promise<void>> {
  const { sessionId } = (await server.post('/sessions', {})).json<{ sessionId: string }>()
  const dir = join(server.sessionsDir, sessionId)
  let lines = ''
  for (let index = 0; index < frames; index++) {
    const file = `kf-${String(index).padStart(5, '0')}.jpg`
    await writeFile(join(dir, file), new Uint8Array([255, 216, 255, 217]))
    lines += `${JSON.stringify({ file, index })}\n`
  }
  await writeFile(join(dir, 'keyframes.jsonl'), lines)
  const body = new FormData()
  body.append('file', new Blob([emptyGlb()]), 'room.glb')
  const sent = await server.request('POST', '/upload-scan', { body })
  assert.equal(sent.status, 200, sent.text)
  const { filename } = sent.json<{ filename: string }>()
  return async () => {
    const saved = await server.post(`/sessions/${sessionId}/finalize`, { glbFilename: filename })
    assert.equal(saved.status, 200, saved.text)
  }
}

const builds = async (server: RunningServer): Promise<JobRecord[]> =>
  (await server.get('/worlds/default/jobs')).json<JobRecord[]>().filter((job) => job.type === 'splat-train' || job.type === 'lingbot-map-reconstruct')

async function until(check: () => Promise<boolean>, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

test('a saved walk is trained once, with the tools the server has, however often it is saved', posix, async (t) => {
  const server = await serverWith(t, '0.01')
  assert.equal((await server.get('/capabilities?versions=0')).json<{ buildsAfterMin: number }>().buildsAfterMin, 0.01)
  const save = await phoneWalk(server, 8)
  await save()
  assert.ok(await until(async () => (await builds(server)).length > 0), server.log())
  assert.deepEqual((await builds(server)).map((job) => [job.type, job.payload?.['source']]), [['splat-train', 'auto-build']], 'no 3D model without LingBot-Map')
  await save()
  await new Promise((resolve) => setTimeout(resolve, 2500))
  assert.equal((await builds(server)).length, 1)
})

test('a walk with too few photos is not built, and with SCAN_BUILD_AFTER_MIN=0 none is', posix, async (t) => {
  const short = await serverWith(t, '0.01')
  await (await phoneWalk(short, 3))()
  const off = await serverWith(t, '0')
  assert.equal((await off.get('/capabilities?versions=0')).json<{ buildsAfterMin: null }>().buildsAfterMin, null)
  await (await phoneWalk(off, 8))()
  await new Promise((resolve) => setTimeout(resolve, 2500))
  assert.deepEqual([...await builds(short), ...await builds(off)], [])
})
