/**
 * Headset world editor on the emulated Meta Quest 3 (iwer, injected through ?mock=webxr).
 *
 * Drives xr-world.html through an immersive-vr session: a controller ray picks a marker, the
 * thumbstick relabels it, and grip plus motion moves it; with a hand's pinch or the trigger alone,
 * the card drawn in the session renames, moves, undoes and finishes. Each change is asserted as the
 * body the page POSTs to /worlds/:slug/patches, the endpoint the desktop editor writes to. The world
 * API is mocked with page.route; no Scan server is needed.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 CHROMIUM_EXECUTABLE_PATH=/snap/bin/chromium \
 *     npx playwright test --project=chromium-mock mock-xr-world
 */
import { test, expect, type Page } from '@playwright/test'
import { roomGlb } from './support/room-glb'

const SLUG = 'headset-fixture'
const TOKEN = 'headset-test-token'

type Hand = 'left' | 'right'
type Vector = readonly [number, number, number]

interface CapturedPatch {
  url: string
  authorization: string | null
  noQueue: string | null
  body: Record<string, unknown>
}

/** The subset of iwer's hand input that a test drives. */
interface EmulatedHand {
  position: { set(x: number, y: number, z: number): unknown }
  quaternion: { set(x: number, y: number, z: number, w: number): unknown }
  updatePinchValue(value: number): void
}

/** The subset of iwer's XRDevice that the page's controllers are driven through. */
interface EmulatedController {
  position: { set(x: number, y: number, z: number): unknown }
  quaternion: { set(x: number, y: number, z: number, w: number): unknown }
  updateButtonValue(id: string, value: number): void
  updateAxes(id: string, x: number, y: number): void
}

/** One scan with no geometry (its GLB 404s here) and two Things: the chair is in the ray's path, the lamp is not. */
function worldFixture(): Record<string, unknown> {
  const thing = (thingId: string, canonicalLabel: string, position: { x: number; y: number; z: number }) => ({
    thingId,
    worldId: 'world-headset',
    projectId: null,
    areaId: null,
    canonicalLabel,
    representativeTargetId: `scan-a/${thingId}-node`,
    position,
    firstSeenScanId: 'scan-a',
    lastSeenScanId: 'scan-a',
    observationIds: [`obs-${thingId}`],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    origin: 'matcher',
  })
  const observation = (thingId: string, canonicalLabel: string, position: { x: number; y: number; z: number }) => ({
    observationId: `obs-${thingId}`,
    thingId,
    scanId: 'scan-a',
    projectId: null,
    areaId: null,
    sessionId: null,
    targetId: `scan-a/${thingId}-node`,
    label: canonicalLabel,
    canonicalLabel,
    confidence: 0.9,
    worldPos: position,
    observedAt: null,
    origin: 'matcher',
  })
  const chairAt = { x: 0, y: 1.2, z: -1.5 }
  const lampAt = { x: 1.5, y: 1.4, z: -1.5 }
  return {
    worldId: 'world-headset',
    name: 'Headset fixture',
    shareSlug: SLUG,
    projectId: null,
    originGeoPose: null,
    localFrame: null,
    scans: [{
      scanId: 'scan-a',
      projectId: null,
      sessionId: null,
      filename: 'scan-a.glb',
      name: 'Living room',
      glbUrl: '/scans/scan-a.glb',
      geoPose: null,
      localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      accuracyM: null,
      geoDistanceM: null,
      calibrationMethod: null,
      calibrationStatus: null,
      capturedAt: null,
      pointCount: null,
      detectionCount: null,
      layerIndex: [],
      status: 'ready',
    }],
    things: [thing('thing-chair', 'chair', chairAt), thing('thing-lamp', 'lamp', lampAt)],
    thingObservations: [observation('thing-chair', 'chair', chairAt), observation('thing-lamp', 'lamp', lampAt)],
    members: [],
    comments: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

/** A patch another editor stored (TAM-7): it renames the chair to "desk", and is the log's first revision. */
const RENAMED_ELSEWHERE = {
  patchId: 'patch-elsewhere',
  worldId: 'world-headset',
  scanId: 'scan-a',
  targetId: 'thing-chair',
  scope: 'thing',
  label: 'desk',
  revision: 1,
  createdAt: '2026-11-02T00:00:00.000Z',
}

/** The world with that patch stored. */
function renamedWorldFixture(): Record<string, unknown> {
  return { ...worldFixture(), editPatches: [RENAMED_ELSEWHERE], patchRevision: 1 }
}

/** The URLs of the scan requests the page made: its optimization-manifest and GLB fetches. */
const scanRequests = new WeakMap<Page, string[]>()

/**
 * Mocks the world API the page reads and writes. The POST answers like the server does: the saved
 * patch plus the world with it in its log. With `refuseSaves`, every POST is refused, to test the revert path;
 * with `refuseFirstAfter`, only the first, once the test releases the response. With
 * `renamedElsewhere`, another editor renamed the chair after the page read the world: the first POST
 * is refused 409 with that patch as the conflict and the world as it is now, as the patches route
 * answers (TAM-7), and later POSTs are saved into that world.
 */
async function mockWorldApi(
  page: Page,
  options: { refuseSaves?: boolean; refuseFirstAfter?: Promise<void>; renamedElsewhere?: boolean; world?: () => Record<string, unknown>; inventory?: unknown[] } = {},
): Promise<CapturedPatch[]> {
  const fixture = options.world ?? worldFixture
  const saved: Array<Record<string, unknown>> = []
  /** `world`, the fixture's unless given, with the patches saved so far in its log. */
  const worldOf = (world: Record<string, unknown> = fixture()): Record<string, unknown> => {
    return { ...world, editPatches: [...(world['editPatches'] as unknown[]), ...saved] }
  }
  const captured: CapturedPatch[] = []
  const scans: string[] = []
  scanRequests.set(page, scans)
  await page.route('**/scans/**', (route) => {
    scans.push(route.request().url())
    return route.fulfill({
      status: 404,
      contentType: 'text/plain',
      body: 'no geometry in this fixture',
    })
  })
  await page.route('**/worlds/**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      captured.push({ url: request.url(), authorization: request.headers()['authorization'] ?? null, noQueue: request.headers()['x-companion-no-queue'] ?? null, body })
      const late = captured.length === 1 ? options.refuseFirstAfter : undefined
      if (late !== undefined) await late
      if (options.refuseSaves || late !== undefined) {
        await route.fulfill({ status: 403, contentType: 'text/plain', body: 'editor role required' })
        return
      }
      if (options.renamedElsewhere && captured.length === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Someone else changed this object after you opened it. Their change is shown; make yours again if it still stands.',
            conflicts: [RENAMED_ELSEWHERE],
            revision: 1,
            world: renamedWorldFixture(),
          }),
        })
        return
      }
      const patch = { ...body, patchId: `patch-saved-${captured.length}`, worldId: 'world-headset', createdAt: new Date().toISOString() }
      saved.push(patch)
      const world = worldOf(options.renamedElsewhere ? renamedWorldFixture() : undefined)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, patch, world }) })
      return
    }
    const body = new URL(request.url()).pathname.endsWith('/inventory') ? { rows: options.inventory ?? [] } : worldOf()
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return captured
}

