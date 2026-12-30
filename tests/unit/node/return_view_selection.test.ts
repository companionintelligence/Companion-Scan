import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, link, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chooseReturns, observedCells, selectFirstPass } from '../../support/select-return-views.mjs'

const cells = (...ids: number[]) => new Set(ids)

test('joint return selection discounts existing coverage and repeated surfaces, with stable ties', () => {
  const pairs = [
    [cells(1, 2, 3), cells(4, 5, 6)],
    [cells(4, 5, 6), cells(1, 2, 3)],
    [cells(8), cells(8)],
  ]
  assert.equal(chooseReturns(cells(), pairs).selected, '000')
  const answer = chooseReturns(cells(1, 2, 3), [pairs[0], [cells(7), cells(4)], pairs[2]])
  assert.equal(answer.selected, '100')
  assert.equal(answer.gains['100'], 5)
  assert.equal(answer.gains['110'], 4)
  assert.equal(Object.keys(answer.gains).length, 8)
})

const intrinsics = { width: 480, height: 360, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }
const observation = {
  pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  intrinsics,
  depth: { width: 480, height: 360, intrinsics, registration: 'color-frame', unit: 'millimetre', encoding: 'raw', type: 'uint16le' },
}

function raster(mm: number) {
  const data = Buffer.alloc(480 * 360 * 2)
  data.writeUInt16LE(mm, 2 * (180 * 480 + 240))
  return data
}

test('observations use axial metric Z, a consistent world frame, and a bounded depth range', () => {
  const cells = observedCells(observation, raster(1000))
  assert.equal(cells.size, 1)
  const moved = structuredClone(observation)
  moved.pose.position.z = 1
  assert.deepEqual(observedCells(moved, raster(2000)), cells)
  assert.equal(observedCells(observation, raster(6001)).size, 0)
  assert.equal(observedCells(observation, raster(0)).size, 0)
  moved.pose.rotation.w = 2
  assert.throws(() => observedCells(moved, raster(1500)))
  assert.throws(() => observedCells(observation, Buffer.alloc(1)))
})

test('first-pass selector works with no score or check paths, preserves photo-depth pairs and rejects mixed runs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'return-view-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
  const photo = Buffer.from('fixture'), other = Buffer.from('other')
  const depth = raster(1000), novel = raster(1500)
  await writeFile(join(dir, 'rgb'), photo)
  await writeFile(join(dir, 'depth'), depth)
  const rows = Array.from({ length: 48 }, (_, index) => {
    const stem = 'kf-' + String(index).padStart(5, '0')
    return {
      ...observation, file: stem + '.jpg', index, epoch: 0, scaleMode: 'webxr-metric',
      arRunId: 'virtual-Test-first', bytes: photo.length, sha256: hash(photo),
      depth: { ...observation.depth, file: stem + '.depth' }, depthSha256: hash(depth),
    }
  })
  const base = join(dir, 'base'), alt = join(dir, 'alt'), output = join(dir, 'out')
  await mkdir(base)
  await mkdir(alt)
  for (const row of rows) {
    await link(join(dir, 'rgb'), join(base, row.file))
    await link(join(dir, 'depth'), join(base, row.depth.file))
    if (row.index === 43) {
      await writeFile(join(alt, row.file), other)
      await writeFile(join(alt, row.depth.file), novel)
    } else if (row.index === 42 || row.index === 44) {
      await link(join(dir, 'rgb'), join(alt, row.file))
      await link(join(dir, 'depth'), join(alt, row.depth.file))
    }
  }
  const save = (folder: string) => writeFile(join(folder, 'keyframes.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await save(base)
  rows[43].bytes = other.length
  rows[43].sha256 = hash(other)
  rows[43].depthSha256 = hash(novel)
  await save(alt)
  assert.equal((await selectFirstPass(base, alt, 'Test', output)).selected, '010')
  assert.deepEqual(await readFile(join(output, rows[43].file)), other)
  assert.deepEqual(await readFile(join(output, rows[43].depth.file)), novel)
  rows[42].epoch = 1
  await save(alt)
  await assert.rejects(selectFirstPass(base, alt, 'Test', join(dir, 'epoch')))
  rows[42].epoch = 0
  rows[42].depthSha256 = hash(novel)
  await save(alt)
  await assert.rejects(selectFirstPass(base, alt, 'Test', join(dir, 'hash')))
})
