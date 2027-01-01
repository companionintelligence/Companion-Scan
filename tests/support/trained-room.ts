import { createHash } from 'node:crypto'

// A small, deterministic cloud for parser, rendering and offline tests. Brush
// 0.3 writes lexicographically sorted fields with the positions at the end.
export function trainedFixture(extraComments: string[] = []) {
  const n = 1024
  const names = ['f_dc_0', 'f_dc_1', 'f_dc_2',
    ...Array.from({ length: 45 }, (_, i) => 'f_rest_' + i).sort(), 'opacity', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
    'scale_0', 'scale_1', 'scale_2', 'x', 'y', 'z']
  const header = Buffer.from(['ply', 'format binary_little_endian 1.0', 'comment Synthetic test',
    ...extraComments, 'element vertex ' + n, ...names.map(name => 'property float ' + name), 'end_header', ''].join('\n'))
  const vertices = Buffer.alloc(n * names.length * 4)
  for (let i = 0; i < n; i++) {
    const x = i % 32 / 16 - 1, y = Math.floor(i / 32) / 16 - 1
    const values = [x, y, 0.8, ...Array(45).fill(0), 3, 1, 0, 0, 0, -2.8, -2.8, -3.1, x, y, -2 + 0.2 * Math.sin(12 * x)]
    values.forEach((v, j) => vertices.writeFloatLE(v, 4 * (i * names.length + j)))
  }
  const ply = Buffer.concat([header, vertices])
  const views = Array.from({ length: 10 }, (_, i) => ({
    sample: i + 1, psnr: 25, ssim: 0.87, coverage: 0.91, patchErrorPct: 11, row: 2, col: 1,
  }))
  const report = {
    schema: 'companion.trained-room.v1',
    trainer: 'brush-cli 0.3.0',
    measured: false,
    split: 'tail-10',
    trainingFrames: 28,
    iterations: 30_000,
    camera: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], fovY: 56 },
    sha256: createHash('sha256').update(ply).digest('hex'),
    bytes: ply.byteLength,
    quality: {
      passed: true, reasons: [] as string[], attempted: 10, registered: 10, scored: 10, psnr: 25,
      ssim: 0.87, coverage: 0.91, worst: { sample: 1, row: 2, col: 1, patchErrorPct: 11 },
      count: n, degree: 3, views,
    },
  }
  function pair() {
    return [
      { name: 'room.ply', mimeType: 'application/octet-stream', buffer: ply },
      { name: 'quality.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(report)) },
    ]
  }
  return { report, ply, pair, start: header.length }
}

export function sceneryFixture(markers = 1) {
  const fixture = trainedFixture(Array(markers).fill('comment companion.directional-rgb.v1'))
  const { report, ply } = fixture
  const scenery = {
    schema: 'companion.directional-rgb.v1', width: 2, height: 2,
    fx: 2.5, fy: 1.75, cx: 0.75, cy: 1.25, axes: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    rgba: '/wAA/wD/AP8AAP//AAAAAA==', sha256: '',
  }
  Object.assign(report, { schema: 'companion.trained-room.v2', scenery })
  function bind(model = createHash('sha256').update(ply).digest('hex')) {
    report.sha256 = model
    const { width, height, fx, fy, cx, cy, axes, rgba } = scenery
    const header = Buffer.alloc(112)
    header.writeUInt32LE(width)
    header.writeUInt32LE(height, 4)
    ;[fx, fy, cx, cy, ...axes.flat()].forEach((n, i) => header.writeDoubleLE(n, 8 + 8 * i))
    scenery.sha256 = createHash('sha256').update(model, 'hex').update(header).update(rgba, 'base64').digest('hex')
  }
  bind()
  return { ...fixture, scenery, bind }
}
