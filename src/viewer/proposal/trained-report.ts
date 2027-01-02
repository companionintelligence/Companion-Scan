/** The review reads an untrusted pair of local files. A digest associates the
 * model with its report. It cannot authenticate the trainer or the scores. */
export const MAX_TRAINED_BYTES = 128 * 1024 * 1024
const MAX_GAUSSIANS = 500_000
const MAX_REPORT = 256 * 1024
const SCENERY = 'companion.directional-rgb.v1'

export interface DirectionalScenery {
  width: number
  height: number
  fx: number
  fy: number
  cx: number
  cy: number
  axes: number[][]
  rgba: Uint8Array<ArrayBuffer>
}

export interface ImageScore {
  sample: number
  psnr: number
  ssim: number
  coverage: number
  row: number
  col: number
  patchErrorPct: number
}
export interface TrainedRoom {
  bytes: ArrayBuffer
  scenery?: DirectionalScenery
  wideView?: { supported: number, samples: number, thinBands: string[] }
  camera: { transform: number[][], fovY: number, fovX?: number, height?: number }
  iterations: number
  trainingFrames: number
  quality: {
    count: number
    degree: number
    passed: boolean
    registered: number
    scored: number
    attempted: number
    psnr: number | null
    ssim: number | null
    coverage: number | null
    worst: Pick<ImageScore, 'sample' | 'row' | 'col' | 'patchErrorPct'> | null
    reasons: string[]
    views: ImageScore[]
  }
}

function requireReport(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid trained room')
}
const within = (v: number, low: number, high: number) => Number.isFinite(v) && v >= low && v <= high
const count = (v: number, low: number, high: number) => Number.isSafeInteger(v) && within(v, low, high)

/** Keep the flat preview inside both recorded fields of view. XR supplies its
 * own projection. Older reports only recorded the vertical angle. */
export function previewFov({ fovX, fovY }: Pick<TrainedRoom['camera'], 'fovX' | 'fovY'>, aspect: number) {
  if (fovX === undefined) return fovY
  const halfDegree = Math.PI / 360
  return Math.min(fovY, Math.atan(Math.tan(fovX * halfDegree) / aspect) / halfDegree)
}

function checkCamera({ transform: m, fovY, fovX, height }: TrainedRoom['camera']) {
  requireReport(height === undefined || count(height, 1, 32768))
  requireReport(fovX === undefined || within(fovX, 1, 179))
  requireReport(within(fovY, 1, 179) && Array.isArray(m) && m.length === 4 &&
    m.every(row => Array.isArray(row) && row.length === 4 && row.every(n => within(n, -1e6, 1e6))))
  requireReport(m[3].every((v, i) => v === Number(i === 3)))
  checkRotation(m, 0.002)
}

function checkRotation(m: number[][], tolerance: number) {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = m[i][0] * m[j][0] + m[i][1] * m[j][1] + m[i][2] * m[j][2]
      requireReport(Math.abs(dot - Number(i === j)) < tolerance)
    }
  }
  const [a, b, c] = m
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  requireReport(det > 0)
  return det
}

const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')

