/** Render a complete tracking replay from the initial horizontal ring of a Meta room.
 * The capture directory never receives mesh, depth, control labels or omitted poses. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { CatmullRomCurve3, Euler, Matrix4, Quaternion, Vector3 } from 'three'
import sharp from 'sharp'
import { asFaces, boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { alignedRows, inspectPoseLag } from '../../scripts/lib/simulator-lag.mjs'
import { depthBuffer } from '../../scripts/lib/simulator-surface.mjs'
import { neighbours, projectView, supportingViews } from '../../scripts/lib/simulator-view.mjs'

const fps = 24,
  count = 10 * fps,
  turn = 8 * fps
const lens = { width: 480, height: 360, fx: 350, fy: 350, cx: 240, cy: 180, perFrame: true }
const write = (file, data) => writeFile(file, data, { flag: 'wx', mode: 0o600 })
const read = async (file) => (await boundedFile(file, 64 << 20)).toString()
const gapAt = (i) => {
  if (i >= 24 && i < 30) return 'short'
  if (i >= 81 && i < 105) return 'long'
  if (i >= 121 && i < 126) return 'missing-image'
  if (i >= 157 && i < 164) return 'reset'
  if (i >= 208 && i < 216) return 'rotation-only'
  return null
}
function pose(p, q) {
  return { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
}

export function motion(samples) {
  const steps = [],
    turns = []
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1],
      b = samples[i]
    steps.push(a.position.distanceTo(b.position))
    turns.push((a.view.angleTo(b.view) * 180) / Math.PI)
  }
  const median = (a) => {
    a.sort((a, b) => a - b)
    return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
  }
  return {
    frames: samples.length,
    medianStepM: median(steps),
    medianTurnDeg: median(turns),
    maxStepM: Math.max(...steps),
    maxTurnDeg: Math.max(...turns),
  }
}

export function pathFor(views, arRunId) {
  const knots = views.map((v) => {
    const q = new Quaternion().fromArray(v.rotation).normalize()
    return { position: new Vector3(...v.position), view: new Vector3(0, 0, -1).applyQuaternion(q) }
  })
  // Verify that the first recorded ring finishes before connecting positions.
  // The other rings include discontinuous jumps and are texture sources only.
  const size = Math.round((2 * Math.PI) / knots[0].view.angleTo(knots[1].view))
  assert(size >= 5 && size <= knots.length && size <= 36, 'Missing horizontal ring')
  const ring = knots.slice(0, size)
  for (const [i, k] of ring.entries()) {
    const target = new Vector3(Math.sin((2 * Math.PI * i) / size), 0, -Math.cos((2 * Math.PI * i) / size))
    assert(
      k.view.angleTo(target) < 0.01 && k.position.distanceTo(ring[(i + 1) % size].position) < 1.5,
      'Unexpected tracking jump in horizontal ring',
    )
  }
  const curve = new CatmullRomCurve3(
    ring.map((k) => k.position),
    true,
  )
  const samples = [],
    frames = [],
    cameras = []
  for (let index = 0; index < count; index++) {
    // Ease over the first/last half second. Follow with a fixed-centre pan.
    const k = Math.min(index, turn - index),
      ramp = fps / 2
    const u =
      k < 0
        ? 1
        : k >= ramp
          ? (index - ramp / 2) / (turn - ramp)
          : (index < ramp ? 0 : 1) + ((index < ramp ? 1 : -1) * k * k) / (2 * ramp * (turn - ramp))
    const phase = 2 * Math.PI * u
    const pan = index <= turn ? 0 : 0.6 * Math.sin((Math.PI * (index - turn)) / (count - 1 - turn)) ** 2
    const q = new Quaternion().setFromEuler(new Euler(0.25 * Math.sin(2 * phase), -phase - pan, 0, 'YXZ'))
    const p = curve.getPointAt(u)
    samples.push({ position: p, view: new Vector3(0, 0, -1).applyQuaternion(q) })
    const m = new Matrix4().makeRotationFromQuaternion(q).setPosition(p).transpose().elements
    cameras.push({
      position: p.toArray(),
      transform: [0, 4, 8, 12].map((i) => m.slice(i, i + 4)),
      ...lens,
      w: lens.width,
      h: lens.height,
    })
    // Keep physical motion continuous while the recorded tracking frame changes.
    const epoch = Number(index >= 160)
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), epoch * 0.7)
    const position = p
      .clone()
      .applyQuaternion(rotation)
      .addScaledVector(new Vector3(4, 0, -2), epoch)
    frames.push({
      index,
      timestamp: (1000 * index) / fps,
      epoch,
      arRunId,
      pose: pose(position, rotation.multiply(q)),
      gap: gapAt(index),
    })
  }
  const after = motion(samples)
  assert(after.maxStepM < 0.07 && after.maxTurnDeg < 3, 'Discontinuous virtual walk')
  return { before: motion(knots), after, cameras, truth: { fps, frames } }
}

export function captureRow(frame, bytes) {
  const { index, timestamp, epoch, arRunId, pose, gap } = frame
  if (gap === 'missing-image') return null
  return {
    index,
    timestamp,
    epoch,
    arRunId,
    intrinsics: lens,
    scaleMode: 'webxr-metric',
    file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
    bytes: bytes.length,
    sha256: hash(bytes),
    ...(gap ? { poseUnavailable: true } : { pose }),
  }
}

// Preserve every supported observation, including genuine black surfaces.
// Only the validity mask may admit a new observation.
export function mergeReturnSupport({ rgb, mask }, repair) {
  assert.equal(repair.mask.length, mask.length)
  assert.equal(rgb.length, 3 * mask.length)
  assert.equal(repair.rgb.length, rgb.length)
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] || !repair.mask[i]) continue
    mask[i] = 1
    repair.rgb.copy(rgb, 3 * i, 3 * i, 3 * i + 3)
  }
}

export async function openRoomRenderer(room) {
  const source = join(room, 'sess-meta-posed')
  const { reference } = JSON.parse(await read(join(room, 'expected.json')))
  const rows = (await read(join(source, 'keyframes.jsonl'))).trim().split('\n').map(JSON.parse)
  assert(reference.length === rows.length && rows.length >= 5 && rows.length <= 256)
  const faces = asFaces(JSON.parse(await read(join(room, 'room.json'))).mesh)
  const photo = async (row) => {
    assert(/^kf-\d+\.jpg$/.test(row.file))
    const bytes = await boundedFile(join(source, row.file), 16 << 20)
    assert.equal(hash(bytes), reference[row.index].left.sha256)
    return bytes
  }
  const { intervals } = await inspectPoseLag(rows, faces, photo)
  const sources = alignedRows(rows, intervals)
    .filter((row) => !row.poseUnavailable)
    .map((row) => ({ ...reference[row.simulatorPoseIndex ?? row.index].left, row }))
  const render = async (camera, recover = false) => {
    // Bound the optional wider search by both count and total source pixels.
    // The original six-view projection and 24-view recovery are unchanged.
    const wide = recover === 'wide-return'
    const angles = neighbours(camera, sources).slice(0, wide ? 144 : recover ? 24 : 6)
    if (wide) {
      let pixels = 0
      const limit = angles.findIndex(({ w, h }) => {
        assert([w, h].every(n => Number.isInteger(n) && n > 0 && n <= 4096))
        pixels += w * h
        return pixels > 96 * 1024 ** 2
      })
      if (limit >= 0) angles.length = limit
      assert(angles.length >= Math.min(6, sources.length))
      const selected = new Set(angles)
      for (const view of sources) if (!selected.has(view)) {
        delete view.rgb
        delete view.depth
      }
    }
    for (const view of angles) {
      if (view.rgb) continue
      assert(view.w > 0 && view.h > 0 && view.w * view.h <= 4096 ** 2)
      const { data, info } = await sharp(await photo(view.row), { limitInputPixels: 4096 ** 2 })
        .toColourspace('srgb')
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      assert(info.width === view.w && info.height === view.h && info.channels === 3)
      view.rgb = data
      view.depth = depthBuffer(faces, view)
    }
    const depth = depthBuffer(faces, camera)
    const target = { ...camera, depth }
    const { rgb, mask } = projectView(target, angles.slice(0, 6))
    if (recover && mask.includes(0)) {
      // Find source cameras that see the holes. A second pass may only
      // supply colour with the normal occlusion and agreement checks.
      const others = supportingViews(target, angles.slice(0, 24), { mask })
      mergeReturnSupport({ rgb, mask }, projectView(target, others))
      if (wide && angles.length > 24) {
        // Each pass targets the remaining holes with the same occlusion,
        // independent colour corroboration and patch checks. Never repaint.
        let count = mask.reduce((sum, valid) => sum + valid, 0)
        for (let pass = 0; pass < 3 && count < mask.length; pass++) {
          const more = supportingViews(target, angles, { mask })
          mergeReturnSupport({ rgb, mask }, projectView(target, more))
          const after = mask.reduce((sum, valid) => sum + valid, 0)
          if (after - count < 100) break
          count = after
        }
      }
    }
    const bytes = await sharp(rgb, { raw: { width: lens.width, height: lens.height, channels: 3 } })
      .jpeg({ quality: 91 })
      .toBuffer()
    return { bytes, depth, mask }
  }
  return { reference, render }
}

export async function renderWalk(room, out, video) {
  const { reference, render } = await openRoomRenderer(room)
  const { before, after, cameras, truth } = pathFor(
    reference.map((pair) => pair.left),
    'virtual-' + randomUUID() + '.0',
  )
  const session = join(out, 'session')
  await mkdir(out, { mode: 0o700 })
  await mkdir(session, { mode: 0o700 })
  let supported = 0
  const records = [],
    playlist = []
  for (const [i, camera] of cameras.entries()) {
    if (truth.frames[i].gap === 'missing-image') {
      // Hold the last photo in the preview only. No file or row in the session.
      playlist.push(playlist.at(-1))
      continue
    }
    const { bytes, mask } = await render(camera)
    for (const valid of mask) supported += valid
    const record = captureRow(truth.frames[i], bytes)
    records.push(record)
    await write(join(session, record.file), bytes)
    playlist.push('file session/' + record.file + '\n')
  }
  await write(join(session, 'keyframes.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n')
  await write(join(out, 'truth.json'), JSON.stringify(truth))
  if (video) {
    await write(join(out, 'preview.txt'), playlist.join(''))
    const result = spawnSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        'preview.txt',
        '-vf',
        'settb=1/' + fps + ',setpts=N',
        '-r',
        String(fps),
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-crf',
        '17',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        'walk.mp4',
      ],
      { cwd: out, stdio: 'inherit' },
    )
    assert.equal(result.status, 0, 'ffmpeg failed')
  }
  const summary = {
    frames: count,
    photos: records.length,
    fps,
    before,
    after,
    projectedFraction: supported / (records.length * lens.width * lens.height),
  }
  await write(join(out, 'motion.json'), JSON.stringify(summary))
  return summary
}

if (import.meta.main) {
  const [room, out, flag, ...rest] = process.argv.slice(2)
  assert(room && out && (!flag || flag === '--video') && !rest.length, 'Expected ROOM NEW_DIRECTORY [--video]')
  console.log(await renderWalk(room, out, flag))
}
