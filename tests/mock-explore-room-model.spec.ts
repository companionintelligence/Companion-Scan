import { test, expect, type Page } from '@playwright/test'
import { buildGlb } from './unit/server/khr_glb_fixture'

test.use({ serviceWorkers: 'block' })
const cloud = Buffer.from(
  buildGlb([
    {
      name: 'Points',
      attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 1, 0, 1, 0, 1, -1, 2, -1] }],
    },
  ]),
)
const file = { name: 'test.glb', mimeType: 'model/gltf-binary', buffer: cloud }

/** The page in a phone app: what its share sheet got, and what the sheet answers (nothing when an app took the file). */
async function inPhoneApp(page: Page) {
  const phone = { shared: [] as { name: string; data: Buffer }[], answer: '' }
  await page.exposeFunction('shareSheet', (name: string, base64: string) => {
    phone.shared.push({ name, data: Buffer.from(base64, 'base64') })
    return phone.answer
  })
  await page.addInitScript(() => {
    const { shareSheet } = window as unknown as { shareSheet(name: string, base64: string): Promise<string> }
    const cache = new Map<string, { name: string; base64: string }>()
    Object.assign(window, {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          ScanExport: {
            async prepare(prepared: { name: string; base64: string }) {
              const uri = 'file:///cache/' + prepared.name
              cache.set(uri, prepared)
              return { uri }
            },
          },
          Share: {
            async share({ files }: { files: string[] }) {
              for (const uri of files) {
                const refused = await shareSheet(cache.get(uri)!.name, cache.get(uri)!.base64)
                if (refused) throw new Error(refused)
              }
            },
          },
        },
      },
    })
  })
  return phone
}

test('local GLB works without a server and offers only available layers', async ({ page }) => {
  const reads: string[] = []
  page.on('request', (r) => {
    if (/^\/(scans|worlds|atlas)\b/.test(new URL(r.url()).pathname)) reads.push(r.url())
  })
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(file)
  await expect(page.locator('#hint')).toContainText('3 points')
  await expect(page.locator('#hint')).toContainText('No trained NeRF')
  await expect(page.locator('#processing')).toBeHidden()
  await expect(page.locator('#media canvas')).toBeVisible()
  await expect(page.locator('#layers')).not.toContainText('Live NeRF')
  await expect(page.locator('#download')).toHaveAttribute('href', /^blob:/)
  await page.locator('#file').setInputFiles({ ...file, buffer: Buffer.from('not GLB') })
  await expect(page.locator('#hint')).toContainText('self-contained')
  await expect(page.locator('#media canvas')).toBeVisible()
  expect(reads).toEqual([])
})

test('a missing room link offers the library without opening an unrelated scan', async ({ page }) => {
  await page.route('**/worlds', (r) =>
    r.fulfill({ json: [{ shareSlug: 'home', name: 'House', scanCount: 1 }] }),
  )
  await page.route('**/worlds/home', (r) =>
    r.fulfill({ json: { scans: [{ filename: 'other.glb', scanId: 'other' }] } }),
  )
  await page.route('**/scans/other.floor-plan.json', (r) =>
    r.fulfill({ json: { rooms: [], walls: [], floorZ: 0 } }),
  )
  let opened = false
  await page.route('**/scans/other.glb', (r) => {
    opened = true
    return r.fulfill({ body: cloud })
  })
  await page.goto('/explore.html?room=gone')
  await expect(page.locator('#title')).toHaveText('Room unavailable')
  await expect(page.locator('#library')).toContainText('House')
  await expect(page.locator('#build')).toBeHidden()
  await expect(page.locator('#download')).toBeHidden()
  expect(opened).toBe(false)
  await page.locator('#library button').click()
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(opened).toBe(true)
})

