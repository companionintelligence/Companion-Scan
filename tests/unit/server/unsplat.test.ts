import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import { arkitGaussians, splatKitPly } from './layers_fixture.ts'
import { companionSession, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { referenceFrame, referenceLayout, referenceScene } from '../../../server/unsplat/capture.ts'
import { markScansBeingDeleted } from '../../../server/scan_job_guard.ts'
import { unsplatDownload } from '../../../server/unsplat/download.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import type { SplatAlignManifest } from '../../../src/world/types.ts'

const position = { x: 1, y: 2, z: 3 }
const rotation = { x: 0, y: 0, z: 0, w: 1 }
const object = { label: 'desk', position, rotation, scale: { x: 1, y: 2, z: 0.5 } }
const obb = { center: position, rotation, size: object.scale, basis: 'scene-volume' }
const scan = {
  owner: { email: 'private@example.com' }, address: 'hidden address',
  detections: [{ label: 'desk', worldPos: position, obb, description: 'hidden notes' },
    { label: 'estimate', worldPos: position, obb: { ...obb, basis: 'bbox-at-distance' } }],
}
const path = '/scans/room.glb/unsplat.zip'

test('Unsplat download uses scan admission, streams an intact PLY and only the allowed metadata, writes no files', async () => {
  const ply = splatKitPly(arkitGaussians(2500))
  const server = await startServer(SIGN_IN_ON, async ({ scansDir }) => {
    const base = scansDir + '/room'
    await fs.writeFile(base + '.json', JSON.stringify(scan))
    await fs.writeFile(base + '.splat.ply', ply)
    await fs.writeFile(base + '.splat-train.manifest.json', JSON.stringify({ tool: 'splatkit', status: 'ok', params: { python: '/secret/path' } }))
    await fs.writeFile(base + '.splat-detect.manifest.json', JSON.stringify({ status: 'ok', input: 'splat' }))
    await fs.writeFile(base + '.interactions.json', JSON.stringify({ objects: [object] }))
    await fs.writeFile(base + '.roomplan.json', 'private room')
  })
  try {
    const auth = { bearer: await companionSession() }
    assertEquals((await server.get(path)).status, 401)
    assertEquals((await server.get(path, { token: 'a-share-token' })).status, 401)
    assertEquals((await server.request('HEAD', path, auth)).status, 200)
    const before = await fs.readdir(server.scansDir)
    const response = await server.get(path, auth)
    assertEquals(response.status, 200, server.log())
    assertEquals(response.headers.get('content-type'), 'application/zip')
    assertEquals(response.headers.get('content-disposition'), 'attachment; filename="room.unsplat.zip"')
    assertEquals(response.headers.get('cache-control'), 'private, no-store')
    assertEquals(response.headers.get('x-content-type-options'), 'nosniff')
    const zip = unzipSync(response.body)
    assert(Buffer.from(ply).equals(zip['capture.ply']!))
    assert(zip['prepare.py'] && zip['install.mjs'] && zip['README.md'])
    const manifest = JSON.parse(new TextDecoder().decode(zip['capture.json']))
    assertEquals(manifest.toolsIncluded, !!zip['unsplat/LICENSE'])
    if (manifest.toolsIncluded) assert(zip['unsplat/tools/export_edit_scene.py'] && zip['unsplat/tools/export_usd_scene.py'])
    assertEquals(manifest.layout.count, 2500)
    assertEquals(manifest.frame.scale, 'metric')
    assertEquals(manifest.frame.fromPly.slice(0, 6), [-1, 0, 0, 0, 0, -1])
    assertEquals(manifest.boxes, [{ label: 'desk', center: position, rotation, size: object.scale, source: 'scene-volume' }])
    for (const secret of ['private@example.com', 'hidden address', 'hidden notes', '/secret/path', 'private room']) {
      assertFalse(response.text.includes(secret))
    }
    assertEquals(await fs.readdir(server.scansDir), before)
    for (const file of ['room.opt.glb', 'room.json', '..%2Froom.glb', 'room%5Cfoo.glb']) {
      assert((await server.get('/scans/' + file + '/unsplat.zip', auth)).status >= 400)
    }
    assertEquals((await server.get('/scans/absent.glb/unsplat.zip', auth)).status, 404)
    await fs.writeFile(server.scansDir + '/room.splat.ply', ply.subarray(0, -1))
    assertEquals((await server.get(path, auth)).status, 422)
    await fs.unlink(server.scansDir + '/room.splat.ply')
    assertEquals((await server.get(path, auth)).status, 404)
  } finally {
    await server.stop()
  }
})

test('Unsplat reads only complete float splats and keeps solver scale and up only with a usable fit', () => {
  assertEquals(referenceLayout(new Uint8Array(), 0), null)
  const bad = splatKitPly(arkitGaussians(), { extraHeader: ['property float x'] })
  assertEquals(referenceLayout(bad, bad.length), null)
  const train = { tool: 'brush', poseFrame: 'solver' }
  const fit: SplatAlignManifest = {
    schemaVersion: 1, status: 'ok', tool: 'umeyama', createdAt: '2026-12-12T00:00:00Z',
    residualM: 0.05, correspondenceCount: 7, scale: 2, scaleKind: 'metric',
    projectTransform: [2, 0, 0, 123, 0, 2, 0, 42, 0, 0, 2, 97, 0, 0, 0, 1],
    params: { minCorrespondences: 5, maxResidualM: 0.2 },
  }
  const aligned = referenceFrame(train, fit)
  assertEquals(aligned.scale, 'metric')
  assertEquals(aligned.fromPly, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1])
  for (const change of [{ residualM: undefined }, { residualM: 5 }, { correspondenceCount: 2 }, { scale: 1 },
    { determined: { scale: true, up: false, heading: false, origin: false } }, { projectTransform: [0] }]) {
    assertEquals(referenceFrame(train, { ...fit, ...change }).source, 'unplaced')
  }
  const length = { ...fit, tool: 'known-distance' as const }
  assertEquals(referenceFrame(train, length).source, 'unplaced')
  const axes = { scale: true, up: false, heading: false, origin: false }
  assertEquals(referenceFrame(train, { ...length, determined: axes }).source, 'unplaced')
  assertEquals(referenceFrame(train, { ...length, determined: { ...axes, up: true } }).scale, 'metric')
  assertEquals(referenceFrame({ poseFrame: 'mixed' }, fit).scale, 'unknown')
  assertEquals(referenceFrame({ poseFrame: 'capture' }, fit, 'estimated-metric').scale, 'estimated-metric')
  assertEquals(referenceFrame({ poseFrame: 'capture' }, fit).fromPly[0], 1)
})

