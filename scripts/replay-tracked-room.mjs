/**
 * Exercise Scan's measured room worker on a simulator session. No remote
 * dispatch, solver, learned field or model credentials required.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { reconstructRoom, roomFile } from '../server/room/reconstruct.ts'
import { questCamera, questRoom, questRoomMesh } from '../server/quest_room.ts'
import { boundedFile } from './lib/room-geometry.mjs'

function check(ok, message) {
  if (!ok) throw Error(message)
}

export async function replayTrackedRoom(args) {
  const { values: o } = parseArgs({
    args,
    options: {
      session: { type: 'string' },
      room: { type: 'string' },
      out: { type: 'string' },
    },
  })
  check(o.session && o.room && o.out, 'Pass --session DIR --room room.json --out NEW_DIRECTORY')
  const sessionDir = resolve(o.session)
  const scansDir = resolve(o.out)
  const rows = (await boundedFile(join(sessionDir, 'keyframes.jsonl'), 16 * 1024 ** 2))
    .toString()
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row))
  check(
    rows.length > 0 &&
      rows.length <= 2000 &&
      rows.every((r, i) => r.index === i && r.file === 'kf-' + String(i).padStart(5, '0') + '.jpg'),
    'Expected canonical ordered keyframes',
  )
  const raw = JSON.parse((await boundedFile(resolve(o.room), 16 * 1024 ** 2)).toString())
  const sceneGraph = questRoom(raw, rows.map(questCamera))
  check(typeof sceneGraph === 'object', 'Rejected room or tracking epoch')
  const roomMesh = raw.mesh ? questRoomMesh(raw.mesh, sceneGraph.epoch) : undefined
  check(typeof roomMesh !== 'string', 'Rejected native mesh')
  await mkdir(scansDir, { mode: 0o700 })
  const filename = 'replay.glb'
  const stats = await reconstructRoom({ scansDir, sessionDir, filename, metadata: { sceneGraph, roomMesh } })
  const path = join(scansDir, roomFile(filename))
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
  const doc = (await io.readBinary(await readFile(path))).getRoot()
  const surfaces = doc
    .listMeshes()
    .flatMap((m) => m.listPrimitives())
    .filter((p) => p.getMode() === 4)
  const points = doc
    .listMeshes()
    .flatMap((m) => m.listPrimitives())
    .filter((p) => p.getMode() === 0)
  const count = (ps) => ps.reduce((n, p) => n + p.getAttribute('POSITION').getCount(), 0)
  check(
    doc.getDefaultScene()?.getName() === 'Room surface' &&
      doc.listTextures().length > 0 &&
      count(surfaces) === stats.triangles * 3 &&
      count(points) === stats.points,
    'Saved GLB does not match report',
  )
  check(
    stats.cameras > 0 &&
      stats.points > 0 &&
      stats.triangles > 0 &&
      stats.photo > 0 &&
      Math.abs(stats.photo + stats.estimated + stats.missing - 1) < 1e-6,
    'No measured photo evidence',
  )
  if (roomMesh) check(stats.source === 'mesh', 'Missing native mesh')
  const report = {
    ...stats,
    inputViews: rows.length,
    nativeTriangles: (roomMesh?.indices.length ?? 0) / 3,
    planes: sceneGraph.planes.length,
    verified: true,
  }
  await rename(path, join(scansDir, 'room.glb'))
  await writeFile(join(scansDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  return report
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  process.env.ROOM_FIELD_DEVICE = 'off'
  replayTrackedRoom(process.argv.slice(2))
    .then((report) => console.log(JSON.stringify(report)))
    .catch((e) => {
      console.error('Replay failed.', e.message.slice(0, 180))
      process.exitCode = 1
    })
}
