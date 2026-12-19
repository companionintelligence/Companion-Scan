// Convert one local OpenXR stereo capture to two isolated Scan inputs.
// Both use only left-eye JPEGs. Right views stay out of training for later evaluation.
// Usage and privacy limits in docs/testing/META_SIMULATOR_REPLAY.md.
import { constants } from 'node:fs'
import { lstat, mkdir, open, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Vector3, Quaternion } from 'three'
import sharp from 'sharp'
import { appendUnlabelledVolumes, check, hash, readCameras, readScene, scanSidecar } from './lib/simulator-gltf.mjs'
import { readJpegDimensions } from '../server/splat/splat_train_dataset.ts'
import { buildScenePlan, scenePlanSource } from '../server/floor_plan.ts'
import { questRoomMesh } from '../server/quest_room.ts'

async function load(path, optional = false) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      check(stat.isFile() && stat.size > 0 && stat.size <= 16_000_000, 'Invalid simulator file')
      return await file.readFile()
    } finally {
      await file.close()
    }
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null
    throw error
  }
}

const xyz = ([x, y, z]) => ({ x, y, z })
const quat = (v) => ({ ...xyz(v), w: v[3] })
const finite = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite)

// Each image is acquired after setting and holding the head at one position.
// Temporal skew is retained in the report. The two views need not share a timestamp.
function pair(left, right, previous) {
  check(basename(left.file) === basename(right.file), 'Stereo names disagree')
  check(left.w === right.w && left.h === right.h, 'Mismatched eye sizes')
  const delta = new Vector3().fromArray(right.position).sub(new Vector3().fromArray(left.position))
  const rotation = new Quaternion().fromArray(left.rotation)
  delta.applyQuaternion(rotation.clone().invert())
  check(delta.x >= 0.04 && delta.x <= 0.09 && Math.hypot(delta.y, delta.z) < 0.001, 'Unexpected eye separation or order')
  check(rotation.angleTo(new Quaternion().fromArray(right.rotation)) < 0.001, 'Stereo orientations disagree')
  check(left.session === right.session, 'Stereo sessions disagree')
  for (const c of [left, right]) {
    check(c.cx > 0 && c.cx < c.w && c.cy > 0 && c.cy < c.h, 'Invalid principal point')
    check(Number.isSafeInteger(c.xrPoseSampleTimeNs) && c.xrPoseSampleTimeNs >= 0, 'Missing OpenXR sample time')
    if (previous) {
      check(c.session === previous[c.eye].session, 'Multiple runtime sessions require separate replays')
      check(c.xrPoseSampleTimeNs > previous[c.eye].xrPoseSampleTimeNs, 'Non-monotonic camera time')
    }
  }
  return delta.x
}

// OpenXR xrGetSpaceTriangleMeshMETA stores local float32 XYZ followed by uint32 indices.
// Apply the space transform once. The recorded cameras already use right-handed STAGE.
async function nativeMesh(bounds, spaces) {
  const found = spaces.filter((space) => space.meshFile)
  if (!found.length) return
  check(found.length === 1, 'Expected one global mesh')
  const { label, meshFile, vertices, indices, rotation, origin } = found[0]
  check(label === 'GLOBAL_MESH' && /^mesh-\d+\.bin$/.test(meshFile), 'Unexpected mesh file')
  check(Number.isSafeInteger(vertices) && vertices > 0 && vertices <= 20_000 &&
    Number.isSafeInteger(indices) && indices > 0 && indices <= 90_000, 'Invalid mesh size')
  check(finite(rotation, 4) && Math.abs(Math.hypot(...rotation) - 1) < 1e-4 && finite(origin, 3), 'Invalid mesh transform')
  const bytes = await load(join(bounds, meshFile))
  check(bytes.length === 4 * (vertices * 3 + indices), 'Wrong mesh length')
  const q = new Quaternion().fromArray(rotation).normalize()
  const translation = new Vector3().fromArray(origin)
  const positions = []
  for (let i = 0; i < vertices * 12; i += 12) {
    const v = new Vector3(bytes.readFloatLE(i), bytes.readFloatLE(i + 4), bytes.readFloatLE(i + 8))
    positions.push(...v.applyQuaternion(q).add(translation).toArray())
  }
  const triangles = Array.from({ length: indices }, (_, i) => bytes.readUInt32LE(vertices * 12 + 4 * i))
  const mesh = questRoomMesh({ epoch: 0, positions, indices: triangles }, 0)
  check(typeof mesh === 'object', 'Rejected mesh')
  return mesh
}