test('reconstruction waits for the right job, opens its saved file and keeps it after a failed rebuild', async ({
  page,
}) => {
  const job = {
    jobId: 'a',
    type: 'room-reconstruct',
    scanId: 'scan',
    createdAt: '2026-12-16',
    status: 'queued',
  }
  await page.route('**/capabilities', (r) => r.fulfill({ status: 503 }))
  let posted = 0,
    built = false,
    opened = 0
  const done = {
    ...job,
    status: 'completed',
    artifacts: [
      { type: 'room-capture', url: '/scans/sample.glb/capture.zip', label: 'Capture' },
      {
        type: 'room-model',
        url: '/scans/sample.glb/room.glb',
        metadata: { fieldNote: 'Not enough photos.' },
      },
    ],
  }
  await page.route('**/worlds', (r) =>
    r.fulfill({ json: [{ shareSlug: 'home', name: 'House', scanCount: 1 }] }),
  )
  await page.route('**/worlds/home', (r) =>
    r.fulfill({ json: { scans: [{ filename: 'sample.glb', scanId: 'scan' }], jobs: built ? [done] : [] } }),
  )
  await page.route('**/scans/sample.floor-plan.json', (r) =>
    r.fulfill({ json: { rooms: [], walls: [], floorZ: 0 } }),
  )
  await page.route('**/scans/sample.glb', (r) => r.fulfill({ body: cloud }))
  await page.route('**/scans/sample.glb/room.glb', (r) => {
    opened++
    return r.fulfill({ body: cloud })
  })
  await page.route('**/worlds/home/jobs', (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ type: job.type, scanId: 'scan', payload: { mapAnything: false } })
      posted++
      return r.fulfill({
        json: posted === 1 ? job : { ...job, jobId: 'b', status: 'failed', error: 'Insufficient data.' },
      })
    }
    built = true
    return r.fulfill({ json: [{ ...job, jobId: 'other' }, done] })
  })
  await page.goto('/explore.html?room=scan')
  await expect(page.locator('#hint')).toContainText('3 points')
  await page.locator('#build').click()
  await expect(page.locator('#build')).toBeDisabled()
  await expect(page.locator('#progress')).toContainText('Not enough photos.', { timeout: 12000 })
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(opened).toBe(1)
  let requested = 0
  await page.route('**/scans/sample.glb/capture.zip', (r) => {
    requested++
    return r.fulfill({ body: Buffer.from('test zip'), contentType: 'application/zip' })
  })
  await page.locator('#formats').click()
  const capture = page.locator('#choices button')
  await expect(capture).toContainText('Calibrated capture · ZIP')
  await expect(capture).toContainText('Recorder only')
  await expect(capture).toContainText('Private JPEG copies and camera poses')
  let disclosure = ''
  page.once('dialog', (d) => {
    disclosure = d.message()
    return d.dismiss()
  })
  await capture.click()
  expect(disclosure).toContain('private photos, camera poses and calibration')
  expect(requested).toBe(0)
  page.once('dialog', (d) => d.accept())
  const download = page.waitForEvent('download')
  await capture.click()
  expect((await download).suggestedFilename()).toBe('sample-capture.zip')
  expect(requested).toBe(1)
  await page.reload()
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(opened).toBe(2)
  await page.locator('#build').click()
  await expect(page.locator('#progress')).toContainText('Insufficient data.')
  await expect(page.locator('#media canvas')).toBeVisible()
  expect(posted).toBe(2)
  await page.goto('/explore.html?room=scan&view=plan')
  await expect(page.locator('#layers')).toContainText('Point cloud')
  await expect(page.locator('#download')).toHaveAttribute('href', /^blob:/)
  expect(opened).toBe(3)
})

