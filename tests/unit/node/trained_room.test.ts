import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { trainedFixture } from '../../support/trained-room.ts'
import { readTrainedRoom } from '../../../src/viewer/proposal/trained-report.ts'

function open(fixture: ReturnType<typeof trainedFixture>) {
  const files = fixture.pair().map(({ name, buffer }) => new File([Uint8Array.from(buffer)], name))
  return readTrainedRoom(files.reverse())
}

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