async function groundTruth(input, left) {
  const bounds = join(input, 'bounds')
  const text = async (file) => (await load(join(bounds, file))).toString()
  const scene = await text('scene.csv')
  const anchors = readScene(basename(input), scene, await text('floor.csv'), await text('ceiling.csv'))
  const detail = await load(join(bounds, 'spaces.json'), true)
  const spaces = detail ? JSON.parse(detail).spaces : []
  appendUnlabelledVolumes(anchors, spaces)
  const scan = scanSidecar(basename(input), anchors, left)
  const room = {
    schema: 'companion-scan-room-v1', source: 'quest-space-setup', units: 'm',
    coordinates: 'local-stage-right-handed-y-up', alignedToScan: true, epoch: 0,
    planes: anchors.filter(a => a.role === 'surface').map(({ label, boundary, corners }) => ({ label, boundary, corners })),
    mesh: await nativeMesh(bounds, spaces),
  }
  const plan = buildScenePlan(scenePlanSource(scan))
  check(plan.areaM2 > 0 && plan.ceilingHeightM > 0, 'Incomplete floor or ceiling')
  return { room, plan, objects: scan.detections }
}

function record(camera, index, first, bytes) {
  const { w: width, h: height, fx, fy, cx, cy } = camera
  const timestamp = (camera.xrPoseSampleTimeNs - first.xrPoseSampleTimeNs) / 1e6
  return {
    index, file: 'kf-' + String(index).padStart(5, '0') + '.jpg', timestamp, bytes,
    intrinsics: { width, height, fx, fy, cx, cy, perFrame: true },
  }
}

async function cameras(input) {
  for (const dir of ['.', 'frames', 'right', 'bounds']) {
    check((await lstat(join(input, dir))).isDirectory(), 'Expected a real capture directory')
  }
  const left = readCameras(JSON.parse(await load(join(input, 'transforms.json'))))
  const right = readCameras(JSON.parse(await load(join(input, 'transforms-right.json'))), 'right')
  check(left.length === right.length && left.length <= 2000, 'Incomplete or oversized stereo capture')
  return { left, right }
}

export async function replayMetaScene(capture, output) {
  const input = resolve(capture)
  const { left, right } = await cameras(input)
  return exportSession(input, resolve(output), left, right)
}

