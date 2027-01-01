import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { sceneryFixture, trainedFixture } from '../../support/trained-room.ts'
import { angleAdvice, previewFov, readTrainedRoom } from '../../../src/viewer/proposal/trained-report.ts'

function open(fixture: ReturnType<typeof trainedFixture>) {
  const files = fixture.pair().map(({ name, buffer }) => new File([Uint8Array.from(buffer)], name))
  return readTrainedRoom(files.reverse())
}

test('directional RGB uses the trainer digest layout and never upgrades the geometry verdict', async () => {
  const f = sceneryFixture()
  // Shared trainer vector with a non-symmetric rotation and fractional intrinsics.
  f.bind('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
  assert.equal(f.scenery.sha256, 'f6db37b12b3b3feba0ad89d5ff90f35c2d58c8d91e238570ff82373b5a39bd83')
  f.bind()
  const read = await open(f)
  assert.deepEqual(read.scenery?.rgba, Uint8Array.from(Buffer.from(f.scenery.rgba, 'base64')))
  assert.match(angleAdvice(read), /no measured depth/)
  f.report.quality.reasons.push('geometry')
  await assert.rejects(open(f))
  f.report.quality.passed = false
  assert.equal((await open(f)).quality.passed, false)
  const legacy = await open(trainedFixture())
  assert.equal(legacy.scenery, undefined)
  assert.doesNotMatch(angleAdvice(legacy), /scenery/)
})

test('a v2 scene requires exactly one PLY marker and its matching model, pixels and projection', async () => {
  await assert.rejects(open(sceneryFixture(0)))
  await assert.rejects(open(sceneryFixture(2)))
  const plain = trainedFixture()
  Object.assign(plain.report, { scenery: null })
  await assert.rejects(open(plain))
  const edits: Array<(f: ReturnType<typeof sceneryFixture>) => void> = [
    f => { f.report.schema = 'companion.trained-room.v1' },
    f => { Object.assign(f.report, { schema: 'companion.trained-room.v1', scenery: undefined }) },
    f => { Object.assign(f.report, { scenery: undefined }) },
    f => { Object.assign(f.report, { scenery: null }) },
    f => { f.scenery.fx += 0.01 },
    f => { f.scenery.axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    f => { f.scenery.rgba = f.scenery.rgba.replace('/', 'A') },
    f => {
      f.ply.writeFloatLE(0.5, f.start)
      f.report.sha256 = createHash('sha256').update(f.ply).digest('hex')
    },
  ]
  for (const edit of edits) {
    const f = sceneryFixture()
    edit(f)
    await assert.rejects(open(f), edit.toString())
  }
})

test('even a matching digest cannot admit malformed, empty, out-of-bounds or hidden scenery', async () => {
  const colors = (...rgba: number[]) => Buffer.from([...rgba, 255, 0, 0, 255, ...Array(8).fill(0)]).toString('base64')
  for (const change of [
    { schema: 'other' }, { uri: 'https://example.invalid' }, { fx: 0 }, { fy: 8193 }, { cx: -0.1 }, { cy: 3 },
    { axes: [[1, 0, 0], [0, -1, 0], [0, 0, 1]] }, { axes: [[1, 0.0001, 0], [0, 1, 0], [0, 0, 1]] },
    { axes: [[1.000004, 0, 0], [0, 1.000004, 0], [0, 0, 1.000004]] },
    { axes: [[1, 0, 0], [0, 1, 0], [0, 0]] }, { rgba: colors(1, 0, 0, 0) }, { rgba: colors(9, 1, 1, 254) },
    { rgba: Buffer.alloc(16).toString('base64') }, { rgba: '/wAA/wD/AP8AAP//AAAAAB==' },
    { rgba: 'AAAA' }, { width: 513, height: 2, rgba: Buffer.alloc(513 * 2 * 4, 255).toString('base64') },
    { width: 225, height: 201, rgba: Buffer.alloc(225 * 201 * 4, 255).toString('base64') },
  ]) {
    const f = sceneryFixture()
    Object.assign(f.scenery, change)
    f.bind()
    await assert.rejects(open(f), Object.keys(change).join(','))
  }
  const full = sceneryFixture()
  Object.assign(full.scenery, { width: 225, height: 200, rgba: Buffer.alloc(180000, 255).toString('base64') })
  full.bind()
  assert.equal((await open(full)).scenery?.rgba.length, 180000)
})

test('wide screens stay inside the opening photo and rotation restores the original vertical angle', async () => {
  const fixture = trainedFixture()
  Object.assign(fixture.report.camera, { fovX: 73.7, fovY: 58.44 })
  const { camera } = await open(fixture)
  const aspect = 1.891
  const vertical = previewFov(camera, aspect)
  const horizontal = Math.atan(Math.tan(vertical * Math.PI / 360) * aspect) * 360 / Math.PI
  assert.ok(vertical < camera.fovY)
  assert.ok(Math.abs(horizontal - 73.7) < 1e-6)
  assert.equal(previewFov(camera, 9 / 16), 58.44)
  assert.equal(previewFov({ fovY: 58.44 }, aspect), 58.44)
})

test('the two local files are paired by digest and their contents validated independently', async () => {
  const f = trainedFixture()
  const read = await open(f)
  assert.deepEqual(read.quality, f.report.quality)
  assert.equal(read.bytes.byteLength, f.ply.length)
  f.ply.writeFloatLE(12, f.start)
  await assert.rejects(open(f))
  await assert.rejects(readTrainedRoom([new File([f.ply], 'room.ply')]))
  await assert.rejects(readTrainedRoom([new File([f.ply], 'room.ply'), new File([' '.repeat(262145)], 'quality.json')]))
})

test('a matching SHA cannot legalize a malformed header, non-finite position, oversized scale or zero quaternion', async () => {
  for (const mutate of [
    (b: Buffer) => b.write('element vertex 9999', b.indexOf('element vertex')),
    (b: Buffer) => b.write('property uchar', b.indexOf('property float')),
    (b: Buffer) => b.writeFloatLE(NaN, b.length - 4),
    (b: Buffer) => b.writeFloatLE(130, b.length - 16),
    (b: Buffer) => b.writeFloatLE(0, b.length - 40),
  ]) {
    const f = trainedFixture()
    mutate(f.ply)
    f.report.sha256 = createHash('sha256').update(f.ply).digest('hex')
    await assert.rejects(open(f))
  }
})

test('incomplete and contradictory reports never show a passing result', async () => {
  type Report = ReturnType<typeof trainedFixture>['report']
  const edits: Array<(r: Report) => void> = [
    r => { r.schema = 'unknown' },
    r => { r.bytes-- },
    r => { r.measured = true },
    r => { r.split = 'seen' },
    r => { r.iterations = 29999 },
    r => { r.trainingFrames = 1 },
    r => { r.iterations = -1 },
    r => { r.quality.count = 500001 },
    r => { r.quality.degree = 2 },
    r => { r.quality.views[1].sample = 1 },
    r => { r.quality.registered = 9 },
    r => { r.quality.reasons = ['geometry'] },
    r => { r.quality.scored = 9; r.quality.views.pop() },
    r => { r.quality.views[3].psnr = 21; r.quality.psnr = 24.6 },
    r => { r.quality.coverage = 0.95 },
    r => { r.quality.worst.patchErrorPct = 4 },
    r => { r.camera.transform[1][1] = -1 },
    r => { r.camera.transform[3][3] = 0 },
    r => { r.camera.fovY = 0 },
    r => { Object.assign(r.camera, { fovX: 180 }) },
    r => { Object.assign(r.camera, { fovX: '73' }) },
    r => { Object.assign(r.camera, { height: -1 }) },
  ]
  for (const edit of edits) {
    const f = trainedFixture()
    edit(f.report)
    await assert.rejects(open(f), edit.toString())
  }
})

test('an honest report can show failed camera registration, including zero scored views', async () => {
  const f = trainedFixture()
  Object.assign(f.report.quality, { passed: false, reasons: ['registration'], views: [], registered: 0,
    scored: 0, psnr: null, ssim: null, coverage: null, worst: null })
  assert.equal((await open(f)).quality.passed, false)
  Object.assign(f.report.quality, { passed: true, reasons: [] })
  await assert.rejects(open(f))
})
