import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readProposal, MAX_ROOM_BYTES } from '../../../src/viewer/proposal/model.ts'

// Two synthetic planes produced by the Python room writer with an RGB gradient atlas.
const fixture = readFileSync(new URL('../../fixtures/room-proposal.glb', import.meta.url))
const raw = () => Uint8Array.from(fixture).buffer
const start = 28 + fixture.readUInt32LE(12)
const bound = new TextDecoder().decode(fixture.subarray(20, start - 8))

function mutate(edit: (doc: ReturnType<typeof JSON.parse>) => void) {
  const doc = JSON.parse(bound)
  edit(doc)
  const json = JSON.stringify(doc)
  const segment = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4))
  const bytes = Buffer.concat([fixture.subarray(0, 20), segment, fixture.subarray(start - 8)])
  bytes.writeUInt32LE(bytes.byteLength, 8)
  bytes.writeUInt32LE(segment.byteLength, 12)
  return Uint8Array.from(bytes).buffer
}

test('a local edit preserves fixed surfaces, atlas, schema and original local coordinates', async () => {
  const model = readProposal(raw())
  assert.deepEqual(
    model.parts.map((part) => part.editable),
    [false, true],
  )
  const copy = await model
    .copy([
      [0, 0, 0],
      [0.5, -1, 2],
    ])
    .arrayBuffer()
  const opened = readProposal(copy)
  assert.deepEqual(opened.parts[0], model.parts[0])
  assert.deepEqual(opened.parts[1].position, [0.5, -1.5, 1.5])
  assert.deepEqual(model.parts[1].position, [0, -0.5, -0.5])
  assert.deepEqual(
    new Uint8Array(copy, 28 + new DataView(copy).getUint32(12, true)),
    new Uint8Array(raw(), start),
  )
  assert.throws(() =>
    model.copy([
      [1, 0, 0],
      [0, 0, 0],
    ]),
  )
  assert.throws(() =>
    model.copy([
      [0, 0, 0],
      [NaN, 0, 0],
    ]),
  )
  assert.throws(() => model.copy([[0, 0, 0]]))
})

test('the proposal reader accepts only bounded local content from the fixed GLB contract', () => {
  for (const corrupt of [
    (d: any) => {
      d.scenes[0].extras.measured = true
    },
    (d: any) => {
      d.scenes[0].extras.schema = 'anything'
    },
    (d: any) => {
      d.nodes[0].extras.editable = true
    },
    (d: any) => {
      d.nodes[0].children = [0]
    },
    (d: any) => {
      d.nodes[0].name = 'A private name'
    },
    (d: any) => {
      d.nodes[1].translation = [0, 1e100, 0]
    },
    (d: any) => {
      d.images[0].uri = 'https://example.invalid/image.png'
    },
    (d: any) => {
      d.buffers[0].uri = 'file:///local'
    },
    (d: any) => {
      d.bufferViews[0].byteOffset = -1
    },
    (d: any) => {
      d.bufferViews[1].byteLength += 4
    },
    (d: any) => {
      d.accessors[0].count = 120003
    },
    (d: any) => {
      d.meshes[1].primitives[0].attributes.POSITION = 0
    },
    (d: any) => {
      d.materials[0].extensions.KHR_texture_transform = {}
    },
  ])
    assert.throws(() => readProposal(mutate(corrupt)))
  assert.throws(() => readProposal(raw().slice(0, -4)))
  assert.throws(() => readProposal(new ArrayBuffer(MAX_ROOM_BYTES + 1)))
  const nonFinite = raw()
  new DataView(nonFinite).setFloat32(start, NaN, true)
  assert.throws(() => readProposal(nonFinite))
  const issue = raw()
  const doc = JSON.parse(bound)
  new DataView(issue).setUint32(start + doc.bufferViews.at(-1).byteOffset + 16, 32768)
  assert.throws(() => readProposal(issue))
})

test('only a finite local camera frame travels with the edited copy', async () => {
  const view = { eye: [1, 0, 2], target: [1, 0, 0], up: [0, 1, 0], aspect: 1.6, fov: 55 }
  const framed = (data: object) => mutate((doc) => { doc.scenes[0].extras.view = data })
  const model = readProposal(framed(view))
  assert.deepEqual(model.view, view)
  const copy = model.copy([[0, 0, 0], [1, 0, 0]])
  assert.deepEqual(readProposal(await copy.arrayBuffer()).view, view)
  assert.throws(() => readProposal(framed({ ...view, fov: 0 })))
  assert.throws(() => readProposal(framed({ ...view, eye: view.target })))
  assert.throws(() => readProposal(framed({ ...view, up: [0, 0, 1] })))
  assert.throws(() => readProposal(framed({ ...view, gps: [0, 0] })))
})
