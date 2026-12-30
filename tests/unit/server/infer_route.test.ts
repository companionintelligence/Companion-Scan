/**
 * POST /infer on the real server: the form's `mode` and `label` (0.2.2). With the mock engine, a detect request answers
 * every object with its attributes, and a describe request one object covering the image; a mode that is not one is a
 * 400. With an engine that only finds boxes (Grounding DINO, here a stand-in on this machine), a describe request is a
 * 501 that says why, so the editor can say it rather than show nothing. POST /infer/describe-local, which a headset sends a
 * pinched object's picture to, is describe by a local model only, behind the same sign-in guard.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { mockAttributes, NO_PEOPLE_RULE } from '../../../server/inference.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { CORE_LABELS, STREET_LABELS, type RawDetection } from '../../../server/prompt.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { test } from 'node:test'

const ROOM = await fs.readFile(new URL('public/test-fixtures/room.jpg', REPO_ROOT))

function infer(server: RunningServer, fields: Record<string, string> = {}, path = '/infer') {
  const form = new FormData()
  form.append('image', new Blob([ROOM], { type: 'image/jpeg' }), 'capture.jpg')
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  return server.request('POST', path, { body: form })
}

const DESCRIBE_LOCAL = '/infer/describe-local'

test('/infer with the mock engine: detect gives attributes, describe one object, and a mode that is not one is a 400', async (t) => {
  const server = await startServer()
  try {
    await t.test('detect, the default, answers each object with its attributes', async () => {
      const reply = await infer(server)
      assertEquals(reply.status, 200, reply.text)
      const detections = reply.json<RawDetection[]>()
      assertEquals(detections.map((d) => d.label).sort(), ['sofa', 'table', 'tv'])
      for (const det of detections) assertEquals(det.attributes, mockAttributes(det.label))
      assertEquals((await infer(server, { mode: 'detect' })).json<RawDetection[]>(), detections)
    })

    await t.test('describe answers the object the label names, covering the whole image, with every attribute', async () => {
      const reply = await infer(server, { mode: 'describe', label: 'the sofa by the window' })
      assertEquals(reply.status, 200, reply.text)
      const [sofa, ...rest] = reply.json<RawDetection[]>()
      assertEquals(rest, [])
      assertEquals([sofa!.label, sofa!.bbox], ['sofa', [0, 0, 1, 1]])
      assertEquals(sofa!.attributes, mockAttributes('sofa', true))
      assert(reply.headers.get('x-inference-ms'), 'timed like a detection')
      assertEquals(server.log().includes('the sofa by the window'), false, 'the label is not logged')
    })

    await t.test('describe-local describes, whatever mode the form names', async () => {
      const reply = await infer(server, { mode: 'detect', label: 'sofa' }, DESCRIBE_LOCAL)
      assertEquals(reply.status, 200, reply.text)
      assertEquals(reply.json<RawDetection[]>().map((d) => [d.label, d.bbox]), [['sofa', [0, 0, 1, 1]]])
    })

    await t.test('describe-local leaves no copy of the picture in any folder of the server', async () => {
      assertEquals((await infer(server, { label: 'sofa' }, DESCRIBE_LOCAL)).status, 200)
      // From the middle of the file: every JPEG starts alike.
      const part = ROOM.subarray(ROOM.length >> 1, (ROOM.length >> 1) + 256)
      for (const entry of await fs.readdir(server.root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue
        const bytes = await fs.readFile(path.join(entry.parentPath, entry.name))
        assertEquals(bytes.includes(part), false, `${entry.name} holds part of the picture`)
      }
    })

    await t.test('a mode that is not detect or describe, or a label too long, is a 400 that says so', async () => {
      const bad = await infer(server, { mode: 'segment' })
      assertEquals(bad.status, 400)
      assertEquals(bad.json<{ error: string; code: string }>(), { error: 'mode must be detect or describe', code: 'bad-request' })
      assertEquals((await infer(server, { mode: 'describe', label: 'x'.repeat(201) })).status, 400)
    })
  } finally {
    await server.stop()
  }
})

test('/infer with an engine that only finds boxes answers describe with a 501 and the reason', async () => {
  // A Grounding DINO service on this machine that is ready and finds nothing.
  const prompts: string[] = []
  const gdino = await serveFetch(async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/health') return Response.json({ ready: true, state: 'ready', model: 'stand-in' })
    prompts.push((await req.json() as { prompt: string }).prompt)
    return Response.json({ frame_width: 640, frame_height: 480, detections: [] })
  })
  const server = await startServer({ INFERENCE_MODE: 'grounding-dino', GDINO_URL: gdino.url })
  try {
    const detect = await infer(server)
    assertEquals(detect.status, 200, `${detect.text}\n${server.log()}`)
    assertEquals(detect.json<RawDetection[]>(), [])
    assertEquals((await infer(server, { profile: 'street' })).status, 200)
    const invalid = await infer(server, { profile: '__proto__' })
    assertEquals(invalid.status, 400)
    assertEquals(invalid.json<{ code: string }>().code, 'bad-request')
    assertEquals(prompts, [CORE_LABELS.join(', '), STREET_LABELS.join(', ')])
    const describe = await infer(server, { mode: 'describe', label: 'chair' })
    assertEquals(describe.status, 501, describe.text)
    assertEquals(describe.json<{ code: string }>().code, 'describe-unsupported')
    assertStringIncludes(describe.json<{ error: string }>().error, 'INFERENCE_MODE=ollama')
  } finally {
    await server.stop()
    await gdino.close()
  }
})

test('/infer/describe-local refuses an Ollama cloud model, and the picture goes to none', async () => {
  // Stands in for Ollama with a cloud model that only its /api/tags entry gives away, and counts the pictures sent on.
  let pictures = 0
  const ollama = await serveFetch(async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/api/tags') return Response.json({ models: [{ name: 'gemma4:31b', remote_host: 'https://ollama.com:443' }] })
    const body = await req.json() as { images?: string[]; messages?: Array<{ images?: string[] }> }
    if (body.images?.length || body.messages?.some((message) => message.images?.length)) pictures++
    const answer = JSON.stringify({ label: 'mug', confidence: 0.9 })
    return Response.json(path === '/api/chat' ? { message: { content: answer } } : { response: answer, done_reason: 'stop' })
  })
  const server = await startServer({ INFERENCE_MODE: 'ollama', OLLAMA_HOST: ollama.url, OLLAMA_MODEL: 'gemma4:31b' })
  try {
    const refused = await infer(server, { label: 'cup' }, DESCRIBE_LOCAL)
    assertEquals(refused.status, 501, `${refused.text}\n${server.log()}`)
    assertEquals(refused.json<{ code: string }>().code, 'cloud-model')
    assertEquals(pictures, 0, 'the picture went to no model')
    const asked = await infer(server, { mode: 'describe', label: 'cup' })
    assertEquals(asked.status, 200, `the editor may still use it: ${asked.text}`)
    assertEquals(pictures, 1)
  } finally {
    await server.stop()
    await ollama.close()
  }
})

test('/infer/describe-local tells the model to say nothing of a person, and the editor\'s describe does not', async () => {
  // Stands in for Ollama with a local model, and records the prompt that goes with each picture.
  const prompts: string[] = []
  const ollama = await serveFetch(async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/api/tags') return Response.json({ models: [{ name: 'qwen3-vl:4b' }] })
    const body = await req.json() as { prompt?: string; images?: string[]; messages?: Array<{ content?: string; images?: string[] }> }
    const message = body.messages?.find((m) => m.images?.length)
    if (body.images?.length || message) prompts.push(message?.content ?? body.prompt ?? '')
    const answer = JSON.stringify({ label: 'mug', confidence: 0.9 })
    return Response.json(path === '/api/chat' ? { message: { content: answer } } : { response: answer, done_reason: 'stop' })
  })
  const server = await startServer({ INFERENCE_MODE: 'ollama', OLLAMA_HOST: ollama.url, OLLAMA_MODEL: 'qwen3-vl:4b' })
  try {
    assertEquals((await infer(server, { label: 'cup' }, DESCRIBE_LOCAL)).status, 200, server.log())
    assertEquals((await infer(server, { mode: 'describe', label: 'cup' })).status, 200, server.log())
    assertEquals(prompts.map((prompt) => prompt.includes(NO_PEOPLE_RULE)), [true, false])
  } finally {
    await server.stop()
    await ollama.close()
  }
})

test('/infer/describe-local sits behind the same sign-in guard as /infer', async () => {
  const server = await startServer({ SCAN_REQUIRE_AUTH: '1' })
  try {
    for (const path of ['/infer', DESCRIBE_LOCAL]) assertEquals((await infer(server, {}, path)).status, 401, path)
  } finally {
    await server.stop()
  }
})