// A small glTF with four layers. Synthetic positions deliberately change
// frame and centre so the timeline tests do not need an installed tracker.
function trackedRoom(status = 'completed', depthOnly = false, photos = false) {
  const end = 20 + cloud.readUInt32LE(12)
  const gltf = JSON.parse(cloud.subarray(20, end).toString())
  const anchor = {
    role: 'surface',
    tag: 'FLOOR',
    id: 'f',
    nodeName: 'Floor',
    size: [4, 0, 4],
    rotation: [0, 0, 0, 1],
    center: [0, 0, 0],
    corners: [
      [-2, 0, -2],
      [2, 0, -2],
      [2, 0, 2],
      [-2, 0, 2],
    ],
  }
  gltf.meshes.push({ primitives: [{ attributes: { POSITION: 0 } }] })
  gltf.nodes.push(
    { mesh: 1 },
    { extras: anchor },
    {
      extras: {
        ...anchor,
        id: 'c',
        tag: 'CEILING',
        nodeName: 'Ceiling',
        center: [0, 3, 0],
        corners: anchor.corners.map(([x, , z]) => [x, 3, z]),
      },
    },
  )
  gltf.nodes.push({ mesh: 1 })
  gltf.scenes.push({ nodes: depthOnly ? [] : [1] }, { nodes: [2, 3] }, { nodes: [4], extras: { derived: 'open3d-tsdf-v1' } })
  if (photos) {
    gltf.nodes.push({ mesh: 1 })
    gltf.scenes.push({ nodes: [5], extras: { derived: 'phone-projected-v1', paired: 73, texels: 100, views: 4 } })
  }
  gltf.scene = depthOnly ? 0 : 1
  gltf.extras = {
    roomReconstruction: {
      version: 1,
      source: depthOnly ? 'points' : 'mesh',
      tracking: {
        source: 'WildTrack3D',
        version: 1,
        status,
        candidates: [{ label: 'Table', frame: 1, timeMs: 0, bbox: [0, 0, 0.1, 0.1] }],
        tracks: [
          {
            id: 'a',
            epoch: 1,
            motion: 'moving',
            label: 'Chair',
            observations: [0, 1, 2].map((i) => ({
              frame: i,
              timeMs: i * 240,
              center: [i * 0.5, 1, 0],
              size: [0.5, 0.5, 0.5],
              rotation: [0, 0, 0, 1],
              score: 0.85,
            })),
          },
        ],
      },
    },
  }
  const json = JSON.stringify(gltf)
  const padded = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4))
  const buffer = Buffer.concat([cloud.subarray(0, 20), padded, cloud.subarray(end)])
  buffer.writeUInt32LE(buffer.length, 8)
  buffer.writeUInt32LE(padded.length, 12)
  return { ...file, buffer }
}
test('phone photo detail switches back to the original depth and evidence', async ({ page }) => {
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom('completed', true, true))
  await page.locator('#layers').getByText('Fused depth').click()
  await expect(page.locator('#hint')).toContainText('73% of Photo detail')
  const style = page.getByLabel('Surface style')
  await expect(style).toHaveValue('photos')
  await style.selectOption('original')
  await style.selectOption('evidence')
  await expect(page.locator('#depth-key')).toBeVisible()
  await style.selectOption('photos')
  await expect(page.locator('#depth-key')).toBeHidden()
  await expect(style).toHaveValue('photos')
})

test('measured depth-only rooms open fused depth with the ceiling off and respect a manual change', async ({ page }) => {
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom('completed', true))
  const layers = page.locator('#layers')
  await layers.getByText('Fused depth').click()
  await expect(page.locator('#hint')).toContainText('Surface estimated')
  const roof = page.getByRole('button', { name: 'Hide ceiling' })
  await expect(roof).toHaveAttribute('aria-pressed', 'true')
  await roof.click()
  await layers.getByText('Point cloud').click()
  await layers.getByText('Fused depth').click()
  await expect(roof).toHaveAttribute('aria-pressed', 'false')
})

test('ceiling selection reveals the roof, follows layer switches and restores cutaway on clear', async ({
  page,
}) => {
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  const controls = page.locator('#controls')
  const roof = controls.getByRole('button', { name: 'Hide ceiling' })
  await expect(roof).toHaveAttribute('aria-pressed', 'true')
  await page.locator('#categories').getByText('Surfaces').click()
  await page.locator('#inventory').getByText('Ceiling').click()
  await expect(roof).toHaveAttribute('aria-pressed', 'false')
  await page.locator('#layers').getByText('Point cloud').click()
  await expect(controls.getByLabel('Cloud section')).toHaveValue('ceiling')
  await page.locator('#layers').getByText('3D room').click()
  await expect(roof).toHaveAttribute('aria-pressed', 'false')
  await page.locator('#detail').getByText('Clear').click()
  await expect(roof).toHaveAttribute('aria-pressed', 'true')
})

