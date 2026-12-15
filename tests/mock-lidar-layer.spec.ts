/**
 * The LiDAR layer in a page, with the ScanAR plugin stood in as an iPhone's or iPad's (ARKit, `lidar` in its capabilities).
 *
 * The node tests hold the layer in pieces: the setting (lidar_layer_setting.test.ts), the cloud, the file the exporter writes, the
 * editor's Depth layer. This holds the pieces together in one page, the way a person meets them:
 *
 *   - The start screen's switch is offered only where the plugin says it has a LiDAR scanner, and is off until it is turned on.
 *   - A session asks the plugin for LiDAR, and listens for it, only with the switch on. With it off the session is the one the app
 *     has always started: no `lidar` in start()'s options, no listener, nothing sent.
 *   - With it on, the batches the plugin sends are kept, the Stop question says how many, and the model that is saved carries them
 *     as the `lidar-points` group.
 *   - The switch is a touch target with room around it at an iPhone's size and at the sizes of the iPad Pros. The iOS app is
 *     iPhone-only (TARGETED_DEVICE_FAMILY = 1), so on an iPad it runs in iPhone compatibility mode, in a window of a phone's
 *     proportions; the page is held to the full iPad sizes as well, since that window can be scaled up and an iPad can be rotated.
 *
 * The plugin here sends a flat wall of points, so what comes back is exact. What a real LiDAR scanner gives, and where its
 * pixels fall on the camera's colour, are for a LiDAR iPhone or iPad to say (docs/testing/DEVICE_TESTING.md, Checklist D row 24).
 *
 * Run: npm run test:box -- tests/mock-lidar-layer.spec.ts
 */
import { test, expect, type Page } from '@playwright/test'
import { LIDAR_LAYER_KEY } from '../src/shared/storage-keys'
import { startArScan } from './support/start-scan'
import { openFinish, saveFrom } from './support/finish.ts'

/** The wall the stand-in plugin sends: GRID x GRID points, 5 cm apart, so each is a cell of its own on the cloud's 2 cm grid. */
const GRID = 20
const WALL_POINTS = GRID * GRID

/** What a stand-in plugin says about a LiDAR scanner: has one, has none, or says nothing (a plugin that predates the layer). */
type LidarAnswer = boolean | null

/** What the stand-in counts and was told, read back with `scanAR(page)`. */
interface ScanARCounters {
  started: number
  /** The options each start() was given, as the page sent them. */
  startOptions: Array<Record<string, unknown>>
  /** The events the page asked to hear, in order. */
  listening: string[]
  /** The `lidar` events sent: only in a session started with `lidar: true`, which is when the real plugin sends them. */
  lidarSent: number
}

const scanAR = (page: Page): Promise<ScanARCounters> =>
  page.evaluate(() => (window as unknown as { __scanAR: ScanARCounters }).__scanAR)

