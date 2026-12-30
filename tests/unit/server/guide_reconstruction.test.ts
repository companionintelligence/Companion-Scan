import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { questCamera, questRoom } from '../../../server/quest_room.ts'
import { reconstructRoom, roomFile } from '../../../server/room/reconstruct.ts'
import { importRoom } from '../../../src/viewer/guide/reconstruction-import.ts'
import { meshQuality } from '../../../src/viewer/guide/reconstruction-geometry.ts'
import { writeSession } from './layers_fixture.ts'

test('Build room to Memory retains measured Quest geometry independently of texture and labels', async (t) => {
  const { meta, finalize } = JSON.parse(
    await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'),
  )
  const sceneGraph = questRoom(finalize.room, [questCamera(meta)])
  assert.ok(typeof sceneGraph !== 'string')
  const scansDir = await mkdtemp(join(tmpdir(), 'guide-reconstruct-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const filename = 'test.glb',
    sessionDir = join(scansDir, 'session')
  const metadata = {
    sceneGraph,
    detections: [
      { label: 'private marker', worldPos: { x: 1, y: 1, z: -2 }, confidence: 0.95, objectId: 'private id' },
    ],
  }
  const read = async () => importRoom(Uint8Array.from(await readFile(join(scansDir, roomFile(filename)))).buffer)
  const result = await reconstructRoom({ scansDir, filename, metadata })
  assert.equal(result.scale, 'estimated-metric')
  await assert.rejects(read, /metric Build room/)
  const file = 'kf-00000.jpg'
  const image = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#ef8060' } })
    .jpeg()
    .toBuffer()
  const intrinsics = { width: 128, height: 96, fx: 92, fy: 90, cx: 62, cy: 46 }
  await writeSession(sessionDir, [{ line: { ...meta, index: 0, file, intrinsics }, files: { [file]: image } }])
  const textured = await reconstructRoom({ scansDir, filename, metadata, sessionDir })
  assert.ok(textured.photo > 0)
  const room = await read()
  assert.equal(room.source, 'planes')
  assert.equal(room.origin, 'import')
  assert.equal(meshQuality(room).triangles, textured.triangles)
  assert.ok(!JSON.stringify(room).includes('private'))
  await reconstructRoom({ scansDir, filename, metadata: { sceneGraph, scaleKind: 'metric' } })
  // The texture pass can reverse winding to face the camera. Compare measured
  // triangles in room space, independent of their ordering and index layout.
  const faces = (mesh: typeof room) => {
    const point = (i: number) => mesh.xyz.slice(i * 3, i * 3 + 3).join(',')
    const triangles = []
    for (let i = 0; i < mesh.indices.length; i += 3)
      triangles.push(
        mesh.indices
          .slice(i, i + 3)
          .map(point)
          .sort(),
      )
    return triangles.sort()
  }
  assert.deepEqual(faces(await read()), faces(room))
})
