// Replay a previously exported Meta room to a separate, local, anonymous mock-mode editor.
import { readFile, writeFile, stat, access } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, hash } from './lib/simulator-gltf.mjs'

const [root, out, port] = process.argv.slice(2)
check(
  root && out && /^[1-9]\d{0,4}$/.test(port) && Number(port) < 65536,
  'Specify capture, export, and local editor port',
)
const origin = 'http://127.0.0.1:' + port
const json = async (file) => JSON.parse(await readFile(join(out, file), 'utf8'))
const save = async (file, data) => writeFile(join(out, file), JSON.stringify(data, null, 2) + '\n')
async function api(path, body) {
  const form = body instanceof FormData
  const r = await fetch(origin + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    ...(body
      ? {
          method: 'POST',
          ...(form ? { body } : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
        }
      : {}),
  })
  const txt = await r.text()
  check(r.ok, path + ' HTTP ' + r.status + ' ' + txt.slice(0, 300))
  return JSON.parse(txt)
}
check(
  (await api('/health')).mode === 'mock' && (await api('/authenticate/status')).enabled === false,
  'Requires a local mock editor with auth disabled',
)
const summary = await json('summary.json'),
  scan = await json('scan.json'),
  cameras = await json('cameras.json')
const file = await readFile(join(out, 'room.glb'))
check(
  scan.simulated === true &&
    summary.simulated &&
    hash(file) === summary.glbSha256 &&
    cameras.length === summary.cameras,
  'Re-export this simulator capture first',
)
const key = summary.name.replace(/[^A-Za-z0-9-]/g, '')
const existing = await access(join(out, 'editor.json')).then(
  () => true,
  (e) => {
    if (e.code === 'ENOENT') return false
    throw e
  },
)
const entry = existing ? await json('editor.json') : await uploadRoom()
check(
  entry.url === origin + '/viewer.html?world=' + encodeURIComponent(entry.slug) && /^[\w-]+$/.test(entry.scanId),
  'Editor entry belongs to a different server',
)
const { scanId, slug } = entry
const endpoint = '/worlds/' + encodeURIComponent(slug)
async function uploadRoom() {
  const captured = await Promise.all(
    cameras.map(async (c) => {
      check(/^(frames|right)\/[\w.-]+\.jpe?g$/i.test(c.file), 'Expected captured JPEG')
      const image = join(root, c.file)
      return { image, time: Math.trunc((await stat(image)).mtimeMs) }
    }),
  )
  const { projectId } = await api('/projects', { name: summary.name + ' · Meta XR' })
  const { shareSlug: slug } = await api('/projects/' + projectId + '/world')
  const { sessionId } = await api('/sessions', {})
  const endpoint = '/worlds/' + encodeURIComponent(slug)
  const xyz = ([x, y, z]) => ({ x, y, z })
  for (const [index, c] of cameras.entries()) {
    const form = new FormData()
    const { image, time } = captured[index]
    const meta = {
      index,
      timestamp: time,
      capturedAt: time,
      epoch: 0,
      pose: { position: xyz(c.position), rotation: { ...xyz(c.rotation), w: c.rotation[3] } },
      intrinsics: {
        fovYDeg: (2 * Math.atan(c.h / (2 * c.fy)) * 180) / Math.PI,
        aspect: c.w / c.h,
        width: c.w,
        height: c.h,
        sourceWidth: c.w,
        sourceHeight: c.h,
        fx: c.fx,
        fy: c.fy,
        cx: c.cx,
        cy: c.cy,
        source: 'synthetic',
        perFrame: true,
      },
    }
    form.append('image', new Blob([await readFile(image)], { type: 'image/jpeg' }), 'kf-' + index + '.jpg')
    form.append('meta', JSON.stringify(meta))
    check((await api('/sessions/' + sessionId + '/keyframes', form)).index === index, 'Camera upload order changed')
  }
  const form = new FormData()
  form.append('file', new Blob([file], { type: 'model/gltf-binary' }), key + '.glb')
  form.append(
    'metadata',
    JSON.stringify({
      ...scan,
      projectId,
      sessionId,
      exportedAt: new Date().toISOString(),
      capturedAt: new Date(captured[0].time).toISOString(),
      keyframeCount: cameras.length,
    }),
  )
  const upload = await api('/upload-scan', form)
  check(upload.size === file.length, 'Incomplete GLB')
  const finalized = await api('/sessions/' + sessionId + '/finalize', {
    glbFilename: upload.filename,
    pointCount: 0,
    detectionCount: scan.detectionCount,
    poseCount: cameras.length,
  })
  check(finalized.keyframeCount === cameras.length, 'Incomplete keyframes')
  const { scanId } = (await api(endpoint)).scans.find((s) => s.filename === upload.filename)
  const entry = {
    key,
    projectId,
    sessionId,
    slug,
    scanId,
    url: origin + '/viewer.html?world=' + encodeURIComponent(slug),
    filename: upload.filename,
  }
  await save('editor.json', entry)
  console.log(entry)
  return entry
}
const settle = async () => {
  for (let i = 0; i < 180; i++) {
    await sleep(600)
    const jobs = await api(endpoint + '/jobs')
    if (!jobs.some((j) => ['processing', 'queued'].includes(j.status)))
      return jobs.map(({ type, status, error }) => ({ type, status, error }))
  }
  throw new Error('Timeout waiting on room processing')
}
const jobs = await settle()
if (!jobs.some((j) => j.type === 'floor-plan'))
  await api(endpoint + '/jobs', { type: 'floor-plan', scanId, payload: { source: 'viewer-floor-plan' } })
if (!jobs.some((j) => j.type === 'thing-correspondence'))
  await api(endpoint + '/jobs', { type: 'thing-correspondence' })
const result = await settle()
const frames = await api(endpoint + '/frames/' + scanId + '?limit=2000')
const world = await api(endpoint)
const graph = await api(endpoint + '/scene-graph')
const inventory = await api(endpoint + '/inventory')
await save('scene-graph.json', graph)
await save('inventory.json', inventory)
const row = world.scans.find((s) => s.scanId === scanId)
check(row?.filename === entry.filename, 'Unexpected editor scan')
const stored = await api('/scans/' + encodeURIComponent(row.filename.replace(/\.glb$/, '.floor-plan.manifest.json')))
check(
  stored.status === 'ok' && stored.areaM2 === summary.areaM2 && stored.ceilingHeightM === summary.heightM,
  'Editor measurements differ from export',
)
const report = {
  frames: frames.count,
  nodes: graph.nodes.length,
  inventory: inventory.count,
  surfaces: stored.scene?.planeCount,
  jobs: result,
}
await save('verification.json', report)
console.log(report)
check(
  report.inventory === summary.objects &&
    report.surfaces === summary.surfaces &&
    report.frames === cameras.length &&
    result.some((j) => j.type === 'floor-plan' && j.status === 'completed'),
  'Check replay result',
)