/** Installs a Capacitor shell with an iOS ScanAR plugin before any page script runs. */
async function installFakeIosScanAR(page: Page, lidar: LidarAnswer): Promise<void> {
  await page.addInitScript(
    (opts: { lidar: LidarAnswer; grid: number }) => {
      const w = window as unknown as Record<string, unknown>
      const counters: ScanARCounters = { started: 0, startOptions: [], listening: [], lidarSent: 0 }
      w.__scanAR = counters
      const listeners = new Map<string, Array<(e: unknown) => void>>()
      const emit = (name: string, data: unknown) => {
        for (const listener of listeners.get(name) ?? []) listener(data)
      }
      const aspect = 0.75
      const contained = (): { x: number; y: number; width: number; height: number } => {
        const vw = window.innerWidth
        const vh = window.innerHeight
        let width = vw
        let height = width / aspect
        if (height > vh) {
          height = vh
          width = height * aspect
        }
        return { x: (vw - width) / 2, y: (vh - height) / 2, width, height }
      }
      const perspective = (fovYDeg: number, a: number): number[] => {
        const t = Math.tan((fovYDeg * Math.PI) / 360)
        return [1 / (a * t), 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0]
      }
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

      // One wall two metres ahead of the camera, as ARKit's world has it (the camera looks down -z): each point its own 2 cm cell,
      // coloured by where it is, at high confidence.
      const n = opts.grid
      const xyz = new Float32Array(n * n * 3)
      const rgb = new Uint8Array(n * n * 3)
      const confidence = new Uint8Array(n * n)
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const k = j * n + i
          xyz[k * 3] = (i - (n - 1) / 2) * 0.05
          xyz[k * 3 + 1] = (j - (n - 1) / 2) * 0.05
          xyz[k * 3 + 2] = -2
          rgb[k * 3] = (i * 12) % 256
          rgb[k * 3 + 1] = (j * 12) % 256
          rgb[k * 3 + 2] = 128
          confidence[k] = 2
        }
      }
      const base64 = (bytes: Uint8Array): string => {
        let text = ''
        for (const byte of bytes) text += String.fromCharCode(byte)
        return btoa(text)
      }

      let lastPoseAt = 0
      let poseTimer: ReturnType<typeof setInterval> | null = null
      let pointsTimer: ReturnType<typeof setInterval> | null = null
      let lidarTimer: ReturnType<typeof setInterval> | null = null

      const plugin = {
        async capabilities() {
          const answer: Record<string, unknown> = { platform: 'ios', engine: 'arkit', supported: true, depth: opts.lidar === true }
          // `lidar` is left out when the plugin says nothing about it, which is what an app built before the layer answers.
          if (opts.lidar !== null) answer['lidar'] = opts.lidar
          return answer
        },
        async start(startOptions: Record<string, unknown> | undefined) {
          counters.started += 1
          counters.startOptions.push({ ...(startOptions ?? {}) })
          const rect = contained()
          poseTimer = setInterval(() => {
            lastPoseAt = performance.now() / 1000
            emit('pose', { timestamp: lastPoseAt, transform: identity, projection: perspective(60, aspect), tracking: 'normal' })
          }, 33)
          // ARKit's feature points, which the scanner's own count (`#camera-hud`'s `data-points`) is of, and which are not the LiDAR layer.
          pointsTimer = setInterval(() => {
            const points: number[] = []
            for (let i = 0; i < 30; i++) points.push((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, -1 - Math.random() * 2)
            emit('points', { timestamp: performance.now() / 1000, points })
          }, 200)
          // As the real plugin: points only in a session that was asked for them, and only on a frame whose pose was just sent.
          if (startOptions?.['lidar'] === true) {
            lidarTimer = setInterval(() => {
              counters.lidarSent += 1
              emit('lidar', {
                timestamp: lastPoseAt,
                count: n * n,
                xyzBase64: base64(new Uint8Array(xyz.buffer)),
                rgbBase64: base64(rgb),
                confidenceBase64: base64(confidence),
                stride: 4,
                minConfidence: 1,
                minDepthM: 0.2,
                maxDepthM: 5,
                depthWidth: 256,
                depthHeight: 192,
              })
            }, 250)
          }
          return { rect, cameraAspect: aspect }
        },
        async stop() {
          if (poseTimer) clearInterval(poseTimer)
          if (pointsTimer) clearInterval(pointsTimer)
          if (lidarTimer) clearInterval(lidarTimer)
          poseTimer = null
          pointsTimer = null
          lidarTimer = null
        },
        async captureFrame() {
          const canvas = document.createElement('canvas')
          canvas.width = 96
          canvas.height = 128
          const ctx = canvas.getContext('2d')
          if (ctx) {
            // Not one flat colour, which the scanner reads as a dead camera and refuses, and mid-contrast, so it raises
            // no reflective-surface warning either.
            for (let y = 0; y < 128; y += 8) {
              for (let x = 0; x < 96; x += 8) {
                ctx.fillStyle = (x + y) % 16 === 0 ? '#7f8a94' : '#55606a'
                ctx.fillRect(x, y, 8, 8)
              }
            }
          }
          return {
            timestamp: performance.now() / 1000,
            width: 96,
            height: 128,
            jpegBase64: canvas.toDataURL('image/jpeg').split(',')[1],
            transform: identity,
            projection: perspective(60, aspect),
          }
        },
        async hitTest() {
          return { hit: false }
        },
        async addListener(event: string, listener: (e: unknown) => void) {
          counters.listening.push(event)
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
          return {
            remove: async () => {
              listeners.set(event, (listeners.get(event) ?? []).filter((l) => l !== listener))
            },
          }
        },
      }

      w['Capacitor'] = {
        isNativePlatform: () => true,
        getPlatform: () => 'ios',
        Plugins: { ScanAR: plugin },
      }
    },
    { lidar, grid: GRID },
  )
}

