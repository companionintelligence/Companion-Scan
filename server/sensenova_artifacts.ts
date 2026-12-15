/** Validate the raw task outputs from OpenSenseNova/SenseNova-Vision's
 * inference/inference_demo.py. A prompt, preview or a zero exit is not evidence. */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import type { SenseNovaTask } from './sensenova_vision.ts'

export interface SenseNovaEvidence {
  task: SenseNovaTask
  inputs: { file: string; sha256: string }[]
  outputs: { file: string; sha256: string; bytes: number }[]
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function read(path: string, maxMiB: number): Promise<Buffer> {
  const stat = await fs.lstat(path)
  if (!stat.isFile() || !stat.size || stat.size > maxMiB * 1024 * 1024)
    throw new Error('Invalid SenseNova file: ' + basename(path))
  return fs.readFile(path)
}

export async function senseInputs(paths: string[]): Promise<SenseNovaEvidence['inputs']> {
  const inputs: SenseNovaEvidence['inputs'] = []
  for (const path of paths) {
    if (path.includes(',')) throw new Error('SenseNova image paths cannot contain commas')
    inputs.push({ file: basename(path), sha256: hash(await read(path, 64)) })
  }
  return inputs
}

function validPose(bytes: Buffer, count: number): boolean {
  const pose = JSON.parse(bytes.toString())
  const vectors = (xs: unknown, n: number): xs is number[][] =>
    Array.isArray(xs) && xs.every((x) => Array.isArray(x) && x.length === n && x.every(Number.isFinite))
  return (
    count >= 2 &&
    vectors(pose?.rotation, 4) &&
    vectors(pose?.translation, 3) &&
    pose.rotation.length === pose.translation.length &&
    [count, count - 1].includes(pose.rotation.length) &&
    pose.rotation.every((q: number[]) => Math.hypot(...q) > 0)
  )
}

function validBoxes(bytes: Buffer): boolean {
  for (const match of bytes.toString().matchAll(/<p>([^<]+)<\/p>\s*<bbox>\s*(\[[^\]]+\])\s*<\/bbox>/g)) {
    if (!match[1]!.trim()) continue
    const parts = match[2]!.slice(1, -1).split(',')
    const coords = parts.map(Number)
    if (
      parts.length === 4 &&
      parts.every((x) => x.trim()) &&
      coords.every((x) => x >= 0 && x <= 1) &&
      coords[0]! < coords[2]! &&
      coords[1]! < coords[3]!
    )
      return true
  }
  return false
}

// np.save(..., pred_pts3d) writes a C-order float32 N x H x W x 3 array.
// Parse just the header fields, never evaluate Python or load pickled objects.
function validPoints(bytes: Buffer, count: number): boolean {
  if (bytes.length < 16 || bytes.toString('hex', 0, 6) !== '934e554d5059' || ![1, 2, 3].includes(bytes[6]!))
    return false
  const offset = bytes[6] === 1 ? 10 : 12
  const end = offset + (offset === 10 ? bytes.readUInt16LE(8) : bytes.readUInt32LE(8))
  if (end > 65536 || end >= bytes.length) return false
  const header = bytes.toString('ascii', offset, end)
  const shape = /'shape':\s*\((\d+),\s*(\d+),\s*(\d+),\s*3\)/.exec(header)
  if (!shape || !/'descr':\s*'<f4'/.test(header) || !/'fortran_order':\s*False/.test(header)) return false
  const frames = Number(shape[1]),
    h = Number(shape[2]),
    w = Number(shape[3])
  if (frames !== count || h < 2 || w < 2 || bytes.length !== end + frames * h * w * 12) return false
  // A constant field is not a point map. Require usable geometry in each image.
  const stride = h * w * 12
  for (let start = end; start < bytes.length; start += stride) {
    let first: number[] | undefined
    let varied = false
    for (let index = start; index < start + stride; index += 12) {
      const x = bytes.readFloatLE(index), y = bytes.readFloatLE(index + 4), z = bytes.readFloatLE(index + 8)
      if (!Number.isFinite(x + y + z) || (x === 0 && y === 0 && z === 0)) continue
      if (!first) first = [x, y, z]
      if (x !== first[0] || y !== first[1] || z !== first[2]) {
        varied = true
        break
      }
    }
    if (!varied) return false
  }
  return frames > 0
}

function validGlb(bytes: Buffer): boolean {
  if (
    bytes.length < 32 ||
    bytes.toString('ascii', 0, 4) !== 'glTF' ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length
  )
    return false
  const bin = 20 + bytes.readUInt32LE(12)
  if (
    bin + 8 >= bytes.length ||
    bytes.readUInt32LE(16) !== 0x4e4f534a ||
    bytes.readUInt32LE(bin + 4) !== 0x004e4942 ||
    bin + 8 + bytes.readUInt32LE(bin) !== bytes.length
  )
    return false
  const doc = JSON.parse(bytes.toString('utf8', 20, bin))
  return (
    doc?.asset?.version === '2.0' &&
    doc.accessors?.some((a: { type: string; count: number }) => a?.type === 'VEC3' && a.count > 0) &&
    doc.meshes?.length > 0
  )
}

async function validMap(bytes: Buffer): Promise<boolean> {
  if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') return false
  const { data, info } = await sharp(bytes, { limitInputPixels: 16 * 1024 * 1024 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return info.width > 1 && info.height > 1 && data.some((v, i) => v !== data[i % info.channels])
}

export async function validateSenseOutputs(task: SenseNovaTask, run: string, inputs: SenseNovaEvidence['inputs']) {
  const dir = join(run, task)
  const missing = new Error('SenseNova produced no valid ' + task + ' result')
  if (!(await fs.lstat(run)).isDirectory() || !(await fs.lstat(dir).catch(() => null))?.isDirectory()) throw missing
  const files: string[] = []
  const outputs: SenseNovaEvidence['outputs'] = []
  const pattern =
    task === 'recon3d'
      ? /_pts3d\.npy$|\.glb$/
      : task === 'camera_pose'
        ? /_pose\.json$/
        : task === 'bbox_detection'
          ? /\.txt$/
          : /\.png$/
  const names = (await fs.readdir(dir)).filter((n) => pattern.test(n) && !n.endsWith('_prompt.txt')).sort()
  if (!names.length || names.length > 32 || (task === 'recon3d' && !names.some((n) => n.endsWith('_pts3d.npy'))))
    throw missing
  for (const name of names) {
    const path = join(dir, name)
    const bytes = await read(
      path,
      task === 'recon3d' ? 512 : task === 'bbox_detection' || task === 'camera_pose' ? 4 : 64,
    )
    const valid =
      task === 'recon3d'
        ? name.endsWith('.glb')
          ? validGlb(bytes)
          : validPoints(bytes, inputs.length)
        : task === 'camera_pose'
          ? validPose(bytes, inputs.length)
          : task === 'bbox_detection'
            ? validBoxes(bytes)
            : await validMap(bytes)
    const sha256 = hash(bytes)
    if (!valid || inputs.some((input) => input.sha256 === sha256)) throw missing
    files.push(path)
    outputs.push({ file: name, sha256, bytes: bytes.length })
  }
  return { files, evidence: { task, inputs, outputs } }
}