test('walk and motion survive synchronized layer switches on a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  const controls = page.locator('#controls')
  const timeline = page.locator('#timeline')
  await expect(page.locator('#formats')).toBeHidden()
  await expect(timeline).toContainText('1 track')
  const tour = controls.getByRole('button', { name: 'Tour', exact: true })
  await expect(tour).toBeVisible()
  await timeline.locator('summary').click()
  await expect(tour).toBeHidden()
  await timeline.locator('summary').click()
  await expect(tour).toBeVisible()
  await controls.getByLabel('Surface style').selectOption('clay')
  await controls.getByLabel('Surface style').selectOption('wire')
  await controls.getByText('Walk', { exact: true }).click()
  const arrow = page.locator('#minimap path.camera')
  const pose = await arrow.getAttribute('transform')
  await controls.getByText('Forward').click()
  await expect(arrow).not.toHaveAttribute('transform', pose!)
  const advanced = await arrow.getAttribute('transform')
  await timeline.locator('summary').click()
  await timeline.getByText('Play').click()
  await expect(timeline.locator('output')).toContainText('Frame 2')
  await timeline.getByText('Isolate').click()
  await page.locator('#layers').getByText('Point cloud').click()
  await expect(controls).toContainText('Exit walk')
  await expect(arrow).toHaveAttribute('transform', advanced!)
  await expect(timeline.getByText('Isolate')).toHaveAttribute('aria-pressed', 'true')
  await expect(timeline.locator('output')).toContainText('Frame 2')
  await controls.getByText('Exit walk').click()
  await expect(arrow).toHaveCount(0)
  await expect(tour).toBeHidden()
  await timeline.locator('summary').click()
  await expect(tour).toBeVisible()
  await controls.getByLabel('Cloud section').selectOption('ceiling')
  await expect(tour).toBeHidden()
  await controls.getByLabel('Cloud section').selectOption('open')
  await expect(tour).toBeVisible()
  await page.locator('#layers').getByText('3D room').click()
  await expect(timeline).toBeVisible()
  await expect(controls.getByLabel('Surface style')).toHaveValue('wire')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.locator('#file').setInputFiles(trackedRoom('off'))
  await expect(timeline).toContainText('1 suggestion')
  await timeline.locator('summary').click()
  await expect(timeline).toContainText('Movement has not been verified')
  await expect(timeline.locator('button:visible')).toHaveCount(0)
})

test('isolating a tracked object hides fused samples and preserves the choice on return', async ({ page }) => {
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  await page.getByRole('button', { name: 'Fused depth' }).click()
  await expect(page.locator('#hint')).toContainText('Surface estimated')
  // Inspect the actual draw calls on this canvas, even for points only two pixels wide.
  const canvas = page.locator('#media canvas')
  await canvas.evaluate((el: HTMLCanvasElement) => {
    const gl = el.getContext('webgl2')!
    const clear = gl.clear.bind(gl)
    const drawArrays = gl.drawArrays.bind(gl)
    gl.clear = (mask) => {
      el.dataset.samples = '0'
      clear(mask)
    }
    gl.drawArrays = (mode, first, count) => {
      if (mode === gl.POINTS) el.dataset.samples = String(count)
      drawArrays(mode, first, count)
    }
  })
  const timeline = page.locator('#timeline')
  const isolate = timeline.getByRole('button', { name: 'Isolate' })
  const samples = page.getByRole('button', { name: 'Show samples' })
  await timeline.locator('summary').click()
  await expect(canvas).toHaveAttribute('data-samples', '3')
  await isolate.click()
  await expect(canvas).toHaveAttribute('data-samples', '0')
  await samples.click()
  await samples.click()
  await expect(canvas).toHaveAttribute('data-samples', '0')
  await isolate.click()
  await expect(canvas).toHaveAttribute('data-samples', '3')
  await isolate.click()
  await samples.click()
  await isolate.click()
  await expect(canvas).toHaveAttribute('data-samples', '0')
  const style = page.getByLabel('Surface style')
  await style.selectOption('evidence')
  await expect(canvas).toHaveAttribute('data-samples', '3')
  await isolate.click()
  await expect(canvas).toHaveAttribute('data-samples', '0')
  await isolate.click()
  await expect(canvas).toHaveAttribute('data-samples', '3')
  await style.selectOption('original')
  await expect(canvas).toHaveAttribute('data-samples', '0')
})

