/**
 * Headset world editor on the emulated Meta Quest 3 (iwer, injected through ?mock=webxr).
 *
 * Drives xr-world.html through an immersive-vr session: a controller ray picks a marker, the
 * thumbstick relabels it, and grip plus motion moves it. Each change is asserted as the body the
 * page POSTs to /worlds/:slug/patches, the endpoint the desktop editor writes to. The world API is
 * mocked with page.route; no Scan server is needed.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 CHROMIUM_EXECUTABLE_PATH=/snap/bin/chromium \
 *     npx playwright test --project=chromium-mock mock-xr-world
 */
import { test, expect, type Page } from '@playwright/test'

const SLUG = 'headset-fixture'
const TOKEN = 'headset-test-token'

type Hand = 'left' | 'right'
type Vector = readonly [number, number, number]

interface CapturedPatch {
  url: string
  authorization: string | null
  body: Record<string, unknown>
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

/**
 * Mocks the world API the page reads and writes. The POST answers like the server does: the saved
 * patch plus the world. With `refuseSaves`, every POST is refused, to test the revert path. With
 * `renamedElsewhere`, another editor renamed the chair after the page read the world: the first POST
 * is refused 409 with that patch as the conflict and the world as it is now, as the patches route
 * answers (TAM-7), and later POSTs are saved into that world.
 */
/** The URLs of the scan requests the page made: its optimization-manifest and GLB fetches. */
const scanRequests = new WeakMap<Page, string[]>()

async function mockWorldApi(page: Page, options: { refuseSaves?: boolean; renamedElsewhere?: boolean; world?: () => Record<string, unknown> } = {}): Promise<CapturedPatch[]> {
  const worldOf = options.world ?? worldFixture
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
      captured.push({ url: request.url(), authorization: request.headers()['authorization'] ?? null, body })
      if (options.refuseSaves) {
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
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          patch: { ...body, patchId: `patch-${captured.length}`, worldId: 'world-headset', createdAt: new Date().toISOString() },
          world: options.renamedElsewhere ? renamedWorldFixture() : worldOf(),
        }),
      })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(worldOf()) })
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
    await expect(page.locator('#xr-status')).toHaveText('Saved label other.')
  })

  test('without an immersive-vr session the page says so and stays read-only', async ({ page }) => {
    const captured = await mockWorldApi(page)
    await page.goto(`/xr-world.html?world=${SLUG}`)
    await expect(page.locator('#world-name')).toHaveText('Headset fixture', { timeout: 30_000 })
    await expect(page.locator('#xr-status')).toContainText(/WebXR is not available|cannot start an immersive VR session/)
    await expect(page.locator('#xr-status')).toHaveAttribute('data-tone', 'error')
    await expect(page.locator('#enter-vr')).toBeDisabled()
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
    await expect(page.locator('#xr-status')).toContainText('2 things in "Headset fixture"', { timeout: 30_000 })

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
