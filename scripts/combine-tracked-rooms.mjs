/**
 * Fuse two static Meta simulator sweeps in the first sweep's measured frame.
 * Only the synthetic session export layout is accepted. The right-eye images,
 * mutable session sidecars and the moving mesh never enter the reconstruction.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Quaternion, Vector3 } from 'three'
import { questCamera, questRoom, questRoomMesh } from '../server/quest_room.ts'
import { buildScenePlan, scenePlanSource } from '../server/floor_plan.ts'
import { fitRooms, placePoint, readSyncAnchor } from '../src/shared/room-sync.ts'
import { boundedFile, cameraFor } from './lib/room-geometry.mjs'
import { replayTrackedRoom } from './replay-tracked-room.mjs'

const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const read = async (folder, name) =>
  JSON.parse((await boundedFile(join(folder, name), 16 * 1024 ** 2)).toString())
const fileName = (i) => 'kf-' + String(i).padStart(5, '0') + '.jpg'
const xyz = ({ x, y, z }) => [x, y, z]

export function placeCamera(fit, pose) {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), fit.yaw)
  const { x, y, z, w } = pose.rotation
  const rotation = q.multiply(new Quaternion(x, y, z, w)).normalize()
  return {
    position: placePoint(fit, pose.position),
    rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
  }
}

async function input(folder) {
  const session = join(folder, 'sess-meta-posed')
  check((await lstat(session)).isDirectory(), 'Missing posed session')
  const replay = await read(folder, 'replay.json')
  const raw = await read(folder, 'room.json')
  const { reference } = await read(folder, 'expected.json')
  const rows = (await boundedFile(join(session, 'keyframes.jsonl'), 16 * 1024 ** 2))
    .toString()
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  check(
    replay.simulated === true &&
      replay.source === 'Meta XR Simulator' &&
      typeof replay.name === 'string' &&
      replay.name.length > 0 &&
      replay.trainingEye === 'left' &&
      replay.heldOutEye === 'right' &&
      rows.length === replay.poses &&
      Array.isArray(reference) &&
      reference.length === rows.length &&
      reference.every((r) => r?.right?.eye === 'right' && /^[0-9a-f]{64}$/.test(r.right.sha256)) &&
      rows.length > 0 &&
      rows.length < 192,
    'Expected a bounded Meta simulator replay',
  )
  check(
    rows.every(
      (r, i) =>
        r.index === i &&
        r.file === fileName(i) &&
        r.epoch === raw.epoch &&
        r.arRunId === rows[0].arRunId &&
        (r.scaleMode === undefined || r.scaleMode === 'native-metric') &&
        r.scaleMode === rows[0].scaleMode &&
        questCamera(r),
    ),
    'Mixed tracking frames or invalid camera sequence',
  )
  const sceneGraph = questRoom(raw, rows.map(questCamera))
  check(
    typeof sceneGraph === 'object' &&
      (!raw.mesh || typeof questRoomMesh(raw.mesh, sceneGraph.epoch) === 'object'),
    'Invalid measured room',
  )
  const scene = scenePlanSource({ sceneGraph })
  check(scene, 'Missing measured planes')
  const plan = buildScenePlan(scene)
  if (raw.syncAnchor !== undefined) {
    const floors = sceneGraph.planes
      .filter((p) => p.semanticLabel === 'floor')
      .map((p) => p.outline.map(([x, , z]) => [x, z]))
    plan.syncAnchor = readSyncAnchor(raw.syncAnchor, raw.epoch, sceneGraph.floorY, floors)
    check(plan.syncAnchor, 'Invalid sync point')
  }
  return { folder, session, name: replay.name, rows, reference, raw, plan }
}

function verifyPhoto(row, bytes, left) {
  const c = cameraFor(row, bytes)
  check(
    c &&
      left?.eye === 'left' &&
      createHash('sha256').update(bytes).digest('hex') === left.sha256 &&
      ['w', 'h', 'fx', 'fy', 'cx', 'cy'].every((k) => Math.abs(c[k] - left[k]) < 1e-5) &&
      c.position.every((x, i) => Math.abs(x - left.position[i]) < 1e-5) &&
      c.rotation.every((x, i) => Math.abs(x - left.rotation[i]) < 1e-5),
    'Photo, lens or pose does not match replay',
  )
}

export async function combineTrackedRooms(args) {
  const path = { type: 'string' }
  const { values: o } = parseArgs({ args, options: { fixed: path, moving: path, out: path } })
  check(o.fixed && o.moving && o.out, 'Pass --fixed DIR --moving DIR --out NEW_DIR')
  const a = await input(await realpath(o.fixed))
  const b = await input(await realpath(o.moving))
  check(a.folder !== b.folder && a.name === b.name, 'Expected two passes through the same environment')
  check(a.rows.length + b.rows.length <= (a.raw.mesh ? 192 : 144), 'Too many views for a single replay')
  const fit = fitRooms(a.plan, b.plan)
  check(fit, 'Room plans disagree or are ambiguous. Mark the same floor point and heading in both walks.')
  const out = resolve(o.out)
  const parent = await realpath(join(out, '..'))
  for (const source of [a, b]) {
    check(
      parent !== source.folder && !parent.startsWith(source.folder + sep),
      'Output must be outside inputs',
    )
  }
  // Reserve a new directory. Never overwrite an earlier result or source walk.
  await mkdir(out, { mode: 0o700 })
  try {
    const work = await mkdtemp(join(out, '.working-'))
    const rows = []
    const images = new Set()
    const poses = new Set()
    const heldOut = new Set([...a.reference, ...b.reference].map((r) => r.right.sha256))
    const accepted = []
    let byteCount = 0
    for (const pass of [a, b]) {
      const previous = rows.length
      for (const row of pass.rows) {
        const bytes = await boundedFile(join(pass.session, row.file), 20 * 1024 ** 2)
        byteCount += bytes.length
        check(byteCount <= 512 * 1024 ** 2, 'Replay exceeds photo budget')
        const { left } = pass.reference[row.index]
        verifyPhoto(row, bytes, left)
        check(!heldOut.has(left.sha256), 'Training photo overlaps a held-out reference')
        const pose = pass === a ? row.pose : placeCamera(fit, row.pose)
        const signature = [...xyz(pose.position), ...xyz(pose.rotation), pose.rotation.w]
          .map((v) => Math.round(v * 1e6))
          .join(',')
        if (images.has(left.sha256) || poses.has(signature)) continue
        images.add(left.sha256)
        poses.add(signature)
        const index = rows.length,
          file = fileName(index)
        await writeFile(join(work, file), bytes, { mode: 0o600 })
        rows.push({ index, file, timestamp: index, pose, epoch: a.raw.epoch, intrinsics: row.intrinsics })
      }
      check(rows.length > previous, 'No additional camera coverage')
      accepted.push(rows.length - previous)
    }
    await writeFile(join(work, 'keyframes.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const room = join(work, 'room.json')
    await writeFile(room, JSON.stringify(a.raw))
    const result = join(work, 'output')
    const report = await replayTrackedRoom(['--session', work, '--room', room, '--out', result])
    check(report.cameras === rows.length, 'Not all merged cameras were accepted')
    await rename(join(result, 'room.glb'), join(out, 'room.glb'))
    const summary = {
      ...report,
      fit,
      originalViews: [a.rows.length, b.rows.length],
      acceptedViews: accepted,
      ...(a.plan.syncAnchor ? { syncAnchor: a.plan.syncAnchor } : {}),
    }
    await writeFile(join(out, 'report.json'), JSON.stringify(summary, null, 2) + '\n')
    await rm(work, { recursive: true, force: true })
    return summary
  } catch (error) {
    await rm(out, { recursive: true, force: true })
    throw error
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  process.env.ROOM_FIELD_DEVICE = 'off'
  combineTrackedRooms(process.argv.slice(2))
    .then((report) => console.log(JSON.stringify(report)))
    .catch((e) => {
      console.error('Merge failed.', e.message.slice(0, 180))
      process.exitCode = 1
    })
}
