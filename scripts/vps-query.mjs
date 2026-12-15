/** Build a query on a trusted device without sending or saving it. Pipe stdout to the operator's private Scan server. */
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { queryProblem } from '../server/vps/position.ts'
import { asScaleMode, scaleKindOfMode } from '../src/world/scale-mode.ts'

const [folder, ...names] = process.argv.slice(2)
if (
  process.stdout.isTTY ||
  !folder ||
  ![2, 3].includes(names.length) ||
  !names.every((n) => /^kf-\d{5}\.jpg$/.test(n))
) {
  throw new Error(
    'Pipe node scripts/vps-query.mjs SESSION kf-00001.jpg kf-00002.jpg [kf-00003.jpg] to a private endpoint.',
  )
}

async function bytes(name, limit) {
  const path = join(folder, name)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid session input.')
  return readFile(path)
}

const records = new Map()
for (const line of (await bytes('keyframes.jsonl', 32 << 20)).toString('utf8').split('\n')) {
  if (!line.trim()) continue
  const row = JSON.parse(line)
  if (names.includes(row.file)) records.set(row.file, row)
}

const first = records.get(names[0])
const frames = []
for (const name of names) {
  const row = records.get(name)
  if (!first || !row || !row.pose || !row.intrinsics || !Number.isFinite(row.timestamp))
    throw new Error('Need recorded camera poses, millisecond timestamps and intrinsics for each selected frame.')
  const mode = asScaleMode(row.scaleMode)
  if (
    (mode && scaleKindOfMode(mode) === 'arbitrary') ||
    (row.epoch ?? 0) !== (first.epoch ?? 0) ||
    row.arRunId !== first.arRunId
  )
    throw new Error('Choose metric frames from one tracking run and epoch.')
  const { width, height, fx, fy, cx, cy } = row.intrinsics
  const { x, y, z } = row.pose.position
  const { x: qx, y: qy, z: qz, w } = row.pose.rotation
  frames.push({
    timestampMs: Math.round(row.timestamp),
    devicePose: { position: { x, y, z }, rotation: { x: qx, y: qy, z: qz, w } },
    intrinsics: { model: 'PINHOLE', width, height, fx, fy, cx, cy },
    image: { mimeType: 'image/jpeg', base64: (await bytes(name, 16 << 20)).toString('base64') },
  })
}
const projectId = process.env.VPS_PROJECT_ID
const query = { projectId, epoch: first.epoch ?? 0, frames }
const problem = queryProblem(query, !projectId)
if (problem) throw new Error(problem)
process.stdout.write(JSON.stringify(query))
