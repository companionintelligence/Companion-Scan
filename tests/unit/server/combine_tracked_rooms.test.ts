import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { combineTrackedRooms, placeCamera } from '../../../scripts/combine-tracked-rooms.mjs'

test('a room fit rotates both the camera position and optical axis, with no pitch correction', () => {
  const q = Math.SQRT1_2
  const placed = placeCamera(
    { yaw: Math.PI / 2, x: 2, y: 0.5, z: 4 },
    { position: { x: 1, y: 1, z: -1 }, rotation: { x: 0, y: -q, z: 0, w: q } },
  )
  assert.ok(Math.abs(placed.position.x - 1) < 1e-8)
  assert.equal(placed.position.y, 1.5)
  assert.equal(placed.position.z, 3)
  assert.ok(Math.abs(placed.rotation.y) < 1e-8 && Math.abs(placed.rotation.w - 1) < 1e-8)
})

test('symmetric rooms need matching points and valid source frames to bake one new textured model', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'two-walks-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const fixture = JSON.parse(
    await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'),
  )
  const dirs = [join(tmp, 'fixed'), join(tmp, 'moving')],
    out = join(tmp, 'new')
  const args = ['--fixed', dirs[0], '--moving', dirs[1], '--out', out]
  const name = 'kf-00000.jpg'
  const anchors = []
  const rooms = []
  const paths = []
  for (const [i, folder] of dirs.entries()) {
    const epoch = 7 + i
    const room = structuredClone(fixture.finalize.room)
    room.epoch = epoch
    // In the second capture local (x, y, z) = (-z+5, y+1, x+2).
    if (i)
      for (const plane of room.planes) {
        plane.corners = plane.corners.map(([x, y, z]: number[]) => [-z + 5, y + 1, x + 2])
      }
    const pos = i ? [6, 2.6, 4] : [1.5, 1.6, -1]
    const q = i ? [0, -Math.SQRT1_2, 0, Math.SQRT1_2] : [0, 0, 0, 1]
    const pose = {
      position: { x: pos[0], y: pos[1], z: pos[2] },
      rotation: { x: q[0], y: q[1], z: q[2], w: q[3] },
    }
    const intrinsics = { width: 128, height: 96, fx: 80, fy: 80, cx: 64, cy: 48 }
    const dir = join(folder, 'sess-meta-posed')
    await mkdir(dir, { recursive: true })
    const bytes = await sharp({
      create: { width: 128, height: 96, channels: 3, background: i ? '#093042' : '#677575' },
    })
      .jpeg()
      .toBuffer()
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const meta = { index: 0, file: name, epoch, pose, intrinsics }
    await writeFile(join(dir, name), bytes)
    await writeFile(join(dir, 'keyframes.jsonl'), JSON.stringify(meta))
    await writeFile(
      join(folder, 'replay.json'),
      JSON.stringify({
        name: 'Room',
        simulated: true,
        source: 'Meta XR Simulator',
        trainingEye: 'left',
        heldOutEye: 'right',
        poses: 1,
      }),
    )
    await writeFile(
      join(folder, 'expected.json'),
      JSON.stringify({
        reference: [
          {
            left: { ...intrinsics, w: 128, h: 96, sha256, eye: 'left', position: pos, rotation: q },
            right: { eye: 'right', sha256: '0'.repeat(64) },
          },
        ],
      }),
    )
    const path = join(folder, 'room.json')
    await writeFile(path, JSON.stringify(room))
    anchors.push({
      label: 'Sync point',
      epoch,
      position: i ? { x: 5, y: 1, z: 2 } : { x: 0, y: 0, z: 0 },
      forward: i ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 },
    })
    rooms.push(room)
    paths.push(path)
  }
  await assert.rejects(combineTrackedRooms(args), /ambiguous/)
  for (const [i, room] of rooms.entries()) {
    room.syncAnchor = anchors[i]
    await writeFile(paths[i], JSON.stringify(room))
  }
  const report = await combineTrackedRooms(args)
  assert.ok(report.fit)
  assert.equal(report.fit.method, 'sync point')
  assert.ok(Math.abs(report.fit.yaw - Math.PI / 2) < 1e-8)
  assert.equal(report.fit.y, -1)
  assert.equal(report.verified, true)
  assert.equal(report.cameras, 2)
  assert.deepEqual(report.acceptedViews, [1, 1])
  assert.deepEqual((await readdir(out)).sort(), ['report.json', 'room.glb'])
  assert.deepEqual(JSON.parse(await readFile(paths[1], 'utf8')), rooms[1])
  await assert.rejects(combineTrackedRooms(args), { code: 'EEXIST' })
  const again = [...args.slice(0, -1), join(tmp, 'retry')]
  await writeFile(join(dirs[0], 'sess-meta-posed', name), 'bad JPEG')
  await assert.rejects(combineTrackedRooms(again), /does not match/)
  await assert.rejects(readdir(again.at(-1)!), { code: 'ENOENT' })
  rooms[1].epoch++
  await writeFile(paths[1], JSON.stringify(rooms[1]))
  await assert.rejects(combineTrackedRooms(again), /Mixed tracking/)
})
