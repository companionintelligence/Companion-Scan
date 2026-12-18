import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

/** Mount the actual editor dialog, loaders, renderer and exporter. Only the
 * authenticated API boundary and persisted walks are fixture data. */
async function open(page: Page, models = true, phoneCase?: 'shorter' | 'stale-model') {
  // Vite can replay a pending hot reload when this isolated host first imports
  // the CSS. The fixture has no application sockets and must stay mounted.
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/paired-fixture.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="background:#061218">',
    }),
  )
  await page.goto('/paired-fixture.html')
  await page.evaluate(async ({ ready, phoneCase }) => {
    const entry = '/src/viewer/walk-review.ts'
    const { openWalk } = await import(entry)
    const scans = ['Kitchen headset', 'Kitchen phone', 'Hallway', 'Other project'].map((name, i) => ({
      name,
      scanId: 'walk-' + i,
      projectId: i === 3 ? 'other' : 'house',
      sessionId: 'sess-' + i,
      filename: i === 1 ? '1797622851617_room-scan-2026-12-18T19-40-51.glb' : 'sess-' + i + '.glb',
    }))
    const jobs = ready
      ? scans.map((s, i) => ({
          jobId: 'build-' + i,
          scanId: s.scanId,
          type: 'room-reconstruct',
          status: 'completed',
          createdAt: '2026-12-18T19:40:51Z',
          artifacts: [
            {
              type: 'room-model',
              url: '/scans/' + s.filename + '/room.glb',
              metadata: { source: 'planes', poseSource: 'capture', scale: 'metric', epoch: i },
            },
          ],
        }))
      : []
    function roomFile(i: number) {
      const positions = new Float32Array([
        1 + i,
        0,
        -1,
        3 + i,
        0,
        -1,
        3 + i,
        0,
        -2,
        1,
        0,
        0,
        0,
        1,
        0,
        0,
        0,
        1,
      ])
      const data = {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }, { nodes: [1] }],
        nodes: [{ mesh: 0 }, { mesh: 1 }],
        meshes: [
          { primitives: [{ attributes: { POSITION: 0 } }] },
          { primitives: [{ mode: 0, attributes: { POSITION: 0, COLOR_0: 1 } }] },
        ],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: 'VEC3',
            min: [1 + i, 0, -2],
            max: [3 + i, 0, -1],
          },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
        ],
        buffers: [{ byteLength: positions.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 36 },
        ],
        extras: {
          roomReconstruction: {
            version: 1,
            source: 'planes',
            poseSource: 'capture',
            scale: 'metric',
            epoch: i === 1 && phoneCase === 'stale-model' ? 0 : i,
          },
        },
      }
      const json = new TextEncoder().encode(JSON.stringify(data))
      const padded = (json.length + 3) & ~3
      const buffer = new ArrayBuffer(28 + padded + positions.byteLength)
      new Uint32Array(buffer, 0, 5).set([0x46546c67, 2, buffer.byteLength, padded, 0x4e4f534a])
      new Uint8Array(buffer, 20, padded).fill(32).set(json)
      new Uint32Array(buffer, 20 + padded, 2).set([positions.byteLength, 0x004e4942])
      new Float32Array(buffer, 28 + padded).set(positions)
      return new Response(buffer)
    }
    function respond(path: string, init: RequestInit) {
      if (init?.method && init.method !== 'GET') throw Error('Unexpected write')
      const i = scans.findIndex(
        (s) =>
          path.startsWith('/sessions/' + s.sessionId) ||
          path.includes('/frames/' + s.scanId + '?') ||
          path.startsWith('/scans/' + s.filename.slice(0, -4)),
      )
      if (i < 0) throw Error('Unknown walk')
      const { scanId, filename, sessionId } = scans[i]!
      const phone = phoneCase != null && i === 1
      const indices = Array.from({ length: phone ? 55 : 35 }, (_, k) => k)
      if (path.endsWith('.floor-plan.json')) {
        const polygon = [
          [0, 0],
          [5, 0],
          [5, 3],
          [0, 3],
        ]
        const walls = polygon.map(([x1, y1], k) => {
          const [x2, y2] = polygon[(k + 1) % 4]!
          return { x1, y1, x2, y2, lengthM: Math.hypot(x2 - x1, y2 - y1) }
        })
        return Response.json({
          schemaVersion: 1,
          tool: 'scene-planes',
          units: 'm',
          frame: 'scan',
          upAxis: 'y',
          source: i ? 'arkit' : 'meta-openxr',
          measuredEpoch: i,
          floorZ: i,
          ceilingHeightM: i ? 2.68 : 2.7,
          areaM2: 15,
          walls,
          rooms: [{ polygon, areaM2: 15 }],
          objects: [{ u: 2, v: 2, objectId: 'cabinet_1' }],
          syncAnchor: {
            label: 'Sync point',
            epoch: i === 2 ? 0 : i,
            position: { x: 0.6, y: i, z: -0.75 },
            forward: { x: 1, y: 0, z: 0 },
          },
        })
      }
      if (path.endsWith('/room.glb')) return roomFile(i)
      if (path.includes('/frames/'))
        return Response.json({
          frames: indices.map((k) => ({
            scanId,
            rgbUrl: '/sessions/' + sessionId + '/keyframes/kf-' + String(k).padStart(5, '0') + '.jpg',
            epoch: phone ? (k < 24 ? 0 : k < 35 ? 3 : i) : k === 34 ? 99 : i,
            posed: true,
            poseSource: 'device',
            pose: {
              position: {
                x: 2.5 + Math.cos(k / 6) * (i ? 2.7 : 1.85),
                y: i + 1.5,
                z: -1.5 + Math.sin(k / 6) * 0.9,
              },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
          })),
        })
      if (path.endsWith('.jpg'))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="255"><rect width="100%" height="100%" fill="teal"/><text x="30" y="100">Camera ' +
            i +
            '</text></svg>',
          { headers: { 'content-type': 'image/svg+xml' } },
        )
      if (path.endsWith('.json')) return new Response(null, { status: 404 })
      return Response.json({
        sessionId,
        glbFilename: filename,
        registeredScanId: i === 1 ? undefined : scanId,
        startedAt: '2026-12-18T19:40:51Z',
        finalizedAt: '2026-12-18T19:41:51Z',
        keyframeIndices: indices,
        frameTags: [
          {
            index: 0,
            detections: [{ label: i ? 'chair' : 'oven', bbox: [0.1, 0.25, 0.6, 0.6], confidence: 0.8 }],
          },
        ],
      })
    }
    const read = async (path: string, init: RequestInit) => respond(path, init)
    openWalk(
      { scan: scans[phoneCase === 'shorter' ? 1 : 0], slug: 'kitchen', walks: scans, jobs, current: () => true, api: read, file: read },
      'photo',
    )
  }, { ready: models, phoneCase })
  await page.getByRole('button', { name: 'Compare walks' }).click()
}