/** The JSON chunk of a binary glTF: the 12-byte header, then the first chunk's length and type, then the JSON itself. */
function glbJsonIn(glb: Buffer): GlbJson {
  expect(glb.toString('latin1', 0, 4), 'the upload carries a binary glTF').toBe('glTF')
  const jsonLength = glb.readUInt32LE(12)
  expect(glb.toString('latin1', 16, 20), 'the first chunk is the JSON').toBe('JSON')
  return JSON.parse(glb.toString('utf8', 20, 20 + jsonLength)) as GlbJson
}

interface GlbAccessor {
  count: number
  componentType: number
  type: string
  normalized?: boolean
}

interface GlbJson {
  nodes: Array<{ name?: string; children?: number[]; mesh?: number; extras?: Record<string, unknown> }>
  meshes: Array<{ primitives: Array<{ mode?: number; attributes: Record<string, number> }> }>
  accessors: GlbAccessor[]
  scenes: Array<{ extras?: Record<string, unknown> }>
}

const FLOAT = 5126
const UNSIGNED_BYTE = 5121
const POINTS_MODE = 0

/** What one `/upload-scan` carried: the model, and the sidecar the page sent beside it (the server's index reads its `lidarPointCount`). */
interface Upload {
  glb: Buffer
  metadata: Record<string, unknown>
}

/**
 * Takes the scan's uploads inside the page, and answers each as the server would. The page sends the model with `fetch` and a
 * FormData body, whose bytes WebKit does not hand to Playwright's `route` (the request has no post data there), so it is the
 * page's own `fetch` that is wrapped: the same in every engine. The page may wrap `fetch` itself for its offline queue and pass
 * on a Request that holds the form, so both ways of holding it are read. Each upload is handed to this side as it is taken,
 * because the page starts a new document after a save, and the one that held it is gone.
 */
async function captureUploads(page: Page): Promise<Upload[]> {
  const uploads: Upload[] = []
  await page.exposeFunction('__recordUpload', (file: string, metadata: string) => {
    uploads.push({ glb: Buffer.from(file, 'base64'), metadata: JSON.parse(metadata) as Record<string, unknown> })
  })
  await page.addInitScript(() => {
    const record = (window as unknown as { __recordUpload: (file: string, metadata: string) => Promise<void> }).__recordUpload
    const original = window.fetch.bind(window)
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.includes('/upload-scan')) return original(input, init)
      const form = init?.body instanceof FormData ? init.body : input instanceof Request ? await input.clone().formData() : null
      const file = form?.get('file')
      const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array()
      let text = ''
      for (const byte of bytes) text += String.fromCharCode(byte)
      await record(btoa(text), String(form?.get('metadata') ?? '{}'))
      return new Response(JSON.stringify({ filename: 'room-scan-test.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    // Finish's own upload goes by XMLHttpRequest, for its progress (wave 29, 0009): recorded as it is sent, and sent on.
    const opened = new WeakMap<XMLHttpRequest, string>()
    const open = XMLHttpRequest.prototype.open
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      opened.set(this, String(url))
      Reflect.apply(open, this, [method, url, ...rest])
    } as typeof XMLHttpRequest.prototype.open
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      if (!(opened.get(this) ?? '').includes('/upload-scan') || !(body instanceof FormData)) {
        Reflect.apply(send, this, [body])
        return
      }
      const file = body.get('file')
      void (file instanceof Blob ? file.arrayBuffer() : Promise.resolve(new ArrayBuffer(0))).then(async (buffer) => {
        let text = ''
        for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte)
        await record(btoa(text), String(body.get('metadata') ?? '{}'))
        Reflect.apply(send, this, [body])
      })
    }
  })
  return uploads
}