async function readScenery(data: Omit<DirectionalScenery, 'rgba'> & {
  schema: string, sha256: string, rgba: string
}, modelDigest: Uint8Array): Promise<DirectionalScenery> {
  requireReport(data?.schema === SCENERY && Object.keys(data).length === 10 &&
    typeof data.sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.sha256))
  const { width, height, fx, fy, cx, cy, axes } = data
  requireReport(count(width, 1, 512) && count(height, 1, 512) && width * height <= 45_000 &&
    within(fx, 1, 8192) && within(fy, 1, 8192) && within(cx, 0, width) && within(cy, 0, height))
  requireReport(Array.isArray(axes) && axes.length === 3 &&
    axes.every(row => Array.isArray(row) && row.length === 3 && row.every(Number.isFinite)))
  requireReport(Math.abs(checkRotation(axes, 1e-5) - 1) < 1e-5)
  const length = width * height * 4
  requireReport(typeof data.rgba === 'string' && data.rgba.length === 4 * Math.ceil(length / 3))
  const raw = atob(data.rgba)
  requireReport(raw.length === length && btoa(raw) === data.rgba)

  // Bind the atlas and its projection to this PLY. Match the trainer's
  // little-endian binary layout independently of JSON number formatting.
  const params = [fx, fy, cx, cy, ...axes.flat()]
  const offset = 32 + 8 + 8 * params.length
  const buffer = new ArrayBuffer(offset + length)
  new Uint8Array(buffer).set(modelDigest)
  const header = new DataView(buffer)
  header.setUint32(32, width, true)
  header.setUint32(36, height, true)
  params.forEach((n, i) => header.setFloat64(40 + i * 8, n, true))
  const rgba = new Uint8Array(buffer, offset)
  let visible = false
  for (let i = 0; i < length; i += 4) {
    for (let c = 0; c < 4; c++) rgba[i + c] = raw.charCodeAt(i + c)
    if (rgba[i + 3] === 255) visible = true
    else requireReport(rgba[i + 3] === 0 && !rgba[i] && !rgba[i + 1] && !rgba[i + 2])
  }
  requireReport(visible && hex(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))) === data.sha256)
  return { width, height, fx, fy, cx, cy, axes, rgba }
}

function checkQuality(q: TrainedRoom['quality']) {
  requireReport(q.attempted === 10 && count(q.registered, 0, 10) && count(q.scored, 0, q.registered))
  requireReport(count(q.count, 1, MAX_GAUSSIANS) && count(q.degree, 0, 3))
  requireReport(typeof q.passed === 'boolean' && Array.isArray(q.reasons) && q.reasons.length <= 32 &&
    q.reasons.every(r => typeof r === 'string' && r.length <= 128) && q.passed === !q.reasons.length)
  requireReport(Array.isArray(q.views) && q.views.length === q.scored)
  const samples = new Set<number>()
  for (const v of q.views) {
    requireReport(count(v.sample, 1, 10) && !samples.has(v.sample) && count(v.row, 0, 3) && count(v.col, 0, 3) &&
      within(v.psnr, 0, 120) && within(v.ssim, -1, 1) && within(v.coverage, 0, 1) &&
      within(v.patchErrorPct, 0, 100))
    samples.add(v.sample)
  }
  if (!q.scored) {
    requireReport(!q.passed && q.worst === null && q.psnr === null && q.ssim === null && q.coverage === null)
    return
  }
  for (const key of ['psnr', 'ssim', 'coverage'] as const) {
    const avg = q.views.reduce((sum, v) => sum + v[key], 0) / q.scored
    const mean = q[key]
    requireReport(mean !== null && Number.isFinite(mean) && Math.abs(mean - avg) < 0.0001)
  }
  const w = q.worst
  requireReport(w && q.views.some(v => v.sample === w.sample && v.col === w.col && v.row === w.row &&
    v.patchErrorPct === w.patchErrorPct) && w.patchErrorPct === Math.max(...q.views.map(v => v.patchErrorPct)))
  // Never present a green result from an incomplete or contradictory set.
  if (q.passed) requireReport(q.count >= 1000 && q.scored === 10 &&
    q.views.every(v => v.coverage >= 0.90 && v.psnr >= 22 && v.ssim >= 0.8 && v.patchErrorPct <= 25))
}