test('a stale mark keeps two measured maps separate. Inspect an outside photo before 3D finishes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, false)
  const select = page.getByRole('combobox', { name: 'Compare with' })
  await expect(select.locator('option')).toHaveCount(3)
  await select.selectOption({ label: 'Hallway' })
  await expect(page.getByText('Check the walks')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Overlay' })).toBeDisabled()
  await page.screenshot({ path: test.info().outputPath('phone-review.png') })
  await select.selectOption({ label: 'Kitchen phone' })
  await expect(page.locator('.wp-maps svg')).toHaveCount(2)
  await expect(page.getByText('Measured plans match')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Combine in 3D' })).toBeDisabled()
  await expect(page.locator('.wp-cards .wp-side-0')).toContainText('34 / 34 inside')
  await expect(page.locator('.wp-cards .wp-side-1')).toContainText('1 photo excluded')
  await page.getByRole('button', { name: 'First outside photo' }).click()
  await expect(page.locator('.wp-photo img')).toBeVisible()
  await expect(page.locator('.wp-photo')).toContainText('Walk 2 · Photo 1 · Outside')
  await expect(page.locator('.wp-photo')).toContainText('chair')
  await page.getByRole('button', { name: 'Close photo' }).click()
  await page.getByRole('checkbox', { name: 'Camera paths' }).uncheck()
  await expect(page.locator('.wp-maps [data-photo]')).toHaveCount(0)
  expect(await page.locator('.wr-pair').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(2)
  await page.getByRole('button', { name: 'Keep separate' }).click()
  await expect(page.locator('.wr-photo img')).toBeVisible()
})

test('combine measured models, export a separate tagged copy, inspect originals and restore only a rechecked pair', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 960 })
  await open(page)
  await page.getByRole('combobox').selectOption({ label: 'Kitchen phone' })
  await expect(page.getByRole('button', { name: 'Combine in 3D' })).toBeEnabled()
  await expect(page.locator('.wp-checks')).toContainText('Shared walls4')
  await page.screenshot({ path: test.info().outputPath('two-plans.png') })
  await page.getByRole('button', { name: 'Overlay' }).click()
  await expect(page.locator('.wp-maps svg')).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('overlay.png') })
  await page.getByRole('button', { name: 'Combine in 3D' }).click()
  await expect(page.locator('.wr-current')).toContainText('3 new points')
  await page.getByRole('button', { name: 'Show original' }).click()
  await expect(page.getByRole('button', { name: 'Save combined GLB' })).toBeHidden()
  await page.getByRole('button', { name: 'Show combined' }).click()
  const result = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save combined GLB' }).click()
  const bytes = await readFile(await (await result).path())
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
  const combined = doc.nodes.find((n: { extras?: { comparison?: unknown } }) => n.extras?.comparison)
  const { sources } = combined.extras.comparison
  expect(sources.map((s: { scanId: string }) => s.scanId)).toEqual(['walk-0', 'walk-1'])
  expect(sources[1].photoTags[0].detections[0].label).toBe('chair')
  expect(sources[0].objects).toEqual(['cabinet_1'])
  expect(JSON.stringify(doc)).not.toContain('/sessions/')
  await open(page)
  await expect(page.getByRole('button', { name: 'Reopen combined 3D' })).toBeEnabled()
  await open(page, false)
  await expect(page.locator('.wp-notice')).toContainText('saved comparison has changed')
  await expect(page.getByRole('button', { name: 'Combine in 3D' })).toBeDisabled()
  await page.getByRole('button', { name: 'Forget comparison' }).click()
  await open(page)
  await expect(page.getByRole('combobox')).toHaveValue('')
})

