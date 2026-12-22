/**
 * The frames of a scan's tag nodes in the GLB the editor draws (TAM-2, server/world/scan_tag_frames.ts): what the Memory
 * push places a moved tag with.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/scan_tag_frames.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Document, NodeIO } from '@gltf-transform/core'
import { glbJson, readScanTagFrames, tagFramesOf } from '../../../server/world/scan_tag_frames.ts'
import { composeMat4 } from '../../../src/shared/object-move.ts'
import { mat4Close } from '../../../src/world/mat4.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/**
 * Tags in both shapes under a moved group, a labelled child under one, and an older scan's tag keyed by its name. With
 * `note`, the scene's extras hold a text that many characters long.
 */
async function glb(note = 0): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const primitive = (mode: 0 | 1 | 4) => doc.createPrimitive().setMode(mode)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer))
  const mesh = (mode: 0 | 1 | 4) => doc.createMesh().addPrimitive(primitive(mode))
  const group = doc.createNode('Detections').setTranslation([0, 1, 0])
  // An upload's tag: it holds its box, with the wireframe (lines) and a labelled part under it.
  group.addChild(doc.createNode('table_001').setMesh(mesh(4)).setTranslation([1, 0, 2])
    .setExtras({ label: 'table', objectId: 'b7e1c2d4-0f3a-4c5b-9e8d-7a6b5c4d3e2f' })
    .addChild(doc.createNode().setMesh(mesh(1)))
    .addChild(doc.createNode('leg').setExtras({ label: 'leg', objectId: 'leg-1' })))
  // An optimized scan's tag: its box hoisted into a child with a dequantization scale, after the wireframe.
  group.addChild(doc.createNode('sofa_002').setTranslation([3, 0, 0]).setRotation([0, Math.SQRT1_2, 0, Math.SQRT1_2])
    .setExtras({ label: 'sofa', objectId: 'sofa_002' })
    .addChild(doc.createNode().setMesh(mesh(1)).setScale([0.8, 0.8, 0.8]))
    .addChild(doc.createNode().setMesh(mesh(4)).setScale([0.8, 0.8, 0.8])))
  // A scan exported before objectIds: no objectId, keyed by its node name.
  group.addChild(doc.createNode('Lamp_003').setExtras({ label: 'lamp' }).setTranslation([0, 0, -1]))
  const scene = doc.createScene('scan').addChild(group)
  if (note > 0) scene.setExtras({ note: 'x'.repeat(note) })
  return new NodeIO().writeBinary(doc)
}

test('glbJson reads the JSON chunk of a GLB and nothing else', async () => {
  assert.ok(glbJson(await glb())?.['nodes'])
  assert.equal(glbJson(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4])), null)
  assert.equal(glbJson(new TextEncoder().encode('{"nodes": []}')), null)
})

test('tagFramesOf: each tag node by key, with its parent\'s place, and the hoisted box when it holds none', async () => {
  const frames = tagFramesOf(glbJson(await glb())!)
  assert.deepEqual([...frames.keys()], ['b7e1c2d4-0f3a-4c5b-9e8d-7a6b5c4d3e2f', 'sofa_002', 'Lamp_003'], 'the leg is part of the table, not a tag')
  const group = composeMat4([0, 1, 0], [0, 0, 0, 1], [1, 1, 1])
  const table = frames.get('b7e1c2d4-0f3a-4c5b-9e8d-7a6b5c4d3e2f')!
  assert.ok(mat4Close(table.parent, group, 1e-12))
  assert.ok(mat4Close(table.node, composeMat4([1, 0, 2], [0, 0, 0, 1], [1, 1, 1]), 1e-12))
  assert.equal(table.geometry, null, 'it holds its box: the editor moved it itself')
  const sofa = frames.get('sofa_002')!
  assert.ok(mat4Close(sofa.geometry!, composeMat4([0, 0, 0], [0, 0, 0, 1], [0.8, 0.8, 0.8]), 1e-6), 'the box, not the wireframe')
  assert.equal(frames.get('Lamp_003')!.geometry, null)
})

test('readScanTagFrames reads the GLB the editor draws: the optimizer\'s when the manifest names it', async () => {
  const optimized = await glb()
  const files = new Map<string, Uint8Array | string>([
    ['/scans/room.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4])],
    ['/scans/room.opt.glb', optimized],
    ['/scans/room.manifest.json', JSON.stringify({ artifacts: { optimized: { filename: 'room.opt.glb' } } })],
  ])
  const read = {
    readFile: async (path: string) => {
      const found = files.get(path)
      if (!(found instanceof Uint8Array)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return found
    },
    readTextFile: async (path: string) => {
      const found = files.get(path)
      if (typeof found !== 'string') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return found
    },
  }
  assert.equal((await readScanTagFrames('/scans', 'room.glb', read)).size, 3)
  // A name that is a path out of the scans folder is not followed: the upload is read, which is no GLB here.
  files.set('/scans/room.manifest.json', JSON.stringify({ artifacts: { optimized: { filename: '../other/room.opt.glb' } } }))
  files.set('/other/room.opt.glb', optimized)
  assert.equal((await readScanTagFrames('/scans', 'room.glb', read)).size, 0)
  // No manifest: the upload.
  files.delete('/scans/room.manifest.json')
  files.set('/scans/room.glb', optimized)
  const frames = await readScanTagFrames('/scans', 'room.glb', read)
  assert.ok(mat4Close(frames.get('Lamp_003')!.node, composeMat4([0, 0, -1], [0, 0, 0, 1], [1, 1, 1]), 1e-12))
  assert.ok(!mat4Close(frames.get('Lamp_003')!.parent, IDENTITY, 1e-12))
})

test('readScanTagFrames parses the GLB\'s JSON chunk on a worker, not on the thread that asks', async () => {
  // The Memory push asks on the server's one thread, and a scan's chunk can take seconds to parse.
  const long = 200_000
  const bytes = await glb(long)
  const read = {
    readFile: async () => bytes,
    readTextFile: async (): Promise<string> => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
  }
  const parsedHere: number[] = []
  const parse = JSON.parse
  JSON.parse = function (text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) {
    if (typeof text === 'string' && text.length > long) parsedHere.push(text.length)
    return parse.call(this, text, reviver)
  }
  let frames: Awaited<ReturnType<typeof readScanTagFrames>>
  try {
    frames = await readScanTagFrames('/scans', 'room.glb', read)
  } finally {
    JSON.parse = parse
  }
  assert.deepEqual(parsedHere, [], 'the chunk was not parsed on this thread')
  assert.deepEqual([...frames.keys()].sort(), ['Lamp_003', 'b7e1c2d4-0f3a-4c5b-9e8d-7a6b5c4d3e2f', 'sofa_002'])
  assert.deepEqual(frames, tagFramesOf(glbJson(bytes)!), 'the frames are the ones read here')
  assert.equal(bytes.byteLength > long, true, 'the caller\'s bytes are left as they were')
})
