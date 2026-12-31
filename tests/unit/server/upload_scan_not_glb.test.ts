/**
 * POST /upload-scan keeps only a binary glTF 2.0 file as a scan. A file that isn't one (a 404 page saved as `.glb`, text,
 * an empty or cut-off file, a glTF 1.0 binary) is refused with a 400 that says why, and nothing is stored or queued:
 * no scan in /scans and no optimize job. A real binary glTF is kept as before.
 *
 * Run: node --test tests/unit/server/upload_scan_not_glb.test.ts
 */
import { test } from 'node:test'
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { emptyGlb } from './georef_server_support.ts'
import { isBinaryGltf2 } from '../../../server/glb_header.ts'

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>

/** emptyGlb with its version field set to 1. */
function glbVersion1(): Uint8Array<ArrayBuffer> {
  const bytes = emptyGlb()
  new DataView(bytes.buffer).setUint32(4, 1, true)
  return bytes
}

async function upload(server: RunningServer, bytes: Uint8Array<ArrayBuffer>, name: string) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify({ scanName: name }))
  return server.request('POST', '/upload-scan', { body: form })
}

test('isBinaryGltf2 takes the glTF 2.0 header and nothing else', () => {
  assert(isBinaryGltf2(emptyGlb()), 'a binary glTF 2.0')
  assert(!isBinaryGltf2(encode('404 Not Found')), 'a 404 page')
  assert(!isBinaryGltf2(new Uint8Array(0)), 'no bytes')
  assert(!isBinaryGltf2(emptyGlb().slice(0, 8)), 'a header cut short')
  assert(!isBinaryGltf2(emptyGlb().slice(0, 16)), 'a file cut off after its header')
  assert(!isBinaryGltf2(glbVersion1()), 'a glTF 1.0 binary')
  assert(!isBinaryGltf2(encode(JSON.stringify({ asset: { version: '2.0' } }))), 'a .gltf JSON file')
  const offset = new Uint8Array(4 + emptyGlb().length)
  offset.set(emptyGlb(), 4)
  assert(isBinaryGltf2(offset.subarray(4)), 'a view that starts inside its buffer')
})

test('the upload route refuses a file that is not a binary glTF 2.0 and keeps nothing of it', async () => {
  const server = await startServer()
  try {
    for (const [bytes, name] of [
      [encode('404 Not Found'), 'not-found.glb'],
      [new Uint8Array(0), 'empty.glb'],
      [glbVersion1(), 'version-one.glb'],
      [emptyGlb().slice(0, 16), 'cut-off.glb'],
    ] as const) {
      const reply = await upload(server, bytes, name)
      assertEquals(reply.status, 400, `${name}: ${reply.text}`)
      assertStringIncludes(reply.text, 'not a glTF 2.0 binary')
    }
    const scans = (await server.get('/scans')).text
    for (const name of ['not-found', 'empty', 'version-one', 'cut-off']) assert(!scans.includes(name), `${name} is not listed: ${scans}`)
    assertEquals((await server.get('/jobs')).json<unknown[]>().length, 0, 'no optimize job was queued')

    const kept = await upload(server, emptyGlb(), 'real.glb')
    assertEquals(kept.status, 200, kept.text)
    assertStringIncludes(kept.json<{ filename: string }>().filename, 'real.glb')
  } finally {
    await server.stop()
  }
})