test.describe('the LiDAR layer in a page', () => {
  test.setTimeout(120_000)
  // The apps ship no service worker, and one would answer an upload before the page's own fetch could be wrapped.
  test.use({ serviceWorkers: 'block' })

  test.describe('the start screen switch', () => {
    test('is offered where the plugin has a LiDAR scanner, off until turned on, and keeps the choice', async ({ page }) => {
      await installFakeIosScanAR(page, true)
      await page.goto('/?ar=native&mock=xr8')

      const row = page.locator('#lidar-layer-row')
      const button = page.locator('#lidar-layer-btn')
      const note = page.locator('#lidar-layer-note')
      await expect(row).toBeVisible({ timeout: 30_000 })
      await expect(button).toHaveAttribute('role', 'switch')
      await expect(button).toContainText('LiDAR depth points')
      await expect(button).toHaveAttribute('aria-checked', 'false')
      await expect(button.locator('.start-lidar-state')).toHaveText('Off')
      // Off, nothing is said of what is kept; the note is still the switch's description for a screen reader.
      await expect(note).toBeHidden()
      await expect(button).toHaveAttribute('aria-describedby', 'lidar-layer-note')
      expect(await page.evaluate((key) => localStorage.getItem(key), LIDAR_LAYER_KEY), 'nothing is stored until a choice is made').toBeNull()

      await button.click()
      await expect(button).toHaveAttribute('aria-checked', 'true')
      await expect(button.locator('.start-lidar-state')).toHaveText('On')
      await expect(note).toBeVisible()
      await expect(note).toHaveText('Saved in the 3D model, in colour.')
      expect(await page.evaluate((key) => localStorage.getItem(key), LIDAR_LAYER_KEY)).toBe('on')

      // The choice is the person's across visits, and turning it off is as plain as turning it on.
      await page.reload()
      await expect(page.locator('#lidar-layer-btn')).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })
      await page.locator('#lidar-layer-btn').click()
      await expect(page.locator('#lidar-layer-btn')).toHaveAttribute('aria-checked', 'false')
      await expect(page.locator('#lidar-layer-note')).toBeHidden()
      expect(await page.evaluate((key) => localStorage.getItem(key), LIDAR_LAYER_KEY)).toBe('off')
    })

    for (const [name, answer] of [
      ['a phone with no LiDAR scanner', false],
      ['a plugin that says nothing about LiDAR', null],
    ] as const) {
      test(`is not offered on ${name}`, async ({ page }) => {
        await installFakeIosScanAR(page, answer)
        await page.goto('/?ar=native&mock=xr8')
        // The scanner is up on the native session (its Scan button is there), and the row stays as the page shipped it.
        await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
        await expect(page.locator('#lidar-layer-row')).toBeHidden()
      })
    }

    test('is not offered where no native session runs, whatever a stand-in plugin would say', async ({ page }) => {
      // The web runtimes: no Capacitor shell at all.
      await page.goto('/?mock=xr8')
      await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
      await expect(page.locator('#lidar-layer-row')).toBeHidden()
    })
  })

  test('with the switch off, the session asks for no LiDAR, and the saved model has none', async ({ page }) => {
    await installFakeIosScanAR(page, true)
    const uploads = await captureUploads(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })

    const counters = await scanAR(page)
    expect(counters.startOptions, 'one session').toHaveLength(1)
    expect(Object.keys(counters.startOptions[0]!), 'a start that does not want LiDAR leaves the key out').not.toContain('lidar')
    expect(counters.listening, 'nothing listens for LiDAR').not.toContain('lidar')

    // Long enough for a batch to have come if one could: the stand-in sends one a quarter second, and only to a session that asked.
    await page.waitForTimeout(1_500)
    expect((await scanAR(page)).lidarSent).toBe(0)

    const finish = await openFinish(page)
    await expect(finish).not.toContainText('LiDAR')
    await saveFrom(finish)
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })

    expect(uploads, 'one upload for the walk').toHaveLength(1)
    const glb = glbJsonIn(uploads[0]!.glb)
    expect(glb.nodes.filter((node) => (node.name ?? '').startsWith('lidar-points')), 'no LiDAR node in the model').toEqual([])
    expect(Object.keys(glb.scenes[0]?.extras ?? {}).filter((key) => /lidar/i.test(key)), 'nothing about LiDAR in the scene extras').toEqual([])
    // The sidecar sends the keys it always sent: the server's layer index reads these two, and finds neither.
    expect(Object.keys(uploads[0]!.metadata).filter((key) => /lidar/i.test(key)), 'nothing about LiDAR in the sidecar').toEqual([])
  })

  test('with the switch on, the session asks for LiDAR, and the saved model carries what the plugin sent', async ({ page }) => {
    await installFakeIosScanAR(page, true)
    // The choice made on the start screen, as the switch's own test shows it is kept.
    await page.addInitScript((key) => localStorage.setItem(key, 'on'), LIDAR_LAYER_KEY)
    const uploads = await captureUploads(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })

    // Asked for, and listened for, and sent: every batch is the same wall, so the cloud holds the wall once.
    await expect.poll(async () => (await scanAR(page)).lidarSent, { timeout: 30_000 }).toBeGreaterThanOrEqual(4)
    const counters = await scanAR(page)
    expect(counters.startOptions).toHaveLength(1)
    expect(counters.startOptions[0]).toMatchObject({ lidar: true })
    expect(counters.listening).toContain('lidar')

    const finish = await openFinish(page)
    // What was kept, and where it goes, said where the person decides to save (the Finish sheet, 0009): a fixed count, since the
    // wall is thinned to itself.
    await expect(finish.locator('.fp-finish-lidar')).toHaveText(`LiDAR depth: ${WALL_POINTS} points, saved in the 3D model on your server. Sharing the model shares them.`)
    await saveFrom(finish)
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })

    expect(uploads, 'one upload for the walk').toHaveLength(1)
    const glb = glbJsonIn(uploads[0]!.glb)

    // One group, one Points node for the one tracking epoch the walk had.
    const group = glb.nodes.find((node) => node.name === 'lidar-points')
    expect(group, 'the lidar-points group').toBeDefined()
    expect(group!.extras?.['type']).toBe('lidar_depth_points')
    const children = (group!.children ?? []).map((index) => glb.nodes[index]!)
    expect(children.map((node) => node.name)).toEqual(['lidar-points-e0'])
    const points = children[0]!
    expect(points.extras).toMatchObject({ type: 'lidar_depth_points', epoch: 0, count: WALL_POINTS })

    // The shapes the editor, the optimizer and the audit rely on: float positions, normalized bytes for colour and confidence,
    // and never a 16-bit custom attribute.
    const primitive = glb.meshes[points.mesh!]!.primitives[0]!
    expect(primitive.mode).toBe(POINTS_MODE)
    const attribute = (name: string): GlbAccessor => glb.accessors[primitive.attributes[name]!]!
    expect(attribute('POSITION')).toMatchObject({ count: WALL_POINTS, componentType: FLOAT, type: 'VEC3' })
    expect(attribute('COLOR_0')).toMatchObject({ count: WALL_POINTS, componentType: UNSIGNED_BYTE, type: 'VEC3', normalized: true })
    expect(attribute('_CONFIDENCE')).toMatchObject({ count: WALL_POINTS, componentType: UNSIGNED_BYTE, type: 'SCALAR', normalized: true })

    // The scene says what the layer is, from the same reading of the cloud, and what the plugin said it unprojected with.
    const extras = glb.scenes[0]!.extras ?? {}
    expect(extras['lidarPointCount']).toBe(WALL_POINTS)
    expect(extras['lidar']).toMatchObject({
      source: 'arkit_scene_depth',
      unit: 'm',
      frame: 'arkit_world',
      colour: 'camera_rgb',
      pointCount: WALL_POINTS,
      epochs: [{ epoch: 0, count: WALL_POINTS }],
      stride: 4,
      depthSize: [256, 192],
    })

    // The sidecar beside the model says the same, which is what the server's layer index reads to list the Depth layer.
    const sidecar = uploads[0]!.metadata
    expect(sidecar['lidarPointCount']).toBe(WALL_POINTS)
    expect(sidecar['lidar']).toEqual(extras['lidar'])
  })

  // The sizes an iPhone and the iPad Pros give a page: the app is iPhone-only, so an iPad shows it in a phone's window, which
  // can be scaled up, and rotated.
  for (const [name, viewport] of [
    ['an iPhone 15', { width: 393, height: 852 }],
    ['an iPad Pro 11-inch, upright', { width: 834, height: 1194 }],
    ['an iPad Pro 13-inch, upright', { width: 1032, height: 1376 }],
    ['an iPad Pro 11-inch, on its side', { width: 1194, height: 834 }],
  ] as const) {
    test.describe(`at the size of ${name}`, () => {
      test.use({ viewport, hasTouch: true, deviceScaleFactor: 2 })

      test('the switch is a touch target in view, its words fit, and it keeps clear of the controls around it', async ({ page }) => {
        await installFakeIosScanAR(page, true)
        await page.goto('/?ar=native&mock=xr8')
        const row = page.locator('#lidar-layer-row')
        const button = page.locator('#lidar-layer-btn')
        await expect(row).toBeVisible({ timeout: 30_000 })
        // Turned on, so the note is in the layout too: the row at its tallest.
        await button.tap()
        await expect(button).toHaveAttribute('aria-checked', 'true')
        await expect(page.locator('#lidar-layer-note')).toBeVisible()
        await row.scrollIntoViewIfNeeded()

        const box = (await row.boundingBox())!
        const target = (await button.boundingBox())!
        expect(box.x, 'inside the screen on the left').toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, 'inside the screen on the right').toBeLessThanOrEqual(viewport.width)
        expect(box.y, 'in view above').toBeGreaterThanOrEqual(0)
        expect(box.y + box.height, 'in view below').toBeLessThanOrEqual(viewport.height)
        // Apple's smallest touch target is 44 points.
        expect(target.height, 'the switch is at least 44 points tall').toBeGreaterThanOrEqual(44)
        expect(target.width, 'and 44 points wide').toBeGreaterThanOrEqual(44)

        // Its words fit where they are, and the page does not scroll sideways because of them.
        const clipped = await page.evaluate(() => {
          const out: string[] = []
          for (const selector of ['#lidar-layer-btn', '.start-lidar-label', '.start-lidar-state', '#lidar-layer-note']) {
            const el = document.querySelector<HTMLElement>(selector)
            if (el && el.scrollWidth > el.clientWidth + 1) out.push(selector)
          }
          if (document.documentElement.scrollWidth > window.innerWidth) out.push('the page scrolls sideways')
          return out
        })
        expect(clipped, 'nothing is clipped').toEqual([])

        // No other visible control sits on top of the row. Home's lists fill in above it once the place is read, so the row
        // is brought into view again on each try.
        const covered = async (): Promise<string[]> => {
          await row.scrollIntoViewIfNeeded()
          return await page.evaluate(() => {
            const rowRect = document.getElementById('lidar-layer-row')!.getBoundingClientRect()
            const out: string[] = []
            for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, a[href], [role="button"], [role="switch"]'))) {
              if (el.closest('#lidar-layer-row')) continue
              const style = getComputedStyle(el)
              if (style.visibility === 'hidden' || style.display === 'none') continue
              const r = el.getBoundingClientRect()
              if (r.width === 0 || r.height === 0) continue
              const overlapX = Math.min(rowRect.right, r.right) - Math.max(rowRect.left, r.left)
              const overlapY = Math.min(rowRect.bottom, r.bottom) - Math.max(rowRect.top, r.top)
              if (overlapX > 1 && overlapY > 1) out.push(el.id || el.className || el.tagName)
            }
            return out
          })
        }
        await expect.poll(covered, { message: 'no other control overlaps the switch', timeout: 15_000 }).toEqual([])
      })
    })
  }
})