// Validate before dispatching to Spark's binary decoder. Only one vertex table,
// bounded float fields and no trailer, alternate element counts or list data.
function checkPly(bytes: ArrayBuffer, q: TrainedRoom['quality'], hasScenery: boolean) {
  const data = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8192))
  const header = new TextDecoder('latin1').decode(data).match(/^ply\r?\n[\x20-\x7e\r\n]+?\nend_header\r?\n/)
  requireReport(header)
  const all = header[0].trim().split(/\r?\n/)
  requireReport(all.filter(line => line === 'comment ' + SCENERY).length === Number(hasScenery))
  const lines = all.filter(line => !line.startsWith('comment '))
  requireReport(lines[1] === 'format binary_little_endian 1.0' && lines[2] === 'element vertex ' + q.count)
  const properties = lines.slice(3, -1).map(line => {
    requireReport(line.startsWith('property float '))
    return line.slice(15)
  })
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2',
    'rot_0', 'rot_1', 'rot_2', 'rot_3']
  if (properties.includes('nx')) names.push('nx', 'ny', 'nz')
  for (let i = 0; i < 3 * ((q.degree + 1) ** 2 - 1); i++) names.push('f_rest_' + i)
  const stride = names.length * 4
  const offset = header[0].length
  requireReport(properties.length === names.length && names.every(n => properties.includes(n)) &&
    bytes.byteLength === offset + stride * q.count)
  const floats = new DataView(bytes, offset)
  const rot = [0, 1, 2, 3].map(i => properties.indexOf('rot_' + i) * 4)
  const scale = [0, 1, 2].map(i => properties.indexOf('scale_' + i) * 4)
  for (let row = 0; row < floats.byteLength; row += stride) {
    for (let field = 0; field < stride; field += 4) {
      requireReport(within(floats.getFloat32(row + field, true), -1e6, 1e6))
    }
    let length = 0
    for (const i of rot) length += floats.getFloat32(row + i, true) ** 2
    requireReport(length > 1e-16)
    for (const i of scale) requireReport(within(floats.getFloat32(row + i, true), -100, 20))
  }
}

export async function readTrainedRoom(files: File[]): Promise<TrainedRoom> {
  const ply = files.find(f => /\.ply$/i.test(f.name))
  const json = files.find(f => /\.json$/i.test(f.name))
  requireReport(files.length === 2 && ply && json && ply.size <= MAX_TRAINED_BYTES && json.size <= MAX_REPORT)
  const report = JSON.parse(await json.text())
  const hasScenery = report?.schema === 'companion.trained-room.v2'
  requireReport((hasScenery || report?.schema === 'companion.trained-room.v1') &&
    hasScenery === (report.scenery !== undefined) && report.bytes === ply.size &&
    report.trainer === 'brush-cli 0.3.0' && report.split === 'tail-10' && report.measured === false &&
    count(report.trainingFrames, 8, 1e6) && count(report.iterations, 1, 1e7) &&
    typeof report.sha256 === 'string' && /^[a-f0-9]{64}$/.test(report.sha256))
  const { camera, quality, trainingFrames, iterations, wideView } = report
  if (wideView !== undefined) {
    requireReport(wideView?.fieldDegrees === 90 && wideView.minimumPhotos === 2 &&
      wideView.samples === 9216 && count(wideView.supported, 0, wideView.samples) &&
      Array.isArray(wideView.thinBands) && wideView.thinBands.length <= 4 &&
      new Set(wideView.thinBands).size === wideView.thinBands.length &&
      wideView.thinBands.every((v: unknown) => typeof v === 'string' && ['top', 'bottom', 'left', 'right'].includes(v)))
  }
  checkCamera(camera)
  checkQuality(quality)
  if (quality.passed) requireReport(iterations === 30_000 && quality.degree === 3)
  const bytes = await ply.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  requireReport(hex(digest) === report.sha256)
  checkPly(bytes, quality, hasScenery)
  const scenery = hasScenery ? await readScenery(report.scenery, digest) : undefined
  return { camera, quality, trainingFrames, iterations, bytes, wideView, scenery }
}

export function angleAdvice({ wideView: w, scenery }: TrainedRoom) {
  const note = scenery ? 'Distant scenery follows your viewing direction only. It has no measured depth. ' : ''
  if (!w) return note + 'Check the edges in VR. This report has no wide view estimate.'
  const extent = (w.supported * 100 / w.samples).toFixed(1) + '% of 90° view directions in two photos. '
  return note + extent + (w.thinBands.length
    ? 'VR may show streaks. Overlap another pass toward the ' + w.thinBands.join(', ') + '.'
    : 'Check edges in VR. Camera angles alone cannot confirm visible detail.')
}