test('Unsplat accepts splat-detect boxes only from a current splat, and drops a download during deletion', async () => {
  const dir = await makeTempDir()
  const base = dir + '/room'
  const filename = 'room.glb'
  try {
    await fs.writeFile(base + '.glb', '')
    await fs.writeFile(base + '.splat.ply', splatKitPly(arkitGaussians()))
    const mtime = (await fs.stat(base + '.splat.ply')).mtimeMs
    await fs.writeFile(base + '.interactions.json', JSON.stringify({ objects: [object, { ...object, rotation: {} },
      { ...object, scale: { x: -1, y: 1, z: 1 } }] }))
    const manifest = base + '.splat-detect.manifest.json'
    await fs.writeFile(manifest, JSON.stringify({ status: 'ok', input: 'lingbot-point-cloud' }))
    assertEquals((await referenceScene(base, mtime)).boxes, [])
    await fs.writeFile(manifest, JSON.stringify({ status: 'ok', input: 'splat' }))
    const scene = await referenceScene(base, mtime)
    assertEquals(scene.frame.source, 'unplaced')
    assertEquals(scene.boxes.map(box => box.source), ['splat-detect'])
    await fs.writeFile(base + '.interactions.json', JSON.stringify([object]))
    assertEquals((await referenceScene(base, mtime)).boxes, scene.boxes)
    assertEquals((await referenceScene(base, mtime + 60_000)).boxes, [])
    const interrupted = await unsplatDownload(dir, filename, false)
    const release = markScansBeingDeleted([filename])
    try {
      await assertRejects(() => interrupted.arrayBuffer(), Error, 'Splat no longer available')
    } finally {
      release()
    }
    await (await unsplatDownload(dir, filename, false)).body!.cancel()
    const changing = await unsplatDownload(dir, filename, false)
    await fs.appendFile(base + '.splat.ply', 'changed')
    await assertRejects(() => changing.arrayBuffer(), Error, 'Splat changed during download')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
