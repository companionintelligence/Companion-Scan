/** Reproduce the editor package for two synthetic sweeps of the same stage.
 * Never extend this exception for independent captures to a real device:
 * overlapping numeric positions or epoch numbers alone do not prove alignment. */
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { alignedPly, buildPackage, cameraDiagram, cameraMap, packageSource } from '../src/viewer/room-package.ts'
import { boundedFile } from './lib/room-geometry.mjs'

function need(condition, message) {
  if (!condition) throw Error(message)
}
const read = (dir, name, mb = 8) => boundedFile(join(dir, name), mb * 1024 * 1024)
const json = async (dir, name) => JSON.parse(await read(dir, name))
const views = async (dir) =>
  (await read(dir, 'keyframes.jsonl'))
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const encode = (data) => strToU8(JSON.stringify(data, null, 2) + '\n')

export async function simulatorPackage({ session, surface, arc, fit, simulation = false }) {
  const capture = await json(session, 'replay.json'),
    prior = await json(arc, 'replay.json')
  for (const sweep of [capture, prior])
    need(
      sweep.simulated === true &&
        sweep.source === 'Meta XR Simulator' &&
        sweep.trainingEye === 'left' &&
        sweep.name === capture.name,
      'Expected simulator sessions of the same room',
    )
  const stageFile = await read(session, 'room.json', 16)
  need(
    stageFile.equals(await read(arc, 'room.json', 16)),
    'The sweeps must have byte-identical native mesh and planes',
  )
  const stage = JSON.parse(stageFile)
  need(
    stage.alignedToScan === true &&
      stage.coordinates === 'local-stage-right-handed-y-up' &&
      stage.units === 'm' &&
      stage.mesh?.indices?.length > 0,
    'Missing aligned native mesh',
  )
  const report = await json(surface, 'report.json')
  const frames = await views(join(session, 'sess-meta-posed'))
  need(
    report.verified === true &&
      report.inputViews === frames.length &&
      frames.length === capture.poses &&
      report.nativeTriangles === stage.mesh.indices.length / 3,
    'Reconstruct the full session first',
  )
  const bytes = await read(surface, 'room.glb', 96)
  const source = packageSource(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), stage.epoch)
  need(
    source.model.reconstructed === 'mesh' &&
      source.model.texture === report.photo &&
      source.model.anchors.length === stage.planes.length &&
      source.model.anchors.every((a, i) => {
        const plane = stage.planes[i]
        return (
          a.tag === plane.label.replace(/ frame$/, '').toUpperCase() &&
          a.corners?.length === plane.corners.length &&
          a.corners.every((p, j) => p.every((n, k) => Math.abs(n - plane.corners[j][k]) < 1e-5))
        )
      }),
    'Surface measurements disagree with the stage',
  )
  const { sessionId, scanId, method } = await json(fit, 'geometry.json')
  need(
    /^sess-[a-z0-9-]+$/.test(sessionId) && method?.startsWith('COLMAP triangulation with recorded OpenXR poses'),
    'Expected a recorded-pose replay',
  )
  const dir = join(fit, sessionId)
  const originals = await views(join(arc, 'sess-meta-posed'))
  const train = await views(dir)
  need(
    originals.length === prior.poses &&
      train.length === prior.poses &&
      train.every(
        (f, i) =>
          f.index === i &&
          f.file === originals[i].file &&
          JSON.stringify(f.pose) === JSON.stringify(originals[i].pose),
      ),
    'The previous camera path differs from the training source',
  )
  const cameras = cameraMap(train, stage.epoch)
  const info = await json(fit, 'room.splat-train.manifest.json')
  const ply = alignedPly(
    {
      sessionId,
      scanId,
      info,
      bytes: await read(fit, 'room.splat.ply', 96),
      solverFrames: (await json(dir, 'colmap.poses.json')).frames,
    },
    train,
    cameras,
  )
  const base = await buildPackage(source, frames, {
    cutHeightM: 1.5,
    simulation: simulation ? { reviewed: true, bodies: [] } : undefined,
  })
  const files = unzipSync(base.bytes)
  files['gaussians.ply'] = ply
  files['splat-cameras.json'] = encode({
    convention: 'Camera to room, column major, +Y up, -Z forward, metres',
    epoch: stage.epoch,
    cameras,
  })
  files['splat-cameras.svg'] = strToU8(cameraDiagram(source.shell, cameras))
  const manifest = {
    ...base.manifest,
    simulated: true,
    room: capture.name,
    gaussianCount: info.gaussianCount,
    stageSha256: createHash('sha256').update(stageFile).digest('hex'),
    splatViews: cameras.length,
    splatSource:
      (JSON.stringify(originals) === JSON.stringify(frames) ? 'Same simulator sweep.' : 'Separate simulator sweep.') +
      ' Fixed camera poses checked against the original stage. See splat-cameras.json.',
    simulation: simulation ? 'Synthetic shell collision test only. No movable objects.' : 'Omitted',
  }
  for (const n of ['gaussians.ply', 'splat-cameras.json', 'splat-cameras.svg'])
    manifest.files[n] = files[n].length
  files['manifest.json'] = encode(manifest)
  const result = zipSync(files, { level: 0 })
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
  for (const [name, data] of Object.entries(unzipSync(result))) {
    if (!name.endsWith('.glb')) continue
    const doc = await io.readBinary(data)
    const reopened = await io.readBinary(await io.writeBinary(doc))
    const shape = (d) => {
      const root = d.getRoot(),
        xyz = root.listMeshes()[0].listPrimitives()[0].getAttribute('POSITION')
      return JSON.stringify([xyz.getCount(), xyz.getMin([]), xyz.getMax([]), root.listTextures().length])
    }
    need(shape(doc) === shape(reopened), 'Changed geometry or lost texture during round trip')
  }
  return { manifest, result }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({
    options: {
      session: { type: 'string' },
      surface: { type: 'string' },
      arc: { type: 'string' },
      fit: { type: 'string' },
      out: { type: 'string' },
      simulation: { type: 'boolean' },
    },
  })
  need(
    values.session && values.surface && values.arc && values.fit && values.out,
    'Pass --session SWEEP --surface RECONSTRUCTION --arc PRIOR_SWEEP --fit TRACKED_XR_RUN --out NEW.zip [--simulation]',
  )
  const { manifest, result } = await simulatorPackage(values)
  await writeFile(values.out, result, { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify(manifest))
}