test('the shorter marked phone track drives only its plan and 3D model, with all photos still available', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 960 })
  await open(page, true, 'shorter')
  await page.getByRole('combobox').selectOption({ label: 'Kitchen headset' })
  const phone = page.locator('.wp-cards .wp-side-0')
  await expect(phone).toContainText('20 of 55 photos on this plan')
  await expect(phone).toContainText('35 photos excluded')
  const positions = page.locator('.wp-maps [data-side="0"][data-photo]')
  await expect(positions).toHaveCount(20)
  expect(await positions.evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-photo'))))).toEqual(
    Array.from({ length: 20 }, (_, i) => 35 + i),
  )
  await page.getByRole('button', { name: 'Combine in 3D' }).click()
  const status = page.locator('.wr-current')
  await expect(status).toContainText('3 new points')
  await expect(status).toContainText('20 of 55 photos in this tracking segment')
  await expect(page.locator('footer .wr-position')).toHaveText('1 / 20')
  await expect(status).toContainText('Photo 36')
  await page.getByRole('button', { name: 'Previous view' }).click()
  await expect(status).toContainText('Photo 55')
  await page.getByRole('button', { name: 'Tagged photos' }).click()
  await expect(page.locator('footer .wr-position')).toHaveText('55 / 55')
  await page.getByRole('button', { name: 'Next view' }).click()
  await expect(status).toContainText('Photo 1 ·')
  await page.getByRole('button', { name: '3D room' }).click()
  await expect(page.locator('footer .wr-position')).toHaveText('1 / 20')
  await expect(status).toContainText('Photo 36')
})