test('opt-in photo estimate opens separately from the measured model and fails closed after withdrawal', async ({
  page,
}, info) => {
  if (process.env.SIM_ESTIMATE_GLB) test.slow()
  const job = {
    jobId: 'build',
    type: 'room-reconstruct',
    scanId: 'scan',
    createdAt: '2026-12-16',
    status: 'completed',
    artifacts: [
      { type: 'room-model', url: '/scans/sample.glb/room.glb' },
      { type: 'room-estimate', url: '/scans/sample.glb/estimate.glb' },
    ],
  }
  await page.route('**/capabilities', (r) => r.fulfill({ json: { mapAnything: true } }))
  await page.route('**/worlds', (r) =>
    r.fulfill({ json: [{ shareSlug: 'home', name: 'Studio', scanCount: 1 }] }),
  )
  await page.route('**/worlds/home', (r) =>
    r.fulfill({
      json: {
        scans: [{ filename: 'sample.glb', scanId: 'scan' }],
        jobs: [
          {
            jobId: 'masks',
            type: 'grounded-sam2',
            scanId: 'scan',
            status: 'completed',
            createdAt: '2026-12-16',
            artifacts: [
              {
                type: 'grounded-sam2-output',
                metadata: { frames: 12, remoteFrames: 6, attention: { rare: 2, weak: 3, directions: 1 } },
              },
            ],
          },
        ],
      },
    }),
  )
  await page.route('**/scans/sample.floor-plan.json', (r) =>
    r.fulfill({ json: { rooms: [], walls: [], floorZ: 0 } }),
  )
  await page.route('**/scans/sample.glb', (r) => r.fulfill({ body: cloud }))
  await page.route('**/scans/sample.glb/room.glb', (r) => r.fulfill({ body: cloud }))
  let allowed = true
  await page.route('**/scans/sample.glb/estimate.glb', (r) =>
    allowed
      ? r.fulfill({
          ...(process.env.SIM_ESTIMATE_GLB ? { path: process.env.SIM_ESTIMATE_GLB } : { body: cloud }),
        })
      : r.fulfill({ status: 404 }),
  )
  const picks: boolean[] = []
  await page.route('**/worlds/home/jobs', (r) => {
    const value = r.request().postDataJSON().payload.mapAnything
    picks.push(value)
    return r.fulfill({ json: value ? job : { ...job, artifacts: job.artifacts.slice(0, 1) } })
  })
  await page.goto('/explore.html?room=scan')
  await expect(page.locator('#hint')).toContainText('3 points')
  const priorities = page.locator('#mask-priorities')
  await priorities.locator('summary').click()
  await expect(priorities).toContainText('Pool processed 6 of 12 frames')
  await expect(priorities).toContainText('3 with uncertain detections')
  await expect(page.locator('#estimate-option')).toBeVisible()
  await page.locator('#processing').screenshot({path:info.outputPath('selection.png')})
  await page.setViewportSize({ width:390, height:844 })
  expect(await page.locator('#processing').evaluate(row=>row.scrollWidth <= row.clientWidth + 1)).toBe(true)
  await page.setViewportSize({ width:1280, height:720 })
  await priorities.locator('summary').click()
  const option = page.getByRole('checkbox', { name: 'Add MapAnything estimate' })
  await expect(option).not.toBeChecked()
  await page.locator('#build').click()
  await expect(page.locator('#build')).toHaveText('Rebuild room')
  const open = page.getByRole('button', { name: 'View estimate' })
  await expect(open).toBeHidden()
  await option.check()
  await page.locator('#build').click()
  await open.click()
  await expect(page.locator('#estimate-stage canvas')).toBeVisible({
    timeout: process.env.SIM_ESTIMATE_GLB ? 30000 : 5000,
  })
  await expect(page.locator('#estimate-status')).toContainText('estimated points')
  await page.screenshot({ path: info.outputPath('estimate.png') })
  await page.keyboard.press('Escape')
  await expect(page.locator('#estimate-stage canvas')).toHaveCount(0)
  allowed = false
  await open.click()
  await expect(page.locator('#estimate-status')).toContainText('unavailable')
  await page.keyboard.press('Escape')
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(picks).toEqual([false, true])
})

test('a local room tour scrubs and saves a PNG without upload, and closes back to the room', async ({ page }) => {
  const sent: string[] = []
  page.on('request', request => {
    if (/^\/(worlds|scans|sessions)\b/.test(new URL(request.url()).pathname)) sent.push(request.url())
  })
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  await page.getByRole('button', { name: 'Tour', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Room tour' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Use a Companion plan')).toBeHidden()
  await dialog.getByRole('button', { name: 'Play', exact: true }).click()
  await dialog.getByRole('button', { name: 'Pause' }).click()
  await dialog.getByRole('slider').press('End')
  await expect(dialog.locator('output')).toContainText('20.0 / 20 s')
  const frame = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save frame' }).click()
  expect((await frame).suggestedFilename()).toBe('room-tour.png')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('#media canvas')).toBeVisible()
  expect(sent).toEqual([])
})