async function aim(page: Page, hand: Hand, at: Vector): Promise<void> {
  await page.evaluate(([name, [x, y, z]]) => {
    const device = (window as unknown as { __iwerDevice?: { controllers: Record<string, EmulatedController> } }).__iwerDevice
    const controller = device?.controllers[name]
    if (!controller) throw new Error(`no emulated ${name} controller`)
    controller.position.set(x, y, z)
    controller.quaternion.set(0, 0, 0, 1)
  }, [hand, at] as const)
  // Let the runtime publish the new ray before the trigger event, as for hands.
  await frames(page)
}

async function pressButton(page: Page, hand: Hand, id: 'trigger' | 'squeeze', value: 0 | 1): Promise<void> {
  await page.evaluate(([name, buttonId, pressed]) => {
    const device = (window as unknown as { __iwerDevice?: { controllers: Record<string, EmulatedController> } }).__iwerDevice
    const controller = device?.controllers[name]
    if (!controller) throw new Error(`no emulated ${name} controller`)
    controller.updateButtonValue(buttonId, pressed)
  }, [hand, id, value] as const)
}

async function tiltStick(page: Page, hand: Hand, y: number): Promise<void> {
  await page.evaluate(([name, stickY]) => {
    const device = (window as unknown as { __iwerDevice?: { controllers: Record<string, EmulatedController> } }).__iwerDevice
    const controller = device?.controllers[name]
    if (!controller) throw new Error(`no emulated ${name} controller`)
    controller.updateAxes('thumbstick', 0, stickY)
  }, [hand, y] as const)
}

/** The card as the page's test hook reports it: what it says, and where its buttons hang in the room. */
interface Card {
  says: string[]
  view: string
  title: string
  status: string
  tone: string
  buttons: Array<{ action: string; enabled: boolean; current: boolean; at: { x: number; y: number; z: number } | null }>
}

const card = (page: Page): Promise<Card> =>
  page.evaluate(() => (window as unknown as { __xrWorldTest: { card: () => Card } }).__xrWorldTest.card())

const markers = (page: Page): Promise<ReturnType<XrWorldHook['markers']>> =>
  page.evaluate(() => (window as unknown as { __xrWorldTest: XrWorldHook }).__xrWorldTest.markers())

/** Waits until the emulator has run a frame, so that what was just set on the device has reached the page. */
const frames = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** An emulated hand: where it is, pointing down -Z. */
async function aimHand(page: Page, hand: Hand, at: Vector): Promise<void> {
  await page.evaluate(([name, [x, y, z]]) => {
    const device = (window as unknown as { __iwerDevice?: { hands: Record<string, EmulatedHand> } }).__iwerDevice
    const emulated = device?.hands[name]
    if (!emulated) throw new Error(`no emulated ${name} hand`)
    emulated.position.set(x, y, z)
    emulated.quaternion.set(0, 0, 0, 1)
  }, [hand, at] as const)
  await frames(page)
}

async function pinch(page: Page, hand: Hand, value: 0 | 1): Promise<void> {
  await page.evaluate(([name, pressed]) => {
    const device = (window as unknown as { __iwerDevice?: { hands: Record<string, EmulatedHand> } }).__iwerDevice
    const emulated = device?.hands[name]
    if (!emulated) throw new Error(`no emulated ${name} hand`)
    emulated.updatePinchValue(pressed)
  }, [hand, value] as const)
  await frames(page)
}

async function trigger(page: Page, hand: Hand, value: 0 | 1): Promise<void> {
  await pressButton(page, hand, 'trigger', value)
  await frames(page)
}

/** Points an input at a card button from 30 cm in front of it, and presses and lets go. */
async function pressCard(page: Page, input: 'hand' | 'controller', action: string): Promise<void> {
  // The card can report enabled actions before the first XR frame places it in the room.
  // Aim at the coordinates from the same frame that passed the readiness check.
  let from!: Vector
  await expect.poll(async () => {
    const button = (await card(page)).buttons.find((candidate) => candidate.action === action)
    if (!button?.enabled || !button.at) return false
    const { x, y, z } = button.at
    from = [x, y, z + 0.3]
    return true
  }, { message: `${action} enabled and positioned on the card` }).toBe(true)
  if (input === 'hand') {
    await aimHand(page, 'right', from)
    await pinch(page, 'right', 1)
    await pinch(page, 'right', 0)
  } else {
    await aim(page, 'right', from)
    await frames(page)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
  }
}

/** Where a controller or a hand points straight at the chair marker at (0, 1.2, -1.5). */
const AT_CHAIR: Vector = [0, 1.2, -0.5]

