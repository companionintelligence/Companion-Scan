import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Document, NodeIO } from '@gltf-transform/core'

test('vertical probes reject previews from the GLB alone before using any triangles', async t => {
  const root = await mkdtemp(join(tmpdir(), 'score-vertical-'))
  t.after(() => rm(root, { force:true, recursive:true }))
  const rooms = join(root, 'rooms')
  const room = join(rooms, 'Office')
  await mkdir(join(room, 'first'), { recursive:true })
  const rows = Array.from({length:18}, (_, index) => JSON.stringify({
    index, arRunId:'virtual-Office-first', pose:{position:{x:0,y:1,z:0}},
    intrinsics:{width:480,height:360,fx:330,fy:330,cx:240,cy:180},
  }))
  await writeFile(join(room, 'first/keyframes.jsonl'), rows.join('\n'))
  await writeFile(join(room, 'room.json'), JSON.stringify({
    mesh:{positions:[0,0,0, 1,0,0, 0,0,1],indices:[0,1,2]},
  }))
  const cli = fileURLToPath(new URL('../../support/score-vertical-depth.mjs', import.meta.url))
  for (const depthFallback of ['checkpoint', 'samples']) {
    const doc = new Document()
    doc.getRoot().setExtras({roomReconstruction:{depthFallback}})
    await writeFile(join(room, 'room.glb'), await new NodeIO().writeBinary(doc))
    const result = spawnSync(process.execPath, [cli, rooms, rooms, rooms, join(root, depthFallback)], {encoding:'utf8'})
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Cannot score a preview/)
  }
})
