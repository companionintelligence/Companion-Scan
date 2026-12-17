import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readObjectTracks } from '../../../server/agent_mcp/object_tracks.ts'

function binary(padding = 0) {
  const tracking = {
    version: 1,
    source: 'WildTrack3D',
    status: 'completed',
    note: 'do not return',
    tracks: [
      {
        epoch: 0,
        id: 'wt-0-0-0',
        label: 'Chair',
        motion: 'uncertain',
        observations: [
          { frame: 1, timeMs: 140, center: [1, 1, 1], size: [1, 1, 1], rotation: [0, 0, 0, 1], score: 0.75 },
        ],
      },
    ],
  }
  const metadata = JSON.stringify({
    extras: { roomReconstruction: { version: 1, epoch: 0, tracking, scale: 'metric', secret: 'omit' } },
    padding: ' '.repeat(padding),
  })
  const size = Math.ceil(metadata.length / 4) * 4
  const glb = Buffer.alloc(20 + size + 12)
  glb.writeUInt32LE(0x46546c67)
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(size, 12)
  glb.writeUInt32LE(0x4e4f534a, 16)
  glb.write(metadata.padEnd(size), 20)
  glb.writeUInt32LE(4, 20 + size)
  glb.writeUInt32LE(0x004e4942, 24 + size)
  return glb
}

test('read only the generated room header and reject links, traversal, oversized or partial data', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'room-header-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'room.room-model.bin')
  await writeFile(join(dir, 'room.glb'), binary())
  assert.equal(await readObjectTracks(dir, 'room.glb'), undefined)
  await writeFile(path, binary())
  const result = await readObjectTracks(dir, 'room.glb')
  assert.equal(result?.metric, true)
  assert.equal(result?.tracks[0].label, 'Chair')
  assert.doesNotMatch(JSON.stringify(result), /omit|do not return/)
  await assert.rejects(readObjectTracks(dir, '../room.glb'))
  if (process.platform !== 'win32') {
    await symlink(path, join(dir, 'other.room-model.bin'))
    await assert.rejects(readObjectTracks(dir, 'other.glb'))
  }
  await writeFile(path, binary().subarray(0, 100))
  await assert.rejects(readObjectTracks(dir, 'room.glb'))
  await writeFile(path, binary(4 * 1024 * 1024))
  await assert.rejects(readObjectTracks(dir, 'room.glb'))
})
