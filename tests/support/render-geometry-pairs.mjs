// Two interlaced capture paths and a separate scoring path. Simulate a stable
// tracking frame in each pass. The scorer introduces a known registration error.
import { writeFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { captureRow, openRoomRenderer, pathFor } from './render-continuous-walk.mjs'
import { captureViews } from './geometry-views.mjs'
import { registeredDepth } from './guided-confirmation.mjs'

const [rooms, out, mode] = process.argv.slice(2)
const write = (file, data) => writeFile(file, data, { flag: 'wx', mode: 0o600 })
for (const entry of await readdir(rooms, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const dir = join(out, entry.name)
  let frameCount = 0
  const { reference, render } = await openRoomRenderer(join(rooms, entry.name))
  const { cameras } = pathFor(reference.map(pair => pair.left), 'simulated')
  for (const [offset, name] of ['first', 'second', 'holdout'].entries()) {
    const dest = join(dir, name)
    await mkdir(dest, { recursive: true })
    const records = []
    for (const [index, camera] of captureViews(cameras, offset, mode).entries()) {
      const { bytes, depth, mask } = await render(camera, mode === '--return-support' && offset === 0 && index >= 42)
      const matrix = new Matrix4().fromArray(camera.transform.flat()).transpose()
      const position = new Vector3().setFromMatrixPosition(matrix)
      const { x, y, z, w } = new Quaternion().setFromRotationMatrix(matrix)
      const pose = { position, rotation: { x, y, z, w } }
      const row = captureRow({ index, timestamp: index * 400, pose, arRunId: 'virtual-' + entry.name + '-' + name, epoch: 0 }, bytes)
      const raw = registeredDepth(depth, mask)
      row.depth = { width: camera.w, height: camera.h, intrinsics: row.intrinsics, registration: 'color-frame',
        type: 'uint16le', unit: 'millimetre', encoding: 'raw', file: row.file.replace('.jpg', '.depth') }
      row.depthSha256 = createHash('sha256').update(raw).digest('hex')
      await write(join(dest, row.file), bytes)
      await write(join(dest, row.depth.file), raw)
      records.push(JSON.stringify(row))
    }
    frameCount += records.length
    await write(join(dest, 'keyframes.jsonl'), records.join('\n') + '\n')
  }
  console.log(entry.name, frameCount, 'RGB-D views')
}
