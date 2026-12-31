// Offline simulator ablation. Only first-pass observations may choose the three
// returns. No reference mesh, pose errors, scores or check views enter selection.
// node tests/support/select-return-views.mjs RETURN_SUPPORT FLOOR_STEP NEW_OUTPUT
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Quaternion, Vector3 } from 'three'
import { boundedFile } from '../../scripts/lib/room-geometry.mjs'

const manifest = 'keyframes.jsonl'
const slots = [42, 43, 44]

export async function readFrame(dir, index, row) {
  const name = 'kf-' + String(index).padStart(5, '0')
  assert.equal(row.index, index)
  assert.equal(row.file, name + '.jpg')
  assert.equal(row.depth.file, name + '.depth')
  assert.equal(row.depth.type, 'uint16le')
  const photo = await boundedFile(join(dir, row.file), 4 << 20)
  const depth = await boundedFile(join(dir, row.depth.file), 2 << 20)
  assert.equal(photo.length, row.bytes)
  assert.equal(depth.length, 2 * row.depth.width * row.depth.height)
  assert.equal(createHash('sha256').update(photo).digest('hex'), row.sha256)
  assert.equal(createHash('sha256').update(depth).digest('hex'), row.depthSha256)
  return { photo, depth }
}

// Sample registered camera Z at stride four and retain each 4 cm cell once.
// Stride one is reserved for checking measurements between scored samples.
// Position and intrinsics bounds keep each signed cell coordinate within 16 bits.
export function observedCells(row, depth, stride = 4, visit = null) {
  assert(stride === 4 || stride === 1)
  const d = row.depth
  const { width, height, fx, fy, cx, cy } = d.intrinsics
  assert(d.registration === 'color-frame' && d.encoding === 'raw' && d.unit === 'millimetre')
  assert(d.width === width && d.height === height && width === 480 && height === 360)
  assert.deepEqual(d.intrinsics, row.intrinsics)
  assert([fx, fy, cx, cy].every(Number.isFinite) && fx > width / 4 && fy > height / 4)
  assert(cx >= 0 && cx <= width && cy >= 0 && cy <= height)
  assert.equal(depth.length, width * height * 2)
  const { position: p, rotation: q } = row.pose
  assert([p.x, p.y, p.z].every(x => Number.isFinite(x) && Math.abs(x) <= 50))
  assert([q.x, q.y, q.z, q.w].every(Number.isFinite))
  const rotation = new Quaternion(q.x, q.y, q.z, q.w)
  assert(Math.abs(rotation.lengthSq() - 1) < 1e-5)
  const cells = new Set()
  const v = new Vector3()
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const mm = depth.readUInt16LE(2 * (y * width + x))
      if (mm <= 100 || mm > 6000) continue
      const z = mm * .001
      v.set((x + .5 - cx) * z / fx, (cy - y - .5) * z / fy, -z).applyQuaternion(rotation)
      const key = Math.floor((v.x + p.x) / .04) + 65536 * Math.floor((v.y + p.y) / .04)
        + 65536 ** 2 * Math.floor((v.z + p.z) / .04)
      cells.add(key)
      if (visit) visit(key, x, y)
    }
  }
  return cells
}

// Joint selection avoids double-counting a patch seen in several candidates.
// Prefer unchanged cameras on an equal gain, then the first stable combination.
export function chooseReturns(seen, pairs) {
  assert(pairs.length === 3 && pairs.every(pair => pair.length === 2))
  const gains = {}
  let selected = '000', best = -1, changes = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const key = mask.toString(2).padStart(3, '0')
    const novel = new Set()
    const replaced = key.split('1').length - 1
    for (const [i, pair] of pairs.entries()) {
      for (const cell of pair[Number(key[i])]) if (!seen.has(cell)) novel.add(cell)
    }
    gains[key] = novel.size
    if (novel.size > best || (novel.size === best && replaced < changes)) {
      selected = key
      best = novel.size
      changes = replaced
    }
  }
  return { selected, gains }
}

export async function selectFirstPass(base, alternative, room, output) {
  const read = async dir => (await boundedFile(join(dir, manifest), 4 << 20)).toString().trim().split('\n').map(JSON.parse)
  const rows = await read(base), alt = await read(alternative)
  assert(rows.length === 48 && alt.length === 48)
  const frames = []
  const candidates = []
  const seen = new Set()
  for (const [i, row] of rows.entries()) {
    assert(row.epoch === 0 && row.arRunId === 'virtual-' + room + '-first')
    assert(!row.poseUnavailable && row.scaleMode === 'webxr-metric')
    const { bytes, sha256, depthSha256, pose } = row
    // A valid alternative has the same run, timestamp, calibration and depth format.
    assert.deepEqual({ ...alt[i], bytes, sha256, depthSha256, pose }, row)
    const frame = await readFrame(base, i, row)
    frames.push(frame)
    const cells = observedCells(row, frame.depth)
    if (slots.includes(i)) {
      const other = await readFrame(alternative, i, alt[i])
      candidates.push({ other, cells: [cells, observedCells(alt[i], other.depth)] })
    } else {
      assert.deepEqual(alt[i].pose, pose)
      for (const cell of cells) seen.add(cell)
    }
  }
  const choice = chooseReturns(seen, candidates.map(candidate => candidate.cells))
  for (const [j, i] of slots.entries()) {
    if (choice.selected[j] !== '1') continue
    rows[i] = alt[i]
    frames[i] = candidates[j].other
  }
  await mkdir(output, { mode: 0o700 })
  for (const [i, row] of rows.entries()) {
    await writeFile(join(output, row.file), frames[i].photo, { flag: 'wx', mode: 0o600 })
    await writeFile(join(output, row.depth.file), frames[i].depth, { flag: 'wx', mode: 0o600 })
  }
  await writeFile(join(output, manifest), rows.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  return choice
}

if (import.meta.main) {
  const [base, alternative, out] = process.argv.slice(2)
  assert(base && alternative && out, 'Expected RETURN_SUPPORT FLOOR_STEP NEW_OUTPUT')
  const rooms = await readdir(base, { withFileTypes: true })
  assert(rooms.length && rooms.every(entry => entry.isDirectory()))
  await mkdir(out, { mode: 0o700 })
  const report = Object.create(null)
  for (const { name } of rooms) {
    const dest = join(out, name)
    await mkdir(dest, { mode: 0o700 })
    report[name] = await selectFirstPass(join(base, name, 'first'), join(alternative, name, 'first'), name, join(dest, 'first'))
  }
  // The two evaluation paths are copied only after every decision is final.
  for (const { name } of rooms) {
    for (const pass of ['second', 'holdout']) await cp(join(base, name, pass), join(out, name, pass), { recursive: true })
  }
  console.log(JSON.stringify(report, null, 2))
}