test('a stale phone GLB cannot be combined even when the job advertises the marked segment', async ({ page }) => {
  await open(page, true, 'stale-model')
  await page.getByRole('combobox').selectOption({ label: 'Kitchen phone' })
  await expect(page.locator('.wp-cards .wp-side-1')).toContainText('20 of 55 photos on this plan')
  await page.getByRole('button', { name: 'Combine in 3D' }).click()
  await expect(page.locator('.wr-current')).toContainText('Could not combine those models')
  await expect(page.getByRole('button', { name: 'Save combined GLB' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Show combined' })).toBeHidden()
})

test('walk orbit presents the latest viewpoint once per display frame and sleeps at rest', async ({ page }) => {
  await page.route('**/present.html', route => route.fulfill({
    contentType: 'text/html',
    body: '<canvas style="display:block;width:400px;height:300px"></canvas>',
  }))
  await page.goto('/present.html')
  const paints = await page.evaluate(async () => {
    const entry = '/src/viewer/walk-stage.ts'
    const { walkStage } = await import(entry)
    const canvas = document.querySelector('canvas')!
    const stage = walkStage(canvas)
    const gl = canvas.getContext('webgl2')!
    const clear = gl.clear.bind(gl)
    let count = 0
    gl.clear = mask => { count++; clear(mask) }
    // Simulate a 120 Hz display independent of the test machine's refresh rate.
    const callbacks = new Map<number, FrameRequestCallback>()
    let id = 0, now = performance.now() + 100
    window.requestAnimationFrame = callback => { callbacks.set(++id, callback); return id }
    window.cancelAnimationFrame = handle => { callbacks.delete(handle) }
    function frame() {
      const list = [...callbacks.values()]
      callbacks.clear()
      now += 1000 / 120
      for (const cb of list) cb(now)
    }
    function focus(x: number) {
      stage.focus({
        pose: { position: { x, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        intrinsics: {},
      }, 'capture')
    }
    focus(0)
    frame()
    count = 0
    const writes = new MutationObserver(() => {})
    writes.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] })
    for (let i = 1; i <= 12; i++) {
      focus(i - 0.5)
      focus(i)
      frame()
    }
    const moving = count, resizes = writes.takeRecords().length
    count = 0
    for (let i = 0; i < 30; i++) frame()
    const idle = count
    focus(13)
    stage.dispose()
    writes.disconnect()
    return { moving, idle, resizes, pending: callbacks.size }
  })
  expect(paints).toEqual({ moving: 12, idle: 0, resizes: 0, pending: 0 })
})

test('orbit, resize, tab return and layer changes wake an idle 3D room', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await open(page)
  const room = page.getByRole('button', { name: '3D room' })
  await room.click()
  const canvas = page.locator('.wr-media canvas')
  await expect(canvas).toBeVisible()
  await canvas.evaluate(async (el: HTMLCanvasElement) => {
    await new Promise(requestAnimationFrame)
    const gl = el.getContext('webgl2')!
    const clear = gl.clear.bind(gl)
    let count = 0
    gl.clear = mask => { el.dataset.paints = String(++count); clear(mask) }
  })
  const paints = () => canvas.evaluate(el => Number(el.dataset.paints ?? '0'))
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3, { steps: 5 })
  await page.mouse.up()
  await expect.poll(paints).toBeGreaterThan(0)
  const prior = await paints()
  await page.setViewportSize({ width: 920, height: 700 })
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) =>
    el.width === Math.floor(el.clientWidth * Math.min(devicePixelRatio, 2)) &&
    el.height === Math.floor(el.clientHeight * Math.min(devicePixelRatio, 2)),
  )).toBe(true)
  await expect.poll(paints).toBeGreaterThan(prior)
  const resized = await paints()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(paints).toBeGreaterThan(resized)
  await page.getByRole('button', { name: 'Tagged photos' }).click()
  await expect(canvas).toBeHidden()
  const hidden = await paints()
  await room.click()
  await expect.poll(paints).toBeGreaterThan(hidden)
  await page.getByRole('button', { name: 'Back to editor' }).click()
  await expect(canvas).toHaveCount(0)
})
