/** Offline, simulator-only view synthesis. Both runs share exactly the same
 * mesh, left-eye inputs and target poses. Neither sees held-out right pixels.
 * See docs/testing/META_SIMULATOR_REPLAY.md for scores and limits. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { replayMetaSuite } from './meta-scene-replay.mjs'
import { hash } from './lib/simulator-gltf.mjs'
import { alignedRows, inspectPoseLag } from './lib/simulator-lag.mjs'
import { depthBuffer } from './lib/simulator-surface.mjs'
import { comparePixels, distinctView, neighbours, projectView, supportingViews } from './lib/simulator-view.mjs'
import { viewReport } from './lib/simulator-view-report.mjs'
import { asFaces, boundedFile } from './lib/room-geometry.mjs'

const [input, output, visit, ...extra] = process.argv.slice(2)
assert(input && output && !extra.length,
  'Usage: node scripts/compare-simulator-views.mjs CAPTURE NEW_OUTPUT [REVISIT_CAPTURE]')
const read = async (...path) => JSON.parse(await readFile(join(...path)))
const save = (name, value) => writeFile(join(output, name), JSON.stringify(value, null, 2) + '\n',
  { flag: 'wx', mode: 0o600 })
const total = rows => {
  const sums = {}
  for (const row of rows) for (const [key, n] of Object.entries(row)) sums[key] = (sums[key] ?? 0) + n
  return sums
}

function scaled(view) {
  const shrink = Math.min(1, 352 / Math.max(view.w, view.h))
  const w = Math.round(view.w * shrink), h = Math.round(view.h * shrink)
  assert(w && h)
  return { ...view, w, h, fx: view.fx * w / view.w, cx: view.cx * w / view.w,
    fy: view.fy * h / view.h, cy: view.cy * h / view.h }
}

async function pixels(bytes, view) {
  assert.equal(hash(bytes), view.sha256, 'Image changed after replay')
  return sharp(bytes, { failOn: 'warning', limitInputPixels: 32_000_000 })
    .resize(view.w, view.h, { fit: 'fill' }).toColourspace('srgb').removeAlpha().raw().toBuffer()
}

async function strip(path, target, before, after, reference) {
  const { w, h } = target
  const cols = Buffer.alloc(9 * w * h)
  for (let i = 0; i < w * h; ++i) {
    const offset = 6 * w * Math.floor(i / w) + 3 * i
    for (let j = 0; j < 3; ++j) {
      const gap = target.depth[i] >= .12 && target.depth[i] <= 12 ? [25, 47, 67][j] : [72, 44, 74][j]
      cols[offset + j] = before.mask[i] ? before.rgb[3 * i + j] : gap
      cols[offset + 3 * w + j] = after.mask[i] ? after.rgb[3 * i + j] : gap
      cols[offset + 6 * w + j] = reference[3 * i + j]
    }
  }
  await sharp(cols, { raw: { width: 3 * w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toFile(path)
}

async function room(root, run) {
  const { name } = run
  const folder = join(root, 'survey', name)
  const source = join(folder, 'sess-meta-posed')
  const { mesh } = await read(folder, 'room.json')
  assert(mesh && run.poses <= 256, 'Expected a native mesh and at most 256 stops')
  const faces = asFaces(mesh)
  assert(faces.length)
  const { reference } = await read(folder, 'expected.json')
  const rows = (await readFile(join(source, 'keyframes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  const photo = row => boundedFile(join(source, row.file), 16 << 20)
  const timing = await inspectPoseLag(rows, faces, photo)
  const aligned = alignedRows(rows, timing.intervals)
  const views = reference.map(({ left }, index) => ({ ...scaled(left), index }))
  for (const v of views) {
    v.rgb = await pixels(await photo(rows[v.index]), v)
    v.depth = depthBuffer(faces, v)
  }
  // Keep original image ids separate from corrected pose ids. Never shift
  // right cameras with the left images. The eyes were sampled separately.
  const sources = aligned.filter(row => !row.poseUnavailable).map(row => {
    const pose = views[row.simulatorPoseIndex ?? row.index], image = views[row.index]
    return { ...pose, rgb: image.rgb, image: image.index, sha256: image.sha256 }
  })
  const summary = { name, intervals: timing.intervals, poses: views.length, usable: sources.length }
  const dest = join(output, name)
  await mkdir(dest, { mode: 0o700 })
  for (const pass of visit ? ['stereo', 'revisit'] : ['stereo']) {
    const revisit = pass === 'revisit'
    const where = revisit ? join(root, 'revisit', name) : folder
    if (revisit) assert.deepEqual((await read(where, 'room.json')).mesh, mesh, 'Different stage mesh')
    const targets = revisit ? (await read(where, 'expected.json')).reference : reference
    const frames = []
    for (const [id, { right }] of targets.entries()) {
      const target = scaled(right)
      target.depth = depthBuffer(faces, target)
      const keep = view => view.sha256 !== target.sha256 && (!revisit || distinctView(view, target))
      const ranked = neighbours(target, sources.filter(keep))
      const before = projectView(target, ranked.slice(0, 1))
      const nearest = supportingViews(target, ranked, before)
      const after = projectView(target, nearest)
      // Separate ablation. Change only the assignment of photos to poses,
      // independently of how many cameras may contribute to reconstruction.
      const raw = neighbours(target, views.filter(keep))[0]
      const recorded = raw?.index === nearest[0]?.image && raw?.index === nearest[0]?.index
        ? before : projectView(target, raw ? [raw] : [])
      const bytes = await boundedFile(join(revisit ? visit : input, name, right.file), 16 << 20)
      const truth = await pixels(bytes, target)
      const file = name + '/' + pass + '-' + id + '.jpg'
      await strip(join(output, file), target, before, after, truth)
      frames.push({ id, file, sha256: right.sha256, sampleTimeNs: right.xrPoseSampleTimeNs,
        raw: raw?.index ?? null, sources: nearest.map(v => ({ image: v.image, pose: v.index })),
        scores: comparePixels(target, before, after, truth),
        timing: comparePixels(target, recorded, before, truth) })
    }
    const scores = total(frames.map(f => f.scores)), times = total(frames.map(f => f.timing))
    summary[pass] = { views: frames.length, scores, timing: times }
    await save(name + '/' + pass + '.json', frames)
    console.log(name, pass, frames.length, 'views, coverage', (100 * scores.before / scores.rays).toFixed(1),
      '→', (100 * scores.after / scores.rays).toFixed(1), 'added MAE', (scores.addedError / (3 * scores.added)).toFixed(1))
  }
  await save(name + '/alignment.json', { ...timing, inputs: views.map(v => ({
    index: v.index, sha256: v.sha256, sampleTimeNs: v.xrPoseSampleTimeNs,
  })) })
  return summary
}

await mkdir(output, { mode: 0o700 })
const temp = await mkdtemp(join(tmpdir(), 'scan-views-'))
try {
  const suite = await replayMetaSuite(input, join(temp, 'survey'))
  if (visit) {
    const other = await replayMetaSuite(visit, join(temp, 'revisit'))
    const ids = s => s.runs.map(r => [r.id, r.name]).sort()
    assert.deepEqual(ids(suite), ids(other), 'Revisit environment mismatch')
  }
  const rooms = []
  for (const run of suite.runs) rooms.push(await room(temp, run))
  await writeFile(join(output, 'index.html'), viewReport(rooms), { flag: 'wx', mode: 0o600 })
  await save('scores.json', { schema: 1, simulated: true, source: 'Meta XR Simulator', rooms })
} finally {
  await rm(temp, { recursive: true, force: true })
}
