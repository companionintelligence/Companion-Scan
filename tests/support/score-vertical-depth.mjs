// Diagnostics only. Cast from the centre of the original walk, where a camera
// looking out from the ring never sees the floor or ceiling directly.
// Usage: node tests/support/score-vertical-depth.mjs ROOMS RGBD MODELS NEW_OUTPUT [--offsets | --extra | --tilted]
// Input GLBs must come from replay-fused-depth.py. Only the scorer sees the
// simulator mesh. It cannot add surfaces to a capture or alter a saved scan.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import sharp from 'sharp'
import { Matrix4, Vector3 } from 'three'
import { asFaces, boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { depthBuffer } from '../../scripts/lib/simulator-surface.mjs'
import { extraProbes, offsetProbes, tiltedFloorProbes } from './offset-probes.mjs'

const [rooms, walks, models, output, option] = process.argv.slice(2)
assert(process.argv.length <= 7 && [undefined, '--offsets', '--extra', '--tilted'].includes(option),
  'Expected --offsets, --extra, --tilted or no option')
const group = option ? option.slice(2) : 'vertical'
assert(rooms && walks && models && output, 'Expected ROOMS RGBD MODELS NEW_OUTPUT')
await mkdir(output)
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
const result = {}
for (const dir of await readdir(rooms, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue
  const room = dir.name
  const data = await boundedFile(join(walks, room, 'first', 'keyframes.jsonl'), 4 << 20)
  const lines = data.toString().trim().split('\n')
  const rows = lines.slice(0, 18).map(JSON.parse)
  assert.equal(rows.length, 18)
  const centre = new Vector3()
  const { intrinsics } = rows[0]
  for (const [index, row] of rows.entries()) {
    assert.equal(row.arRunId, 'virtual-' + room + '-first')
    assert.equal(row.index, index)
    assert.deepEqual(row.intrinsics, intrinsics)
    const { x, y, z } = row.pose.position
    assert([x, y, z].every(Number.isFinite))
    centre.add(new Vector3(x, y, z))
  }
  centre.divideScalar(rows.length)
  const { width: w, height: h } = intrinsics
  assert(w === 480 && h === 360)
  assert([intrinsics.fx, intrinsics.fy].every(v => v > 0 && Number.isFinite(v)))
  assert([intrinsics.cx, intrinsics.cy].every(Number.isFinite))
  const reference = asFaces(JSON.parse(await boundedFile(join(rooms, room, 'room.json'), 64 << 20)).mesh)
  assert(reference.length, 'Missing simulator geometry')
  const doc = await io.readBinary(await boundedFile(join(models, room, 'room.glb'), 128 << 20))
  // A timed-out checkpoint still has a valid Fused depth scene. Standalone
  // scorers may see only the GLB, without its original summary.json.
  assert.equal(doc.getRoot().getExtras().roomReconstruction?.depthFallback, undefined,
    room + ': incomplete depth refinement. Cannot score a preview.')
  const scene = doc.getRoot().listScenes().find(s => s.getName() === 'Fused depth')
  assert(scene && scene.listChildren().length === 1, 'Missing or ambiguous fused layer in ' + room)
  const node = scene.listChildren()[0]
  assert.deepEqual(node.getWorldMatrix(), new Matrix4().elements)
  const primitives = node.getMesh().listPrimitives()
  assert.equal(primitives.length, 1)
  const [surface] = primitives
  assert.equal(surface.getMode(), 4)
  const actual = asFaces({
    positions: surface.getAttribute('POSITION').getArray(),
    indices: surface.getIndices().getArray(),
  })
  const scores = { centre: centre.toArray() }
  const probes = group === 'extra' ? extraProbes(lines.map(JSON.parse), centre)
    : group === 'tilted' ? tiltedFloorProbes(lines.map(JSON.parse), centre)
    : group === 'offsets' ? offsetProbes(rows, centre)
    : [
        ['down', centre, new Matrix4().makeRotationX(-Math.PI / 2)],
        ['up', centre, new Matrix4().makeRotationX(Math.PI / 2)],
      ]
  for (const [direction, origin, rotation] of probes) {
    const m = rotation.setPosition(origin).transpose().elements
    const camera = { ...intrinsics, w, h, position: origin.toArray(), transform: [0, 4, 8, 12].map(i => m.slice(i, i + 4)) }
    const truth = depthBuffer(reference, camera)
    const rendered = depthBuffer(actual, camera)
    const pixels = Buffer.alloc(w * h * 3)
    const stats = { measured: 0, missing: 0, within5cm: 0, over10cm: 0, between: 0 }
    for (let i = 0; i < w * h; i++) {
      let rgb = [22, 32, 43]
      if (truth[i] >= 0.1 && truth[i] <= 6) {
        stats.measured++
        const error = Math.abs(truth[i] - rendered[i])
        if (!Number.isFinite(rendered[i])) {
          stats.missing++
          rgb = [244, 100, 87]
        } else if (error <= 0.05) {
          stats.within5cm++
          rgb = [53, 185, 161]
        } else if (error > 0.1) {
          stats.over10cm++
          rgb = [197, 136, 255]
        } else {
          stats.between++
          rgb = [253, 201, 89]
        }
      }
      pixels.set(rgb, 3 * i)
    }
    assert(stats.measured > 0, 'No reference pixels within the scoring range')
    assert.equal(stats.measured, stats.missing + stats.within5cm + stats.over10cm + stats.between)
    scores[direction] = stats
    await sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png().toFile(join(output, room + '-' + direction + '.png'))
  }
  result[room] = scores
  console.log(room, ...probes.map(([id]) => scores[id].missing))
}
assert(Object.keys(result).length, 'No simulator rooms found')
await writeFile(join(output, group + '.json'), JSON.stringify(result, null, 2))