// Discrete static map stops can span simulator restarts. Use separate exports
// and never mint a continuous trajectory, query session or shared clock.
export async function replayReferenceSet(capture, output) {
  const input = resolve(capture), out = resolve(output)
  const { left, right } = await cameras(input)
  const groups = new Map(), seen = new Set()
  let last = 0
  for (const [i, camera] of left.entries()) {
    const id = camera.session
    check(Number.isSafeInteger(id) && id > 0 && id >= last && right[i].session === id, 'Invalid reference session')
    for (const image of [camera, right[i]]) {
      check(image.sha256 && !seen.has(image.sha256), 'Repeated or unhashed image in reference set')
      seen.add(image.sha256)
    }
    if (!groups.has(id)) groups.set(id, { left: [], right: [] })
    groups.get(id).left.push(camera)
    groups.get(id).right.push(right[i])
    last = id
  }
  check(groups.size <= 32, 'Too many reference sessions')
  await mkdir(out, { mode: 0o700 })
  try {
    let scene
    for (const [id, group] of groups) {
      const dir = join(out, String(id)), dest = join(dir, 'measured')
      await mkdir(dir, { mode: 0o700 })
      await exportSession(input, dest, group.left, group.right)
      const room = await load(join(dest, 'room.json'))
      check(!scene || room.equals(scene), 'Reference coordinate frame changed')
      scene = room
    }
    const manifest = { simulated: true, source: 'Meta XR Simulator', name: basename(input),
      purpose: 'localization-reference-only', referenceSessions: [...groups.keys()] }
    await writeFile(join(out, 'room.json'), scene, { flag: 'wx', mode: 0o600 })
    await writeFile(join(out, 'replay.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return manifest
  } catch (err) {
    await rm(out, { recursive: true, force: true })
    throw err
  }
}

async function exportSession(input, out, left, right) {
  const { room, plan, objects } = await groundTruth(input, left)
  const rawDir = join(out, 'sess-meta-raw'), posedDir = join(out, 'sess-meta-posed')
  const raw = [], posed = [], reference = [], baselines = [], digests = new Set()
  const save = (name, value) => writeFile(join(out, name), value, { flag: 'wx', mode: 0o600 })
  // Never replace a prior export. Keep partial or rejected inputs out of the session tree.
  await mkdir(out, { mode: 0o700 })
  try {
    await mkdir(rawDir, { mode: 0o700 })
    await mkdir(posedDir, { mode: 0o700 })
    for (let i = 0; i < left.length; ++i) {
      const L = left[i], R = right[i]
      baselines.push(pair(L, R, reference[i - 1]))
      reference.push({ left: L, right: R })
      for (const c of [L, R]) {
        const jpeg = await load(join(input, c.file))
        const size = readJpegDimensions(jpeg)
        check(size && size.w === c.w && size.h === c.h, 'JPEG dimensions differ from calibration')
        check(hash(jpeg) === c.sha256, 'Missing or incorrect SHA-256 for ' + c.file)
        // A valid header and digest alone cannot prove that a captured JPEG decodes.
        await sharp(jpeg, { failOn: 'warning', limitInputPixels: 32_000_000 }).resize(1, 1).raw().toBuffer()
        check(!digests.has(c.sha256), 'Duplicate camera image')
        digests.add(c.sha256)
        if (c === R) continue
        const meta = record(c, i, left[0], jpeg.length)
        raw.push(JSON.stringify(meta))
        posed.push(JSON.stringify({ ...meta, epoch: 0, pose: { position: xyz(c.position), rotation: quat(c.rotation) } }))
        await save(join('sess-meta-raw', meta.file), jpeg)
        await save(join('sess-meta-posed', meta.file), jpeg)
      }
    }
    const report = {
      simulated: true, name: basename(input), source: 'Meta XR Simulator',
      trainingEye: 'left', heldOutEye: 'right', poses: left.length, distinctJPEGs: digests.size,
      baselineRangeM: [Math.min(...baselines), Math.max(...baselines)],
      maxPairSkewMs: Math.max(...reference.map(({ left, right }) => Math.abs(left.xrPoseSampleTimeNs - right.xrPoseSampleTimeNs) / 1e6)),
      areaM2: plan.areaM2, ceilingHeightM: plan.ceilingHeightM,
      planes: room.planes.length, objects: objects.length, triangles: (room.mesh?.indices.length ?? 0) / 3,
    }
    await save('sess-meta-raw/keyframes.jsonl', raw.join('\n') + '\n')
    await save('sess-meta-posed/keyframes.jsonl', posed.join('\n') + '\n')
    await save('room.json', JSON.stringify(room))
    await save('expected.json', JSON.stringify({ plan, objects, reference }))
    await save('replay.json', JSON.stringify(report, null, 2) + '\n')
    return report
  } catch (err) {
    await rm(out, { recursive: true, force: true })
    throw err
  }
}

// The inventory is a local snapshot of 'metavr xrsim env list --format json'.
// Check both the bounds and photo selection. A stale previous room must not
// silently count as another successful environment.
export async function replayMetaSuite(capture, output) {
  const source = resolve(capture), out = resolve(output)
  const rooms = JSON.parse(await load(join(source, 'rooms.json')))
  check(Array.isArray(rooms) && rooms.length > 0 && rooms.length <= 100, 'Expected a simulator environment list')
  const ids = new Set(), names = new Set()
  await mkdir(out, { mode: 0o700 })
  try {
    const runs = []
    for (const { id, name } of rooms) {
      check(typeof id === 'string' && id && !ids.has(id), 'Duplicate or missing environment id')
      check(typeof name === 'string' && /^[a-z0-9][a-z0-9 _-]{0,95}$/i.test(name), 'Unexpected environment name')
      const tag = name.replaceAll(' ', '')
      check(!names.has(tag.toLowerCase()), 'Ambiguous environment name')
      ids.add(id)
      names.add(tag.toLowerCase())
      const dir = join(source, tag)
      try {
        for (const folder of [dir, join(dir, 'bounds')]) {
          check((await lstat(folder)).isDirectory(), 'Invalid room directory')
          const selected = JSON.parse(await load(join(folder, 'env.json'))).filter((item) => item.current === true)
          check(selected.length === 1 && selected[0].id === id && selected[0].name === name, 'Different environment selected')
        }
        const done = JSON.parse(await load(join(dir, 'complete.json')))
        const report = await replayMetaScene(dir, join(out, tag))
        check(done.name === tag && done.samples === report.poses && done.uniqueJPEGs === report.distinctJPEGs,
          'Capture completion receipt disagrees with replay')
        runs.push({ id, ...report })
      } catch (err) {
        throw new Error(name + ' failed replay. ' + err.message, { cause: err })
      }
    }
    const summary = {
      rooms: runs.length,
      poses: runs.reduce((n, r) => n + r.poses, 0),
      images: runs.reduce((n, r) => n + r.distinctJPEGs, 0),
      runs,
    }
    await writeFile(join(out, 'suite.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return summary
  } catch (err) {
    await rm(out, { recursive: true, force: true })
    throw err
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2)
  const run = args[0] === '--all' ? replayMetaSuite : args[0] === '--references' ? replayReferenceSet : replayMetaScene
  if (run !== replayMetaScene) args.shift()
  check(args.length === 2, 'Usage: node scripts/meta-scene-replay.mjs [--all|--references] CAPTURE NEW_OUTPUT')
  console.log(JSON.stringify(await run(args[0], args[1])))
}