/** Opens the editor with the emulator installed and enters the emulated headset session. */
async function enterVr(page: Page): Promise<void> {
  await page.goto(`/xr-world.html?world=${SLUG}&token=${TOKEN}&mock=webxr`)
  await expect(page.locator('#world-name')).toHaveText('Headset fixture', { timeout: 30_000 })
  await expect(page.locator('#enter-vr')).toBeEnabled({ timeout: 30_000 })
  await page.locator('#enter-vr').click()
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'vr', { timeout: 20_000 })
}

test.describe('headset world editor on the emulated Quest', () => {
  test.setTimeout(90_000)

  test('a wide scan fits the available preview, and top view and marker visibility survive VR', async ({ page }) => {
    const captured = await mockWorldApi(page, { world: () => ({ ...worldFixture(), name: 'Studio · Example room' }) })
    const room = roomGlb([
      { id: 'chair', label: 'Chair', size: [0.55, 0.9, 0.55], at: [0, 0.45, -1.5], confidence: 1 },
      { id: 'lamp', label: 'Lamp', size: [0.25, 1.4, 0.25], at: [1.5, 0.7, -1.5], confidence: 1 },
      { id: 'table', label: 'Dining table', size: [1.65, 0.78, 0.9], at: [-2.3, 0.39, 0.1], confidence: 1 },
      { id: 'shelf', label: 'Shelf', size: [0.5, 1.6, 1.6], at: [3.6, 0.8, -1], confidence: 1 },
      { id: 'sofa', label: 'Sofa', size: [2, 0.75, 0.9], at: [1.2, 0.375, 1.35], confidence: 1 },
    ], 8, 4)
    await page.route(/\/scans\/scan-a\.glb(\?.*)?$/, route => route.fulfill({ contentType: 'model/gltf-binary', body: room }))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/xr-world.html?world=${SLUG}&mock=webxr`)
    const enter = page.locator('#enter-vr')
    await expect(enter).toBeEnabled({ timeout: 30_000 })
    const preview = () => page.evaluate(() => {
      const corners = [-4, 4].flatMap(x => [0, 2.4].flatMap(y => [-2, 2].map(z => [x, y, z])))
      const state = (window as unknown as { __xrWorldTest: {
        preview(points: number[][]): {
          camera: number[]; target: number[]; projected: number[][]; marks: boolean; grid: boolean
          names: { visible: boolean; physical: boolean; width: number }[]
        }
      } }).__xrWorldTest.preview(corners)
      return { ...state, extent: Math.max(...state.projected.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)])) }
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const canvas = page.locator('#stage canvas')
    for (const [width, height] of [[390, 844], [320, 568], [480, 320], [568, 320], [768, 1024], [1366, 768]] as const) {
      await page.setViewportSize({ width, height })
      await frames(page)
      await expect(canvas).toBeInViewport({ ratio: 0.995 })
      expect(await page.evaluate(() => {
        const scene = document.querySelector('#stage canvas')!.getBoundingClientRect()
        return ['.panel', '.hud', '#xr-views'].every(selector => {
          const rect = document.querySelector(selector)!.getBoundingClientRect()
          return scene.right <= rect.left + 1 || scene.bottom <= rect.top + 1 || scene.top >= rect.bottom - 1
        }) && [...document.querySelectorAll('.panel, #xr-views')].every(e => e.scrollWidth <= e.clientWidth + 1)
      }), `clear canvas at ${width}`).toBe(true)
      for (const name of ['Fit room', 'Top view', 'Hide marks']) await expect(button(name)).toBeInViewport({ ratio: 0.99 })
      await expect.poll(async () => (await preview()).extent).toBeLessThan(0.99)
      const { names } = await preview()
      expect(names).toHaveLength(2)
      expect(names.every(n => n.visible && !n.physical), 'labels at ' + width).toBe(true)
      if (width === 390) await page.screenshot({ path: test.info().outputPath('preview-phone.png') })
      if (width === 568) await page.screenshot({ path: test.info().outputPath('preview-landscape.png') })
    }
    await button('Top view').click()
    await expect.poll(async () => {
      const { camera, target } = await preview()
      return Math.abs(camera[0] - target[0]) + Math.abs(camera[2] - target[2])
    }).toBeLessThan(0.3)
    await button('Hide marks').click()
    const top = await preview()
    expect(top.marks).toBe(false)
    expect(top.grid).toBe(false)
    await page.screenshot({ path: test.info().outputPath('preview-top.png') })
    await enter.click()
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'vr')
    expect((await preview()).names.every(n => n.visible && n.physical && n.width === 0.5)).toBe(true)
    await aim(page, 'right', AT_CHAIR)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
    await expect(page.locator('body')).toHaveAttribute('data-selected', '')
    await pressCard(page, 'controller', 'marks')
    await expect.poll(async () => (await preview()).marks).toBe(true)
    await pressCard(page, 'controller', 'marks')
    await expect.poll(async () => (await preview()).marks).toBe(false)
    await pressCard(page, 'controller', 'exit')
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'preview')
    await expect(button('Show marks')).toBeVisible()
    await expect.poll(async () => (await preview()).extent).toBeLessThan(0.99)
    const restored = await preview()
    restored.camera.forEach((v, i) => expect(v).toBeCloseTo(top.camera[i], 3))
    await button('Show marks').click()
    await button('Fit room').press('Enter')
    await expect.poll(async () => (await preview()).camera[0]).toBeGreaterThan(1)
    expect((await preview()).marks).toBe(true)
    expect(captured).toEqual([])
  })

  test('headset shows only current spatial overlays in the same scene', async ({ page }) => {
    const world = () => ({ ...worldFixture(), sceneGraphSummary: { revision: 1, annotations: 2 } })
    await mockWorldApi(page, { world })
    let notify: (() => void) | undefined
    let revision = 1
    await page.routeWebSocket('**/events*', (socket) => {
      notify = () => socket.send(JSON.stringify({ type: 'scene-graph-changed', worldId: 'world-headset', revision }))
    })
    const chair = {
      id: 'thing-chair',
      thingId: 'thing-chair',
      label: 'Chair',
      position: { x: 0, y: 1.2, z: -1.5 },
      state: { power: 'off' },
      observations: [],
      stale: false,
      reviewRequired: false,
      temporal: false,
    }
    const annotations = [false, true].map((stale) => ({
      nodeId: chair.id,
      kind: 'dashboard',
      title: 'Seat',
      offset: { x: 0, y: 0.3, z: 0 },
      stale,
    }))
    await page.route(/\/worlds\/[^/]+\/scene-graph(\?.*)?$/, (route) => {
      expect(new URL(route.request().url()).searchParams.get('token')).toBe(TOKEN)
      return route.fulfill({ json: { frame: 'scene', revision, nodes: [chair], annotations } })
    })
    await enterVr(page)
    const positions = () =>
      page.evaluate(() =>
        (window as unknown as { __xrWorldTest: { overlays: () => number[][] } }).__xrWorldTest.overlays(),
      )
    await expect.poll(positions).toEqual([[0, 1.5, -1.5]])
    await expect.poll(() => !!notify).toBe(true)
    chair.position.x = 0.25
    revision++
    notify!()
    await expect.poll(positions).toEqual([[0.25, 1.5, -1.5]])
  })

  test('select a Thing, relabel it and move it, saving each change as a patch', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await enterVr(page)

    // The ray starts 1 m in front of the chair marker at (0, 1.2, -1.5) and points down -Z.
    await aim(page, 'right', [0, 1.2, -0.5])
    await pressButton(page, 'right', 'trigger', 1)
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-chair')
    await pressButton(page, 'right', 'trigger', 0)

    // Thumbstick up: chair -> table.
    await tiltStick(page, 'right', -1)
    await expect.poll(() => captured.length).toBe(1)
    await tiltStick(page, 'right', 0)
    // baseRevision is the revision of the patch log the page holds (TAM-7): this mock's world has no patches, so 0.
    expect(captured[0].body).toEqual({
      scope: 'thing',
      scanId: 'scan-a',
      targetId: 'thing-chair',
      originTargetId: 'scan-a/thing-chair-node',
      label: 'table',
      baseRevision: 0,
    })

    // Thumbstick down: table -> chair.
    await tiltStick(page, 'right', 1)
    await expect.poll(() => captured.length).toBe(2)
    await tiltStick(page, 'right', 0)
    expect(captured[1].body).toMatchObject({ scope: 'thing', targetId: 'thing-chair', label: 'chair' })

    // Grip with the ray where it is, then move the controller 0.2 m along x and release.
    await pressButton(page, 'right', 'squeeze', 1)
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'active')
    await aim(page, 'right', [0.2, 1.2, -0.5])
    await pressButton(page, 'right', 'squeeze', 0)
    await expect.poll(() => captured.length).toBe(3)

    const move = captured[2].body as { transform?: { position?: { x: number; y: number; z: number } } } & Record<string, unknown>
    expect(move).not.toHaveProperty('label')
    expect(move).toMatchObject({ scope: 'thing', scanId: 'scan-a', targetId: 'thing-chair', originTargetId: 'scan-a/thing-chair-node' })
    expect(move.transform?.position?.x).toBeCloseTo(0.2, 3)
    expect(move.transform?.position?.y).toBeCloseTo(1.2, 3)
    expect(move.transform?.position?.z).toBeCloseTo(-1.5, 3)

    // Every save goes to the world's patch endpoint under the page's access token: once, in the URL. The page sets no
    // Authorization header of its own; in a native shell that header carries the session (src/shared/access-token.ts).
    for (const patch of captured) {
      const url = new URL(patch.url)
      expect(url.pathname).toBe(`/worlds/${SLUG}/patches`)
      expect(url.searchParams.getAll('token')).toEqual([TOKEN])
      expect(patch.authorization).toBeNull()
      // Never queued offline: a queued save has no world to draw from, so the headset would say Saved and undo it.
      expect(patch.noQueue).toBe('1')
    }
    // The scan's optimization manifest and GLB carry it too (F-10): they used to go out with none.
    const scans = scanRequests.get(page) ?? []
    expect(scans.length, 'the page asked for the scan').toBeGreaterThan(0)
    for (const url of scans) expect(new URL(url).searchParams.getAll('token'), url).toEqual([TOKEN])
  })

  test('a refused save says so and reverts the change', async ({ page }) => {
    const captured = await mockWorldApi(page, { refuseSaves: true })
    await enterVr(page)

    await aim(page, 'right', [0, 1.2, -0.5])
    await pressButton(page, 'right', 'trigger', 1)
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-chair')
    await pressButton(page, 'right', 'trigger', 0)

    await tiltStick(page, 'right', -1)
    await expect.poll(() => captured.length).toBe(1)
    await tiltStick(page, 'right', 0)
    await expect(page.locator('#xr-status')).toContainText('Not saved, so the change was reverted')
    await expect(page.locator('#xr-status')).toHaveAttribute('data-tone', 'error')
    await expect.poll(async () => (await markers(page))[0].label, { message: 'the old name is back' }).toBe('chair')
  })

  test('hands alone rename from the list, move by holding a pinch, undo both and finish', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await enterVr(page)
    await page.evaluate(() => {
      (window as unknown as { __iwerDevice: { primaryInputMode: string } }).__iwerDevice.primaryInputMode = 'hand'
    })
    await frames(page)

    // Before anything is picked, the card says what to do.
    await expect.poll(async () => (await card(page)).view).toBe('home')
    expect((await card(page)).title).toBe('Headset fixture')
    expect((await card(page)).buttons.map((button) => [button.action, button.enabled])).toEqual([['ask', true], ['things', true], ['undo', false], ['exit', true]])

    await aimHand(page, 'right', AT_CHAIR)
    await pinch(page, 'right', 1)
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-chair')
    await pinch(page, 'right', 0)
    expect(await card(page)).toMatchObject({ view: 'item', title: 'chair' })
    expect((await card(page)).buttons.map((button) => [button.action, button.enabled])).toEqual(
      [['rename', true], ['move', true], ['undo', false], ['done', true]])
    expect(captured, 'selecting saves nothing').toEqual([])

    // Rename from the tag list.
    await pressCard(page, 'hand', 'rename')
    await expect.poll(async () => (await card(page)).view).toBe('rename')
    expect((await card(page)).buttons.filter((button) => button.current).map((button) => button.action)).toEqual(['label:chair'])
    await pressCard(page, 'hand', 'label:sofa')
    await expect.poll(() => captured.length).toBe(1)
    expect(captured[0].body).toEqual({ scope: 'thing', scanId: 'scan-a', targetId: 'thing-chair', originTargetId: 'scan-a/thing-chair-node', label: 'sofa', baseRevision: 0 })
    await expect.poll(async () => (await card(page)).status).toBe('Renamed to sofa.')
    expect(await card(page)).toMatchObject({ view: 'item', title: 'sofa', tone: 'info' })

    // Hold the pinch on it, move the hand 25 cm to the right, let go.
    await aimHand(page, 'right', AT_CHAIR)
    await pinch(page, 'right', 1)
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'held')
    await aimHand(page, 'right', [0.25, 1.2, -0.5])
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'active')
    await pinch(page, 'right', 0)
    await expect.poll(() => captured.length).toBe(2)
    const move = captured[1].body as { transform: { position: { x: number; y: number; z: number } } }
    expect(move.transform.position.x).toBeCloseTo(0.25, 3)
    expect(move.transform.position.y).toBeCloseTo(1.2, 3)
    expect(move.transform.position.z).toBeCloseTo(-1.5, 3)

    // Undo puts it back where it stood, and undo again takes back the name, clearing it rather than writing 'chair'.
    await pressCard(page, 'hand', 'undo')
    await expect.poll(() => captured.length).toBe(3)
    expect(captured[2].body).toMatchObject({ targetId: 'thing-chair', transform: { position: { x: 0, y: 1.2, z: -1.5 } } })
    await expect.poll(async () => (await markers(page))[0].position).toEqual({ x: 0, y: 1.2, z: -1.5 })
    await pressCard(page, 'hand', 'undo')
    await expect.poll(() => captured.length).toBe(4)
    expect(captured[3].body).toEqual({ scope: 'thing', scanId: 'scan-a', targetId: 'thing-chair', originTargetId: 'scan-a/thing-chair-node', label: null, baseRevision: 0 })
    await expect.poll(async () => (await markers(page))[0].label).toBe('chair')
    await expect.poll(async () => (await card(page)).status).toBe('Undone: the name is chair again.')
    expect((await card(page)).buttons.find((button) => button.action === 'undo')!.enabled).toBe(false)

    // A hand has no thumbstick: a tap on the marker already selected opens the names, where a controller gets the groups.
    await aimHand(page, 'right', AT_CHAIR)
    await pinch(page, 'right', 1)
    await pinch(page, 'right', 0)
    await expect.poll(async () => (await card(page)).view).toBe('rename')
    await pressCard(page, 'hand', 'back')
    await pressCard(page, 'hand', 'done')
    await expect(page.locator('body')).toHaveAttribute('data-selected', '')
    expect((await card(page)).view).toBe('home')
    expect(captured).toHaveLength(4)
  })

  test('the card lists the things by name, and a press selects one and says where it is', async ({ page }) => {
    await mockWorldApi(page)
    await enterVr(page)
    await expect.poll(async () => (await card(page)).view).toBe('home')
    await pressCard(page, 'controller', 'things')
    expect(await card(page)).toMatchObject({ view: 'things', title: 'Things', status: '1 to 2 of 2' })
    expect((await card(page)).buttons.map((button) => [button.action, button.enabled])).toEqual(
      [['thing:thing-chair', true], ['thing:thing-lamp', true], ['back', true], ['prev', false], ['next', false]])
    await pressCard(page, 'controller', 'back')
    expect((await card(page)).view).toBe('home')
    await pressCard(page, 'controller', 'things')
    await pressCard(page, 'controller', 'thing:thing-lamp')
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-lamp')
    expect(await card(page)).toMatchObject({ view: 'item', title: 'lamp' })
    expect((await card(page)).status).toMatch(/^\d+\.\d m (in front of you|to your right)\.$/)
  })

  test('Ask answers about the Place without leaving VR, and Find selects the thing', async ({ page }) => {
    await mockWorldApi(page)
    const asked: Array<{ question: string; history: unknown[] }> = []
    let refuse = false
    await page.route(`**/worlds/${SLUG}/ask`, (route) => {
      asked.push(route.request().postDataJSON() as { question: string; history: unknown[] })
      return refuse ? route.fulfill({ status: 429, json: {} })
        : route.fulfill({ json: { answer: 'There is a lamp by the door.', mode: 'model', actions: [{ id: 'find:lamp' }] } })
    })
    await enterVr(page)
    await pressCard(page, 'controller', 'ask')
    expect((await card(page)).title).toBe('Ask Companion')
    expect(asked, 'opening Ask sends nothing').toEqual([])
    await pressCard(page, 'controller', 'chat-things')
    await expect.poll(() => asked.length).toBe(1)
    expect(asked[0]).toMatchObject({ question: 'What things are here, and which room is each one in?', history: [] })
    await pressCard(page, 'controller', 'chat-find')
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-lamp')
    expect((await card(page)).view).toBe('item')

    // The next question carries the last answer. A Hub that is busy says so on the card, and Back leaves Ask.
    await pressCard(page, 'controller', 'done')
    await pressCard(page, 'controller', 'ask')
    await pressCard(page, 'controller', 'chat-again')
    refuse = true
    await pressCard(page, 'controller', 'chat-overview')
    await expect.poll(() => asked[1]?.history.length).toBe(2)
    await expect.poll(async () => (await card(page)).says.join(' ')).toContain('The Hub is busy')
    await pressCard(page, 'controller', 'back')
    expect((await card(page)).view).toBe('home')
  })

  test('a Place whose scans are not matched yet has its things too: they can be found and renamed, not moved', async ({ page }) => {
    const row = (id: string, label: string, x: number) => ({ id: `scan-a:${id}:lod`, label, labelSource: 'scan', scanId: 'scan-a', scanIds: ['scan-a'], position: { x, y: 1.2, z: -1.5 } })
    const captured = await mockWorldApi(page, {
      world: () => ({ ...worldFixture(), things: [], thingObservations: [] }),
      inventory: [row('chair_001', 'chair', 0), row('lamp_002', 'lamp', 1.5), { ...row('ghost_003', 'ghost', 0), position: null }],
    })
    await enterVr(page)
    await pressCard(page, 'controller', 'things')
    expect((await card(page)).status).toBe('1 to 2 of 2')
    await pressCard(page, 'controller', 'thing:scan-a:chair_001:lod')
    expect((await card(page)).buttons.map((button) => [button.action, button.enabled])).toEqual([['rename', true], ['move', false], ['undo', false], ['done', true]])

    // Neither a grip nor a held trigger carries it.
    const before = (await markers(page)).find((marker) => marker.label === 'chair')!.position
    await aim(page, 'right', AT_CHAIR)
    await pressButton(page, 'right', 'squeeze', 1)
    await frames(page)
    await aim(page, 'right', [0.4, 1.2, -0.5])
    await pressButton(page, 'right', 'squeeze', 0)
    await frames(page)
    expect((await markers(page)).find((marker) => marker.label === 'chair')!.position).toEqual(before)
    expect(captured).toEqual([])

    await pressCard(page, 'controller', 'rename')
    await pressCard(page, 'controller', 'label:sofa')
    await expect.poll(async () => (await card(page)).status).toBe('Renamed to sofa.')
    expect(captured[0]!.body).toMatchObject({ scope: 'object', scanId: 'scan-a', targetId: 'scan-a:chair_001:lod', label: 'sofa' })
    await pressCard(page, 'controller', 'undo')
    await expect.poll(async () => (await card(page)).status).toBe('Undone: the name is chair again.')
    expect(captured[1]!.body).toMatchObject({ scope: 'object', targetId: 'scan-a:chair_001:lod', label: null })
    expect((await markers(page)).map((marker) => marker.label).sort()).toEqual(['chair', 'lamp'])
  })

  test('the trigger alone presses the card: Move carries the marker from anywhere, and Exit VR leaves', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await enterVr(page)

    await aim(page, 'right', AT_CHAIR)
    await frames(page)
    await trigger(page, 'right', 1)
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-chair')
    await trigger(page, 'right', 0)
    // On the selected marker again, the trigger still goes to the menu's groups for the thumbstick.
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
    await expect.poll(async () => (await card(page)).status).toContain('Group Furniture.')

    await pressCard(page, 'controller', 'move')
    await expect.poll(async () => (await card(page)).view).toBe('move')

    // Held well away from any marker or the card, the trigger carries the selected one by the hand's own travel.
    await aim(page, 'right', [-0.8, 1.0, -0.5])
    await frames(page)
    await trigger(page, 'right', 1)
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'held')
    await aim(page, 'right', [-0.8, 1.3, -0.5])
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'active')
    await trigger(page, 'right', 0)
    await expect.poll(() => captured.length).toBe(1)
    const move = captured[0].body as { targetId: string; transform: { position: { x: number; y: number; z: number } } }
    expect(move.targetId).toBe('thing-chair')
    expect(move.transform.position.x).toBeCloseTo(0, 3)
    expect(move.transform.position.y).toBeCloseTo(1.5, 3)
    expect((await card(page)).view, 'Move stays on until Done').toBe('move')

    // A small wobble of a held trigger is a tap, not a move.
    await trigger(page, 'right', 1)
    await expect(page.locator('body')).toHaveAttribute('data-drag', 'held')
    await aim(page, 'right', [-0.78, 1.3, -0.5])
    await frames(page)
    await trigger(page, 'right', 0)
    expect(captured).toHaveLength(1)

    await pressCard(page, 'controller', 'done')
    await expect(page.locator('body')).toHaveAttribute('data-selected', '')

    // With nothing selected, the trigger on empty space brings the card to where the viewer is now.
    const hung = (await card(page)).buttons[0].at!
    await page.evaluate(() => {
      (window as unknown as { __iwerDevice: { position: { set(x: number, y: number, z: number): unknown } } }).__iwerDevice.position.set(0.5, 1.6, 0)
    })
    await aim(page, 'right', [-0.8, 1.0, -0.5])
    await frames(page)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
    await expect.poll(async () => (await card(page)).buttons[0].at!.x).toBeCloseTo(hung.x + 0.5, 3)

    await pressCard(page, 'controller', 'exit')
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'preview')
    await expect(page.locator('#enter-vr')).toBeEnabled()
  })

  test('a refused save is said in the headset, not only on the page', async ({ page }) => {
    const captured = await mockWorldApi(page, { refuseSaves: true })
    await enterVr(page)
    await aim(page, 'right', AT_CHAIR)
    await frames(page)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
    await pressCard(page, 'controller', 'rename')
    await pressCard(page, 'controller', 'label:table')
    await expect.poll(() => captured.length).toBe(1)
    await expect.poll(async () => (await card(page)).tone).toBe('error')
    expect((await card(page)).status).toBe('Not saved, so the change was reverted: this link can only view.')
    expect((await markers(page))[0].label, 'the old name is back').toBe('chair')
    expect((await card(page)).buttons.find((button) => button.action === 'undo')!.enabled, 'there is nothing to take back').toBe(false)
  })

  test('a save refused while a later one waits leaves the marker as the server has it', async ({ page }) => {
    let refuse!: () => void
    const refuseFirstAfter = new Promise<void>(resolve => { refuse = resolve })
    const captured = await mockWorldApi(page, { refuseFirstAfter })
    await enterVr(page)
    await aim(page, 'right', AT_CHAIR)
    await frames(page)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)

    // Two flicks: chair to table, then table to sofa while the first is still unanswered.
    for (const push of [-1, 0, -1, 0]) {
      await tiltStick(page, 'right', push)
      await frames(page)
    }
    await expect.poll(async () => (await markers(page))[0].label).toBe('sofa')
    await expect.poll(() => captured.length).toBe(1)
    refuse()
    await expect.poll(() => captured.length).toBe(2)
    await expect.poll(async () => (await card(page)).status).toBe('Renamed to sofa.')
    expect((await markers(page))[0].label, 'the refused change does not take the saved one with it').toBe('sofa')
  })

  test('a link that names no world opens where the newest scan is', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await page.route('**/project-locations*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { projectId: 'proj-old', scanCount: 3, capturedAt: '2026-10-01T00:00:00.000Z' },
        { projectId: 'proj-kitchen', scanCount: 1, capturedAt: '2026-11-20T00:00:00.000Z' },
        { projectId: 'proj-empty', scanCount: 0, capturedAt: null },
      ]),
    }))
    const reads: string[] = []
    await page.route('**/projects/*/world*', (route) => {
      reads.push(new URL(route.request().url()).pathname)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...worldFixture(), name: 'Kitchen', shareSlug: 'project-proj-kitchen' }) })
    })

    await page.goto('/xr-world.html?mock=webxr')
    await expect(page.locator('#world-name')).toHaveText('Kitchen', { timeout: 30_000 })
    expect(reads).toEqual(['/projects/proj-kitchen/world'])

    // What is edited there is saved there.
    await expect(page.locator('#enter-vr')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#enter-vr').click()
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'vr', { timeout: 20_000 })
    await aim(page, 'right', AT_CHAIR)
    await frames(page)
    await trigger(page, 'right', 1)
    await trigger(page, 'right', 0)
    await tiltStick(page, 'right', -1)
    await expect.poll(() => captured.length).toBe(1)
    expect(new URL(captured[0].url).pathname).toBe('/worlds/project-proj-kitchen/patches')
  })

  test('the page offers the flat editor on the same world and link', async ({ page }) => {
    await mockWorldApi(page)
    await page.goto(`/xr-world.html?world=${SLUG}&token=${TOKEN}&mock=webxr`)
    await expect(page.locator('#flat-editor')).toHaveAttribute('href', `/viewer.html?world=${SLUG}&token=${TOKEN}`)
    await expect(page.locator('[data-icon] svg').first()).toBeAttached()
    await expect(page.locator('#ask-ai')).toHaveAttribute('href', `/agents.html?world=${SLUG}`)
  })

  test('a save someone else changed first is not written over: their change is reloaded and drawn', async ({ page }) => {
    const captured = await mockWorldApi(page, { renamedElsewhere: true })
    await enterVr(page)

    await aim(page, 'right', [0, 1.2, -0.5])
    await pressButton(page, 'right', 'trigger', 1)
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'thing-chair')
    await pressButton(page, 'right', 'trigger', 0)

    // chair -> table, made on the world the page read (revision 0); the chair was renamed "desk" since.
    await tiltStick(page, 'right', -1)
    await expect.poll(() => captured.length).toBe(1)
    await tiltStick(page, 'right', 0)
    expect(captured[0].body).toMatchObject({ targetId: 'thing-chair', label: 'table', baseRevision: 0 })
    await expect(page.locator('#xr-status')).toContainText('changed elsewhere, reloaded')
    await expect(page.locator('#xr-status')).toContainText('Someone else renamed it to “desk” first.')
    await expect(page.locator('#xr-status')).toHaveAttribute('data-tone', 'error')

    // The marker shows "desk" now, so the next step is desk -> other, the next of its group, made on the world the 409 answered with.
    await tiltStick(page, 'right', -1)
    await expect.poll(() => captured.length).toBe(2)
    await tiltStick(page, 'right', 0)
    expect(captured[1].body).toEqual({
      scope: 'thing',
      scanId: 'scan-a',
      targetId: 'thing-chair',
      originTargetId: 'scan-a/thing-chair-node',
      label: 'other',
      baseRevision: 1,
    })
    await expect(page.locator('#xr-status')).toHaveText('Renamed to other.')
  })

  test('without an immersive-vr session the page says so and stays read-only', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await page.goto(`/xr-world.html?world=${SLUG}`)
    await expect(page.locator('#world-name')).toHaveText('Headset fixture', { timeout: 30_000 })
    await expect(page.locator('#xr-status')).toContainText('open this page in a headset’s browser', { timeout: 30_000 })
    await expect(page.locator('#xr-status')).toHaveAttribute('data-tone', 'error')
    await expect(page.locator('#enter-vr')).toBeDisabled()
    await expect(page.locator('#xr-fit')).toBeVisible()
    await expect(page.locator('#xr-marks')).toBeHidden()
    expect(captured).toEqual([])
  })
})

// ─── A person's edits, over two walks ───────────────────────────────────────

/** Where each thing stands in the Place frame. Both walks saw all three. */
const STANDS = { chair: [0, 1.2, -1.5], dog: [-1.5, 1.2, -1.5], lamp: [1.5, 1.4, -1.5] } as const
type Item = keyof typeof STANDS
/** Walk B's frame sits 5 m south of the Place's. */
const WALKS = [
  { scanId: 'scan-a', capturedAt: '2026-11-01T10:00:00.000Z', south: 0 },
  { scanId: 'scan-b', capturedAt: '2026-11-02T10:00:00.000Z', south: 5 },
] as const
const lodOf = (scanId: string, item: Item): string => `${scanId}:${item}_001:lod`

/** A scan's GLB with one box-named node per thing, at its place in that walk's frame. */
function walkGlb(south: number): Buffer {
  const positions = Buffer.from(new Float32Array([-0.1, -0.1, 0, 0.1, -0.1, 0, 0, 0.1, 0]).buffer)
  const items = Object.keys(STANDS) as Item[]
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: items.map((_, index) => index) }],
    nodes: items.map((item) => ({
      name: `${item}_001`, mesh: 0, translation: [STANDS[item][0], STANDS[item][1], STANDS[item][2] - south],
      extras: { label: item, objectId: `${item}_001` },
    })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.1, -0.1, 0], max: [0.1, 0.1, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }],
    buffers: [{ byteLength: positions.length }],
  }))
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + positions.length, 8)
  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(json.length, 0)
  jsonHeader.write('JSON', 4)
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(positions.length, 0)
  binHeader.write('BIN\0', 4)
  return Buffer.concat([header, jsonHeader, json, binHeader, positions])
}

/** The desktop editor's edits on each walk's own boxes, and a headset name that was later cleared. */
function editedWorld(): Record<string, unknown> {
  const base = worldFixture()
  const [scanA] = base['scans'] as Array<Record<string, unknown>>
  const [thingA] = base['things'] as Array<Record<string, unknown>>
  const [observationA] = base['thingObservations'] as Array<Record<string, unknown>>
  const items = Object.keys(STANDS) as Item[]
  const at = (item: Item) => ({ x: STANDS[item][0], y: STANDS[item][1], z: STANDS[item][2] })
  const onWalk = (scanId: string, item: Item, fields: Record<string, unknown>, n: number) =>
    ({ patchId: `patch-${n}`, worldId: 'world-headset', scope: 'object', scanId, targetId: lodOf(scanId, item), createdAt: `2026-11-03T09:00:0${n}.000Z`, ...fields })
  const onThing = (item: Item, fields: Record<string, unknown>, n: number) =>
    ({ patchId: `patch-${n}`, worldId: 'world-headset', scope: 'thing', scanId: 'scan-b', targetId: `thing-${item}`, originTargetId: lodOf('scan-b', item), createdAt: `2026-11-03T09:00:0${n}.000Z`, ...fields })
  return {
    ...base,
    scans: WALKS.map(({ scanId, capturedAt, south }) => ({ ...scanA, scanId, filename: `${scanId}.glb`, glbUrl: `/scans/${scanId}.glb`, name: scanId, capturedAt, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, south, 1] })),
    things: items.map((item) => ({ ...thingA, thingId: `thing-${item}`, canonicalLabel: item, position: at(item), representativeTargetId: lodOf('scan-a', item), firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-b', observationIds: [`obs-${item}-a`, `obs-${item}-b`] })),
    // The later walk's sightings are filed first: only the capture times order them.
    thingObservations: [...WALKS].reverse().flatMap(({ scanId, capturedAt }) => items.map((item) => ({
      ...observationA, observationId: `obs-${item}-${scanId.slice(-1)}`, thingId: `thing-${item}`, scanId, targetId: lodOf(scanId, item), label: item, canonicalLabel: item, worldPos: at(item), observedAt: capturedAt,
    }))),
    editPatches: [
      onWalk('scan-a', 'chair', { label: 'Reading chair' }, 1),
      onWalk('scan-b', 'chair', { visible: false }, 2),
      onWalk('scan-a', 'dog', { visible: false }, 3),
      onWalk('scan-b', 'dog', { visible: false }, 4),
      onThing('lamp', { label: 'Throne' }, 5),
      onThing('lamp', { label: null }, 6),
      onWalk('scan-a', 'lamp', { transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.8, 1.4, -1.5, 1], scanPosition: { x: 0.8, y: 1.4, z: -1.5 } } }, 7),
    ],
  }
}

interface XrWorldHook {
  markers: () => Array<{ thingId: string; label: string; position: { x: number; y: number; z: number }; scanId: string; originTargetId: string | null }>
  boxes: () => Array<{ scan: string; objectId: string; visible: boolean; at: [number, number, number] }>
}

test.describe('headset world editor after two walks', () => {
  test.setTimeout(90_000)

  test('markers and boxes show what a person set on either walk, and nothing they deleted', async ({ page }) => {
    await mockWorldApi(page, { world: editedWorld })
    for (const { scanId, south } of WALKS) {
      const glb = walkGlb(south)
      await page.route(new RegExp(`/scans/${scanId}\\.glb(\\?.*)?$`), (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb }))
    }
    await page.goto(`/xr-world.html?world=${SLUG}&token=${TOKEN}&mock=webxr`)
    await expect(page.locator('#xr-status')).toContainText('2 things here', { timeout: 30_000 })

    const hook = <K extends keyof XrWorldHook>(name: K) => page.evaluate((key) =>
      (window as unknown as { __xrWorldTest: XrWorldHook }).__xrWorldTest[key](), name) as Promise<ReturnType<XrWorldHook[K]>>
    expect(await hook('markers')).toEqual([
      { thingId: 'thing-chair', label: 'Reading chair', position: { x: 0, y: 1.2, z: -1.5 }, scanId: 'scan-a', originTargetId: lodOf('scan-a', 'chair') },
      { thingId: 'thing-lamp', label: 'lamp', position: { x: 0.8, y: 1.4, z: -1.5 }, scanId: 'scan-b', originTargetId: lodOf('scan-b', 'lamp') },
    ])
    const boxes = await hook('boxes')
    expect(boxes.map((box) => [box.scan, box.objectId, box.visible])).toEqual([
      ['scan-a', 'chair_001', true], ['scan-a', 'dog_001', false], ['scan-a', 'lamp_001', true],
      ['scan-b', 'chair_001', false], ['scan-b', 'dog_001', false], ['scan-b', 'lamp_001', true],
    ])
    // The lamp was moved in the first walk: it stands there in both.
    for (const box of boxes.filter((entry) => entry.objectId === 'lamp_001')) {
      box.at.forEach((value, axis) => expect(value, box.scan).toBeCloseTo([0.8, 1.4, -1.5][axis]!, 5))
    }
  })
})
