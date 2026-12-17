/**
 * POST /infer on the real server: the form's `mode` and `label` (0.2.2). With the mock engine, a detect request answers
 * every object with its attributes, and a describe request one object covering the image; a mode that is not one is a
 * 400. With an engine that only finds boxes (Grounding DINO, here a stand-in on this machine), a describe request is a
 * 501 that says why, so the editor can say it rather than show nothing.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { mockAttributes } from '../../../server/inference.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { CORE_LABELS, STREET_LABELS, type RawDetection } from '../../../server/prompt.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const ROOM = await fs.readFile(new URL('public/test-fixtures/room.jpg', REPO_ROOT))

function infer(server: RunningServer, fields: Record<string, string> = {}) {
  const form = new FormData()
  form.append('image', new Blob([ROOM], { type: 'image/jpeg' }), 'capture.jpg')
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  return server.request('POST', '/infer', { body: form })
}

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