test('in a phone app the share sheet gets the frame and the video of a tour', async ({ page }) => {
  const phone = await inPhoneApp(page)
  await page.clock.install()
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  await page.getByRole('button', { name: 'Tour', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Room tour' })
  const still = dialog.getByRole('button', { name: 'Save frame' })
  const video = dialog.getByRole('button', { name: 'Save video' })
  const status = dialog.locator('p[role=status]')
  await still.click()
  await expect.poll(() => phone.shared.map((f) => f.name)).toEqual(['room-tour.png'])
  expect(phone.shared[0]!.data.toString('latin1', 1, 4)).toBe('PNG')
  await expect(still).toBeEnabled()
  await expect(status).toBeEmpty()
  await expect(dialog.locator('#tour-note')).toContainText('You choose where the file goes.')

  await video.click()
  await expect(status).toContainText('Rendering on this device.')
  await expect(dialog.locator('output')).toContainText(/^[1-9]/)
  await page.clock.fastForward(20_000)
  await expect.poll(() => phone.shared.length).toBe(2)
  expect(phone.shared[1]!.name).toMatch(/^room-tour\.(mp4|webm)$/)
  expect(phone.shared[1]!.data.length).toBeGreaterThan(1000)
  await expect(video).toBeEnabled()
  await expect(status).toBeEmpty()

  phone.answer = 'No share target'
  await still.click()
  await expect(status).toHaveText('Couldn\'t share the file. Try again.')
  phone.answer = 'Share canceled'
  await still.click()
  await expect(status).toBeEmpty()
  expect(phone.shared).toHaveLength(4)
})

test('a phone app records a long tour small enough to share, and says when a video is still too large', async ({ page }) => {
  const phone = await inPhoneApp(page)
  await page.addInitScript(() => {
    class Recorder {
      static isTypeSupported = () => true
      static bitsPerSecond = 0
      state = 'inactive'
      ondataavailable = (_: { data: Blob }) => {}
      onstop = () => {}
      constructor(_: MediaStream, options: { videoBitsPerSecond: number }) { Recorder.bitsPerSecond = options.videoBitsPerSecond }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable({ data: new Blob([new Uint8Array(32 * 1024 * 1024 + 1)]) })
        this.onstop()
      }
    }
    Object.assign(window, { MediaRecorder: Recorder })
  })
  await page.clock.install()
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  await page.getByRole('button', { name: 'Tour', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Room tour' })
  await dialog.getByLabel('Seconds').fill('60')
  await dialog.getByLabel('Seconds').blur()
  await dialog.getByRole('button', { name: 'Save video' }).click()
  const bitsPerSecond = await page.evaluate(() => (window as unknown as { MediaRecorder: { bitsPerSecond: number } }).MediaRecorder.bitsPerSecond)
  expect(bitsPerSecond).toBeGreaterThan(3_000_000)
  expect(bitsPerSecond / 8 * 60).toBeLessThan(32 * 1024 * 1024)
  await page.clock.fastForward(60_000)
  await expect(dialog.locator('p[role=status]')).toHaveText('This video is too large to share here. Make the tour shorter.')
  expect(phone.shared).toEqual([])
})

test('in a phone app the share sheet gets the 3D file of the open room', async ({ page }) => {
  const phone = await inPhoneApp(page)
  await page.goto('/explore.html?local=1')
  const file = trackedRoom()
  await page.locator('#file').setInputFiles(file)
  const save = page.locator('#download')
  await save.click()
  await expect.poll(() => phone.shared.length).toBe(1)
  expect(phone.shared[0]!.name).toMatch(/\.glb$/)
  expect(phone.shared[0]!.data.equals(file.buffer)).toBe(true)
  phone.answer = 'No share target'
  await save.click()
  await expect(page.locator('#shareStatus')).toHaveText('Couldn\'t share the file. Try again.')
})

test('in a phone app the share sheet gets the files of a room, except one it cannot take', async ({ page }) => {
  const phone = await inPhoneApp(page)
  const job = { jobId: 'a', type: 'room-reconstruct', scanId: 'scan', createdAt: '2026-12-16', status: 'completed', artifacts: [
    { type: 'room-obj', url: '/scans/sample.glb/room.obj.zip', label: 'OBJ' },
    { type: 'room-capture', url: '/scans/sample.glb/capture.zip', label: 'Capture' },
    { type: 'room-model', url: '/scans/sample.glb/room.glb' },
  ] }
  await page.route('**/capabilities', (r) => r.fulfill({ status: 503 }))
  await page.route('**/worlds', (r) => r.fulfill({ json: [{ shareSlug: 'home', name: 'House', scanCount: 1 }] }))
  await page.route('**/worlds/home', (r) => r.fulfill({ json: { scans: [{ filename: 'sample.glb', scanId: 'scan' }], jobs: [job] } }))
  await page.route('**/worlds/home/jobs', (r) => r.fulfill({ json: [job] }))
  await page.route('**/scans/sample.floor-plan.json', (r) => r.fulfill({ json: { rooms: [], walls: [], floorZ: 0 } }))
  await page.route('**/scans/sample.glb', (r) => r.fulfill({ body: cloud }))
  await page.route('**/scans/sample.glb/room.glb', (r) => r.fulfill({ body: cloud }))
  await page.route('**/scans/sample.glb/room.obj.zip', (r) => r.fulfill({ body: 'the mesh', contentType: 'application/zip' }))
  await page.route('**/scans/sample.glb/capture.zip', (r) => r.fulfill({ body: 'photos', headers: { 'Content-Type': 'application/zip', 'Content-Length': String(32 * 1024 * 1024 + 1) } }))
  await page.goto('/explore.html?room=scan')
  await page.locator('#formats').click()
  const status = page.locator('#exportStatus')
  const mesh = page.locator('#choices button', { hasText: 'OBJ' })
  await mesh.click()
  await expect.poll(() => phone.shared.map((f) => f.name + ' ' + f.data.toString())).toEqual(['sample-room-obj.zip the mesh'])
  await expect(mesh).toBeEnabled()
  await expect(status).toBeEmpty()
  phone.answer = 'No share target'
  await mesh.click()
  await expect(status).toHaveText('Couldn\'t share the file. Try again.')

  let question = ''
  page.once('dialog', (d) => {
    question = d.message()
    return d.accept()
  })
  await page.locator('#choices button', { hasText: 'Calibrated capture' }).click()
  await expect(status).toHaveText('This file is too large to share here. Save it in a browser.')
  expect(question).toContain('You choose where the file goes.')
  expect(phone.shared).toHaveLength(2)
})

test('a saved walk accepts its own anchored tour, supports undo and rejects a foreign plan', async ({ page }) => {
  await page.route('**/worlds', r => r.fulfill({ json: [{ shareSlug: 'home', name: 'Home', scanCount: 1 }] }))
  await page.route('**/worlds/home', r => r.fulfill({ json: { scans: [{ filename: 'walk.glb', scanId: 'desk', name: 'Desk' }] } }))
  await page.route('**/scans/walk.floor-plan.json', r => r.fulfill({ json: {
    frame: 'scan', upAxis: 'y', units: 'm', rooms: [], walls: [{ x1: -1, y1: 0, x2: 2, y2: 0 }], floorZ: 0,
    openings: [{ kind: 'door', x1: 0, y1: 0, x2: 1, y2: 0, bottomZ: 0, topZ: 2 }],
    objects: [{ objectId: 'seat', label: 'Chair', u: 1, z: 1, v: 0 }],
  } }))
  await page.route('**/scans/walk.glb', r => r.fulfill({ body: cloud }))
  await page.goto('/explore.html?room=desk')
  await page.getByRole('button', { name: 'Tour', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Room tour' })
  const plan = { version: 1, place: 'home', scan: 'desk', kinds: ['wall', 'door', 'chair'], seconds: 15 }
  await dialog.getByText('Use a Companion plan').click()
  const input = dialog.getByLabel('Tour JSON')
  await input.fill(JSON.stringify({ ...plan, scan: 'other' }))
  await dialog.getByRole('button', { name: 'Preview plan' }).click()
  await expect(dialog.getByText(/different walk/)).toBeVisible()
  await expect(dialog.getByRole('listitem')).toHaveCount(0)
  await input.fill(JSON.stringify(plan))
  await dialog.getByRole('button', { name: 'Preview plan' }).click()
  const stops = dialog.getByRole('listitem')
  await expect(stops).toHaveCount(3)
  await expect(stops.first()).toContainText('Wall 1')
  await expect(stops.last()).toContainText('Chair 1')
  await stops.nth(1).getByText('Earlier').click()
  await expect(stops.first()).toContainText('Door 1')
  await dialog.getByRole('button', { name: 'Undo' }).click()
  await expect(stops.first()).toContainText('Wall 1')
  await expect(dialog.locator('output')).toContainText('/ 15 s')
})

test('derived depth is a separate inspectable layer, original points stay available', async ({ page }) => {
  const { reviewMeshFixture } = await import('./support/review-mesh-fixture.ts')
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles({ ...file, buffer: await reviewMeshFixture('fused') })
  await expect(page.locator('#hint')).toContainText('3 points')
  await page.getByRole('button', { name: 'Fused depth' }).click()
  await expect(page.locator('#hint')).toContainText('Surface estimated')
  const samples = page.getByRole('button', { name: 'Show samples' })
  await expect(samples).toHaveAttribute('aria-pressed', 'true')
  await samples.click()
  await expect(samples).toHaveAttribute('aria-pressed', 'false')
  await page.getByLabel('Surface style').selectOption('wire')
  await expect(page.locator('#media canvas')).toBeVisible()
  await page.getByRole('button', { name: 'Point cloud' }).click()
  await expect(page.locator('#hint')).toContainText('3 points')
  await expect(page.locator('#layers')).not.toContainText('3D room')
})

test('phone inventory reveals the selected surface and expanding the plan preserves the depth layer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom('completed', true))
  await page.locator('#layers').getByText('Fused depth').click()
  await expect(page.locator('#hint')).toContainText('Surface estimated')
  await page.locator('#categories').getByText('Surfaces').click()
  await page.locator('#inventory').getByText('Floor').click()
  await expect(page.locator('#stage')).toBeInViewport({ ratio: 0.95 })
  await expect(page.locator('#focus-item')).toContainText('Floor')
  await page.locator('#focus-item').getByText('Back to list').click()
  await expect(page.locator('#inventory [aria-pressed=true]')).toBeFocused()
  await expect(page.locator('#inventory [aria-pressed=true]')).toBeInViewport()
  const enlarge = page.locator('#enlarge')
  await enlarge.click()
  await expect(enlarge).toContainText('Fused depth')
  await enlarge.click()
  await expect(page.locator('#layers [aria-pressed=true]')).toHaveText('Fused depth')
  await expect(page.locator('#stage')).toBeInViewport({ ratio: 0.95 })
})

test('depth evidence shows source points, preserves the previous sample setting and stays out of other layers', async ({ page }) => {
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(trackedRoom())
  const layers = page.locator('#layers')
  await layers.getByText('Fused depth').click()
  await expect(page.locator('#hint')).toContainText('Surface estimated')
  const samples = page.getByRole('button', { name: 'Show samples' })
  await samples.click()
  const style = page.getByLabel('Surface style')
  await expect(style.locator('option[value=evidence]')).toHaveCount(1)
  await style.selectOption('evidence')
  await expect(page.locator('#depth-key')).toContainText('Source points')
  await expect(page.locator('#depth-key')).toContainText('Estimated surface')
  await expect(page.locator('#depth-key')).toContainText('Tilt down, then up')
  await expect(samples).toBeHidden()
  await layers.getByText('3D room').click()
  await expect(style).toHaveValue('original')
  await expect(style.locator('option[value=evidence]')).toHaveCount(0)
  await expect(page.locator('#depth-key')).toBeHidden()
  await layers.getByText('Fused depth').click()
  await expect(style).toHaveValue('evidence')
  await style.selectOption('original')
  await expect(samples).toHaveAttribute('aria-pressed', 'false')
})

test('an unregistered cloud plan stays in 2D when a saved point layer opens', async ({ page }) => {
  await page.route('**/worlds', route => route.fulfill({ json: [{ shareSlug: 'home', name: 'House', scanCount: 1 }] }))
  await page.route('**/worlds/home', route => route.fulfill({ json: {
    scans: [{ filename: 'sample.glb', scanId: 'sample' }],
  } }))
  await page.route('**/scans/sample.floor-plan.json', route => route.fulfill({ json: {
    frame: 'cloud', upAxis: 'z', floorZ: null, ceilingHeightM: 4,
    walls: [{ x1: 0, y1: 0, x2: 0, y2: 3 }],
    rooms: [{ polygon: [[0, 0], [0, 3], [3, 3], [3, 0]] }],
    objects: [{ objectId: 'a', label: 'Lamp', u: 1, v: 1, z: 1 }],
  } }))
  await page.route('**/scans/sample.glb', route => route.fulfill({ body: cloud, contentType: file.mimeType }))
  await page.goto('/explore.html?room=sample&view=points')
  await expect(page.locator('#hint')).toContainText('2D only')
  await expect(page.locator('#media canvas')).toBeVisible()
  await page.locator('#inventory').getByText('Lamp', { exact: false }).first().click()
  await expect(page.locator('#media svg')).toBeVisible()
  await expect(page.locator('#layers [aria-pressed=true]')).toHaveText('Floor plan')
})
