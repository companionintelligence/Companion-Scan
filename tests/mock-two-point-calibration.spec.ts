/**
 * Two-point ground calibration flow (wave 09 ticket 0004), driven headlessly
 * against the scripted XR8 mock — no device, camera or SLAM binary.
 *
 * What this covers that the unit tests cannot: the staged flow is a DOM state
 * machine. `tests/unit/server/anchor_calibration.test.ts` proves the frame math
 * (origin, forward axis, yaw-invariance, rigidity); only a real document can
 * prove the stages are ordered, that a tap reaches the canvas listener beneath
 * the overlay, and that the overlay always unmounts.
 *
 * Note on assertions: `#status-text` is the live scanner status and is
 * overwritten within a second or two by the pose loop, so it is never asserted
 * here. Committed state is checked where it is durable — the Place's
 * `spatialFrame` over the API.
 *
 * Since wave 29 (docs/factory/29-footprint-redesign/0010) the card speaks in marks: a first calibration opens on the offer
 * and is left as marks 1 and 2 (marks mode). A Place with a stored pair finds them (find mode). The stages are the same.
 * The card says which one it is on in `data-stage`, which these tests wait on: the words no longer name it.
 *
 * Run: npx playwright test --project=chromium-mock mock-two-point-calibration
 */
import { test, expect, type Page, type APIRequestContext, type Locator } from '@playwright/test'
import { GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { addressLookupHost } from '../src/geo/geocode-consent'
import type { Project, ProjectSpatialFrame } from '../src/world/types'
import {
  MARKS_COPY,
  bothSet,
  findMark,
  lastFound,
  markDefaultName,
  markFound,
  markSelected,
  markSet,
  tooClose,
} from '../src/ui/fp/marks-copy'
import { placementDisturbedText } from '../src/ar/tracking-quality'
import { ONE_POINT_LABEL } from '../src/ar/one-point-offer'
import { CHECK_SKIPPED_RETURN, REVIEW_MISMATCH_STATUS } from '../src/ar/constellation-copy'
import { WRONG_PLACE_LABEL } from '../src/ar/return-visit-copy'

/**
 * The `'two-point-ground'` member of the frame union.
 *
 * Assertions below read `pointLabels`, `referencePhotos` and `separationM`,
 * none of which exist on the `'ground-tap-compass'` member — so they have to
 * narrow first, exactly as production code does. Deriving the type from the
 * union rather than restating its fields is what makes a schema change show up
 * here as a compile error instead of a silently-passing test.
 */
type TwoPointFrame = Extract<ProjectSpatialFrame, { method: 'two-point-ground' }>

const CALIB = '#project-calibration'
const LAT = 35.00466
const LNG = -116.00159

/**
 * The row the calibration taps land on, as a share of the canvas height.
 *
 * The mock puts a tap on the floor only below 0.833 of the height. At 1280 x 720, leaving marks puts Cancel's well over the
 * bottom 80 px (from 640 px, 0.889) and the card that asks for a mark's name 92 px above the bottom (it ends at 628 px,
 * 0.872), both the whole width of the screen. 0.88 (634 px) is on the floor and clear of both. A later room's card is at
 * the top. On this row it has the camera's floor map (to 628 px) above it and its well (from 640 px) below.
 */
const ROW = 0.88
/**
 * Where the calibration taps land, as a share of the canvas width, along ROW.
 *
 * The mock maps screen x to world x as `(x - 0.5) * 4.0` and puts the floor about 2.3 m ahead of a camera 1.5 m up, so a
 * tap is farther from the camera the farther it is from the middle, and the tap sampler reads no spot beyond
 * `TAP_RANGE_MAX_M` (3 m, src/ar/tap-sampling.ts): on ROW that is x from 0.22 to 0.78. 0.28 and 0.72 are 2.92 m away and
 * 1.76 m apart. The short pair is 0.40 m apart, which is more than ANCHOR_RADIUS_M (the second tap places a marker and
 * does not select the first) and under the 1.0 m minimum.
 */
const TAP_A = 0.28
const TAP_B = 0.72
/**
 * The row the spots past 3 m are tapped on, at x 0.10 and 0.86: ROW, where they are 3.21 m and 3.13 m from the frozen camera. At
 * 1280 x 720 the camera's floor map ends at 628 px on the left and its Things button starts at 652 px. Leaving marks, Cancel's
 * well starts at 640 px. A tap at 0.888 (639 px) already lands on it.
 */
const FAR_ROW = ROW
const SHORT_A = 0.24
const SHORT_B = 0.34

test.beforeEach(async ({ context }) => {
  await context.addInitScript((key) => {
    window.localStorage.setItem(key, '1')
  }, ONBOARDING_KEY)
  // A server with an address lookup (OPENCAGE_API_KEY) has the page ask once about it (src/geo/geocode-consent.ts). The
  // fix set below would put that question on screen. This device has answered no: the card stays down.
  await context.addInitScript(([key, answer]) => {
    window.localStorage.setItem(key, answer)
  }, [GEOCODE_CONSENT_KEY, JSON.stringify({ host: addressLookupHost({ provider: 'opencage', via: 'direct' }), allowed: false })] as const)
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation({ latitude: LAT, longitude: LNG })
})

/**
 * A disposable Place, created per test that commits a frame.
 *
 * Committing writes `spatialFrame` back to the Place, so reusing a shared
 * fixture would leave a stored two-point reference behind and the *next* run
 * would be measured against it — landing in the mismatch stage whenever the
 * mock's pose drift moved the separation past tolerance. A fresh Place keeps
 * each run a genuine first calibration.
 */
async function createPlace(request: APIRequestContext, label: string): Promise<{ id: string; name: string }> {
  const name = `zz-calib-${label}-${Date.now()}`
  const res = await request.post('/projects', {
    data: { name, placeType: 'room', geoPose: { lat: LAT, lng: LNG, altitudeM: null, bearing: null, accuracyM: 5 } },
  })
  expect(res.ok(), `POST /projects failed: ${res.status()}`).toBeTruthy()
  const body = await res.json()
  return { id: body.project?.projectId ?? body.projectId, name }
}

async function deletePlace(request: APIRequestContext, id: string | null): Promise<void> {
  if (id) await request.delete(`/projects/${id}`).catch(() => {})
}

/**
 * Boot the mock AR session with `place` selected, so calibration runs. With no place there is no `selectedProject`,
 * and calibration is skipped entirely. The place is chosen by the link (`?project=`), as the editor's links choose it;
 * Scan a room then starts the walk in it with no sheet first (docs/factory/29-footprint-redesign/0004).
 */
async function startArWithPlace(page: Page, place: { id: string; name: string }, query = ''): Promise<void> {
  await page.goto(`/?mock=xr8&project=${encodeURIComponent(place.id)}${query}`)
  await page.locator('#start-ar-btn').waitFor({ state: 'attached', timeout: 30_000 })
  await page.waitForFunction(
    () => !(document.getElementById('start-ar-btn') as HTMLButtonElement | null)?.disabled,
    null,
    { timeout: 30_000 },
  )
  // Home names the place once the page has read it; a walk started before then would not be in it.
  await expect(page.locator('#home-place-name')).toHaveText(place.name, { timeout: 60_000 })
  await page.click('#start-ar-btn')
  await page.locator(CALIB).waitFor({ state: 'attached', timeout: 30_000 })
}

/**
 * Leave marks, when the card is on the offer: a first calibration (a Place with no frame) asks first (A16). Nothing is
 * placed until it is answered. A Place with a stored pair has no offer: its card finds the marks.
 */
async function leaveMarksIfOffered(page: Page): Promise<void> {
  const card = page.locator(CALIB)
  await expect(card).toHaveAttribute('data-mode', /^(offer|marks|find)$/)
  if (await card.getAttribute('data-mode') !== 'offer') return
  await page.locator('#project-calibration-leave').click()
  await expect(card).toHaveAttribute('data-mode', 'marks')
}

/**
 * Advance past the environment-scan gate. Prefers a genuine ground lock, and
 * falls back to the explicit override the flow offers once the floor wait
 * expires (the mock's synthetic point cloud is not guaranteed to settle one).
 */
async function reachLandmarkStage(page: Page): Promise<void> {
  await leaveMarksIfOffered(page)
  const card = page.locator(CALIB)
  await expect(async () => {
    const stage = await card.getAttribute('data-stage')
    if (stage === 'landmark') return
    const override = page.locator('#project-calibration-skip-ground')
    if (await override.isVisible().catch(() => false)) await override.click()
    throw new Error(`still on the ${stage} stage`)
  }).toPass({ timeout: 60_000 })
  await holdStill(page)
}

/** Where the card says what a tap came to: on the plate while marks are left, on the card's status line when they are found. */
async function tapAnswer(page: Page): Promise<Locator> {
  const leaving = await page.locator(CALIB).getAttribute('data-mode') === 'marks'
  return page.locator(leaving ? '#project-calibration-title' : '#project-calibration-status')
}

/**
 * Freeze the mock's scripted camera. A person holds the phone still while a tap is read, which is a burst of hits over
 * about half a second (src/ar/calibration-taps.ts); the mock's camera glides at up to 0.5 m/s, which the sampler reads
 * as a hand that moved and refuses. Frozen, every frame of the burst is the same, and the separation of two taps is a
 * pure function of the two coordinates.
 */
async function holdStill(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as Record<string, { freezeAt(n: number): number }>)['XR8'].freezeAt(300))
}

/**
 * Freeze the mock's pose, and let the provider read it before anything is tapped.
 *
 * The provider takes its pose from the last frame, which arrives up to a frame (33 ms) after `freezeAt()`. A tap made
 * inside that window reads the pose the mock had before the freeze, and the photo taken for it later comes from the
 * frozen pose, which the calibration then reads as a phone that has moved (WP-07): it projects the marker through the
 * lens, and this mock's hit points are not on the rays its lens casts. Waiting three frames makes a frozen mock the
 * phone that has not moved, which is what these tests mean by it.
 */
async function freezeMock(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as Record<string, { freezeAt(n: number): number }>)['XR8'].freezeAt(300))
  await page.waitForTimeout(100)
}

/**
 * Tap the AR canvas at normalised coordinates, as a real placement tap would.
 *
 * Two constraints on every coordinate passed here, both learned the hard way:
 *
 * 1. **Stay clear of the calibration card and Cancel's well.** Leaving marks,
 *    both span the width of the screen at its foot (see ROW); finding them, the
 *    card is at the top. Both take pointer events, by design. A tap there hits
 *    them instead of the canvas and silently places nothing.
 * 2. **Keep intentional pairs more than ANCHOR_RADIUS_M (0.35 m) apart.** The
 *    mock maps screen x to world x as `(x - 0.5) * 4.0`, so Δx of 0.0875 is
 *    ~0.35 m. Closer than that and the second tap *selects* the first marker
 *    instead of placing a new one — which is the intended tap-near behaviour,
 *    not a failure.
 */
async function tapCanvas(page: Page, nx: number, ny: number): Promise<void> {
  const box = await page.locator('canvas').first().boundingBox()
  if (!box) throw new Error('no AR canvas')
  const x = box.x + box.width * nx
  const y = box.y + box.height * ny
  // A tap that lands on the camera's HUD or the card places nothing, and the test would only time out on the card's words.
  const under = await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!)
    return el instanceof HTMLCanvasElement ? null : el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}` : 'nothing'
  }, [x, y])
  if (under) throw new Error(`the tap at (${nx}, ${ny}) lands on ${under}, not the camera`)
  await page.mouse.click(x, y)
  await page.waitForTimeout(800)
}

/** Names of every object in the mock's live AR scene. */
async function sceneObjectNames(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const xr8 = (window as unknown as Record<string, { Threejs?: { xrScene?: () => { scene?: unknown } } }>)['XR8']
    const scene = xr8?.Threejs?.xrScene?.()?.scene as { traverse?: (cb: (o: { name?: string }) => void) => void } | undefined
    if (!scene?.traverse) return []
    const names: string[] = []
    scene.traverse((o) => { if (o.name) names.push(o.name) })
    return names
  })
}

/** What the mock's live AR scene holds under a name: where each object is, and how far out its vertices reach round it (a ring's radius). */
interface SceneMark {
  name: string
  x: number
  y: number
  z: number
  radius: number
}

async function sceneMarks(page: Page, name: string): Promise<SceneMark[]> {
  return page.evaluate((wanted) => {
    interface Node {
      name?: string
      position: { x: number; y: number; z: number }
      geometry?: { attributes?: { position?: { count: number; getX(i: number): number; getZ(i: number): number } } }
    }
    const xr8 = (window as unknown as Record<string, { Threejs?: { xrScene?: () => { scene?: unknown } } }>)['XR8']
    const scene = xr8?.Threejs?.xrScene?.()?.scene as { traverse?: (cb: (o: Node) => void) => void } | undefined
    const found: SceneMark[] = []
    scene?.traverse?.((o) => {
      if (o.name !== wanted) return
      const vertices = o.geometry?.attributes?.position
      let radius = 0
      for (let i = 0; vertices && i < vertices.count; i++) radius = Math.max(radius, Math.hypot(vertices.getX(i), vertices.getZ(i)))
      found.push({ name: wanted, x: o.position.x, y: o.position.y, z: o.position.z, radius })
    })
    return found
  }, name)
}

/**
 * Give a Place a stored two-point frame over the API, as though it had been
 * calibrated on some other device.
 *
 * `toleranceM` is part of the record (the server refuses a two-point frame without one) and nothing else: the commit does
 * not read it. A visit's pair is compared with the stored `separationM` inside `twoPointToleranceM`, the commit's own
 * 0.17 m (src/ar/calibration-commit.ts), so a test that commits against a stored frame has to store the separation its
 * own taps make, or it lands on the mismatch screen whatever tolerance the record states. A test that only reads the
 * reference panel never commits, and may store any separation.
 */
async function storeFrame(
  request: APIRequestContext,
  id: string,
  frame: Record<string, unknown>,
): Promise<void> {
  const current = await (await request.get(`/projects/${id}`)).json()
  const res = await request.put(`/projects/${id}`, {
    data: {
      ...current,
      spatialFrame: {
        version: 1,
        createdAt: new Date().toISOString(),
        method: 'two-point-ground',
        landmark: { x: 0, y: 0, z: 0 },
        anchorBearingDeg: null,
        ...frame,
      },
    },
  })
  expect(res.ok(), `PUT /projects/${id} failed: ${res.status()}`).toBeTruthy()
}

/** A 1x1 white JPEG — a real image without shipping a fixture file. */
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////' +
  '////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAAB' +
  'AAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8AH//Z',
  'base64',
)

/** Upload one reference photo directly, standing in for another device's capture. */
async function uploadPhoto(
  request: APIRequestContext,
  id: string,
  role: 'landmark' | 'headingMarker',
  tapPoint: { x: number; y: number },
): Promise<string> {
  const res = await request.post(`/projects/${id}/reference-photos`, {
    multipart: {
      image: { name: 'ref.jpg', mimeType: 'image/jpeg', buffer: TINY_JPEG },
      meta: JSON.stringify({
        role,
        tapPoint,
        pose: { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        capturedAt: new Date().toISOString(),
      }),
    },
  })
  expect(res.ok(), `POST reference-photo ${role} failed: ${res.status()}`).toBeTruthy()
  return (await res.json()).url as string
}

/** The Place record as the server currently holds it, or undefined if it is gone. */
async function readPlace(request: APIRequestContext, id: string): Promise<Project | undefined> {
  const after = await (await request.get('/projects')).json() as Project[] | { projects: Project[] }
  const projects = Array.isArray(after) ? after : after.projects
  return projects.find((p) => p.projectId === id)
}

/**
 * The Place's stored two-point frame, or undefined when it has none — either
 * because nothing was committed or because it landed on the one-point tier.
 * Both are real outcomes a caller must distinguish, so neither is asserted here.
 */
function twoPointFrame(place: Project | undefined): TwoPointFrame | undefined {
  const frame = place?.spatialFrame
  return frame?.method === 'two-point-ground' ? frame : undefined
}

/**
 * Freeze the mock's pose, then place both markers at fixed screen coords.
 *
 * Frozen, the mock's screen-x → world-x map is exact and the separation is a
 * pure function of the two coordinates — which is what lets a second visit
 * reproduce the first one's `separationM` and actually reach the verified path.
 */
async function placeBothMarkers(page: Page, labels?: { a?: string; b?: string }): Promise<void> {
  await freezeMock(page)
  const leaving = await page.locator(CALIB).getAttribute('data-mode') === 'marks'
  await tapCanvas(page, TAP_A, ROW)
  if (leaving) {
    await expect(page.locator('#project-calibration-confirm')).toBeVisible()
    if (labels?.a) await page.locator('#project-calibration-label-input').fill(labels.a)
    await page.locator('#project-calibration-confirm').click()
  }
  // Both ways the card is on mark 2 now. A later room goes there from the tap (A25).
  await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'heading')
  await tapCanvas(page, TAP_B, ROW)
  if (leaving) {
    // Leaving marks, mark 2 is named and has its own Next, which reads the name: the field is filled before it is pressed. The
    // done card follows, with Start the walk and Add a third mark: nothing opens a check step by itself.
    const named = page.locator('#project-calibration-named')
    await expect(named).toBeVisible()
    if (labels?.b) await page.locator('#project-calibration-label-input').fill(labels.b)
    await named.click()
  } else if (labels?.b) {
    throw new Error('a Place that has marks finds them by their stored names: point B is not named again')
  }
  if (leaving) {
    const commit = page.locator('#project-calibration-commit')
    await expect(commit).toBeEnabled()
    await commit.click()
  }
  // On a later room the tap on mark 2 lines the walk up, with nothing to press (A25).
  await expect(page.locator(CALIB)).toHaveCount(0)
}

test.describe('two-point calibration', () => {
  test.setTimeout(180_000)

  /** How far apart TAP_A and TAP_B land in the frozen mock: (0.72 - 0.28) * 4 m along x, and the same z. */
  const TAPPED_PAIR_M = 1.76

  /**
   * The row a phone's taps land on, at 375 x 667. Leaving marks, Cancel's well covers the bottom 80 px (from 587 px) and the card that
   * asks for a name ends 92 px above the bottom (575 px); finding them, the camera's footprint ends at 575 px and its well starts at
   * 587 px. 0.87 (580 px) is on the floor and between them. TAP_A and TAP_B are 2.93 m from the camera on it.
   */
  const PHONE_ROW = 0.87

  test('Leave marks opens on the ground stage and a tap cannot skip ahead of it', async ({ page, request }) => {
    const place = await createPlace(request, 'stages')
    try {
      await startArWithPlace(page, place)
      // A first calibration asks first (A16): Leave marks starts it.
      const card = page.locator(CALIB)
      await expect(card).toHaveAttribute('data-mode', 'offer')
      await page.locator('#project-calibration-leave').click()
      await expect(card).toHaveAttribute('data-mode', 'marks')

      // Stage order is the safety property: nothing may be placed against an
      // unestablished ground plane. While the floor is found the plate already
      // asks for mark 1. The card says nothing until it is found.
      await expect(card).toHaveAttribute('data-stage', 'ground')
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.mark1Line)
      await expect(page.locator('#project-calibration-status')).toBeHidden()

      // A tap during the ground stage must place nothing. Deliberately to the
      // left of the middle, so this exercises the stage guard and does not
      // pass because something over the camera swallowed the click.
      await tapCanvas(page, 0.25, ROW)
      await expect(card).toHaveAttribute('data-stage', 'ground')
      await expect(page.locator('#project-calibration-separation')).toBeHidden()
      await expect(page.locator('#project-calibration-confirm')).toBeHidden()
      await expect(page.locator('#project-calibration-label-field')).toBeHidden()
      await expect(page.locator('#project-calibration-status')).not.toHaveText(markSet(1))
      expect(await sceneMarks(page, 'calibration anchor'), 'no mark was placed').toHaveLength(0)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('skipping unmounts the overlay and lets scanning proceed uncalibrated', async ({ page, request }) => {
    const place = await createPlace(request, 'skip')
    try {
      await startArWithPlace(page, place)
      // A first calibration opens on the offer, where today's Continue uncalibrated is Not now.
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'offer')
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.notNow)
      await page.locator('#project-calibration-skip').click()

      await expect(page.locator(CALIB)).toHaveCount(0)
      // Scanning continues regardless — calibration is not a prerequisite.
      await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 20_000 })

      // Nothing was committed, so the Place keeps no frame.
      const after = await (await request.get('/projects')).json()
      const saved = (after.projects ?? after).find((p: { projectId: string }) => p.projectId === place.id)
      expect(saved?.spatialFrame ?? null).toBeNull()
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('places both markers, reports the separation, and persists a two-point frame', async ({ page, request }) => {
    const place = await createPlace(request, 'commit')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)

      // Freeze the mock's pose, as every test here that commits does. Its hit points are not on the rays a lens would
      // cast, so a camera that drifts between a tap and the photo leaves the marker out of the picture by the lens's
      // reckoning, and the commit then says so and waits for a second press (WP-07). A frozen pose is a phone that has not moved.
      await freezeMock(page)

      // Mark 1, the landmark. This tap has to reach the canvas listener
      // underneath the overlay; if the overlay swallowed it (the pointer-events
      // regression this wave fixed) nothing below would ever appear.
      await tapCanvas(page, TAP_A, ROW)
      await expect(page.locator('#project-calibration-status')).toHaveText(markSet(1))
      await expect(page.locator('#project-calibration-confirm')).toBeVisible()
      await expect(page.locator('#project-calibration-confirm')).toHaveText(MARKS_COPY.next)

      // A first visit may still continue with one point, and the button says what that costs (WP-02, D5).
      const onePoint = page.locator('#project-calibration-fallback')
      await expect(onePoint).toBeVisible()
      await expect(onePoint).toHaveText(ONE_POINT_LABEL)
      await expect(onePoint).toHaveText('Continue with one point (this scan will not line up with other scans)')

      await page.locator('#project-calibration-confirm').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'heading')
      // The walk the step asks for is the recommended one; the hard minimum is only what the commit enforces.
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.mark2Line)
      await expect(page.locator('#project-calibration-title')).toContainText(/walk 3 m or more/i)

      // Mark 2, the heading marker, far enough to clear MIN_POINT_SEPARATION_M.
      await tapCanvas(page, TAP_B, ROW)
      // Leaving marks, the plate says what the separation line would (0010) and the line itself is not drawn. It is still worked
      // out from the pair: the plate's too-close words and the commit's gate read it.
      const separation = page.locator('#project-calibration-separation')
      await expect(separation).toBeHidden()
      await expect(separation).toHaveAttribute('data-state', 'ok')
      await expect(separation).toContainText(/m apart/i)
      // What the walk is worth is said, and said to be an estimate (ADR 0005 rule 5: its 3 cm tap noise is assumed).
      await expect(separation).toContainText(/estimate: two scans would place a spot 5 m away up to about \d+\.\d cm apart \(95 of 100 times\)/i)

      // Mark 2 is named and has its own Next. Marks mode opens no check step by itself. The commit waits for that Next.
      await expect(page.locator('#project-calibration-status')).toHaveText(markSet(2))
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'review')
      await expect(page.locator('#project-calibration-commit')).toBeHidden()
      await expect(page.locator('#project-calibration-check')).toBeHidden()
      await page.locator('#project-calibration-named').click()

      // The done card: both marks set, Start the walk and a third mark offered but not asked for.
      await expect(page.locator('#project-calibration-status')).toHaveText(bothSet(place.name))
      await expect(page.locator('#project-calibration-check')).toHaveText(MARKS_COPY.addThird)
      const commit = page.locator('#project-calibration-commit')
      await expect(commit).toBeVisible()
      await expect(commit).toHaveText(MARKS_COPY.startWalk)
      await expect(commit).toBeEnabled()
      await commit.click()

      // Every exit path unmounts the overlay and tears down its decals.
      await expect(page.locator(CALIB)).toHaveCount(0)

      // The durable half: a changed frame is persisted through PUT /projects/:id.
      await expect(async () => {
        const after = await (await request.get('/projects')).json()
        const saved = (after.projects ?? after).find((p: { projectId: string }) => p.projectId === place.id)
        expect(saved?.spatialFrame?.method).toBe('two-point-ground')
        expect(saved?.spatialFrame?.separationM).toBeGreaterThanOrEqual(1.0)
        // Heading came from geometry, so the frame stands with or without a compass.
        expect(saved?.spatialFrame?.headingMarker?.z).toBeCloseTo(saved.spatialFrame.separationM, 5)
        expect(saved?.spatialFrame?.landmark).toEqual({ x: 0, y: 0, z: 0 })
      }).toPass({ timeout: 15_000 })
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a baseline shorter than the minimum cannot be committed', async ({ page, request }) => {
    const place = await createPlace(request, 'short')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)

      // Freeze the mock's pose first. Without this the camera keeps moving
      // between taps, and since the mock derives world x from
      // `pose.x + (screenX - 0.5) * 4`, the drift swamps the narrow window this
      // test needs — a separation above ANCHOR_RADIUS_M (so the second tap
      // places rather than selects) but below MIN_POINT_SEPARATION_M. Frozen,
      // the gap is exactly (Δx * 4) m.
      await freezeMock(page)

      await tapCanvas(page, SHORT_A, ROW)
      await expect(page.locator('#project-calibration-confirm')).toBeVisible()
      await page.locator('#project-calibration-confirm').click()
      // 0.4 m apart: beyond ANCHOR_RADIUS_M so this places a second marker
      // rather than selecting the first, yet still under the 1.0 m minimum the
      // commit gate demands.
      await tapCanvas(page, SHORT_B, ROW)

      // Leaving marks, the plate says how far mark 2 is from mark 1 and asks for a longer walk (A16b2), in place of the separation
      // line, which is worked out as before and not drawn.
      await expect(page.locator('#project-calibration-title')).toHaveText(tooClose(0.4))
      await expect(page.locator('#project-calibration-copy')).toHaveText(MARKS_COPY.tooCloseHint)
      const separation = page.locator('#project-calibration-separation')
      await expect(separation).toHaveAttribute('data-state', 'short')
      await expect(separation).toContainText(/need at least/i)
      // Mark 2 has no Next, so it cannot be named. Nor can the pair be committed: the button is neither shown nor enabled.
      await expect(page.locator('#project-calibration-named')).toBeHidden()
      await expect(page.locator('#project-calibration-commit')).toBeHidden()
      await expect(page.locator('#project-calibration-commit')).toBeDisabled()
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * Ticket 0007. `separationM` proves the two points were the right *distance*
   * apart, never that they were the *same two points* — and tapping the correct
   * pair in reverse order passes the check while rotating the frame exactly
   * 180°, reporting 'verified'. The photos and `pointLabels` asserted here are
   * the only mitigation; the residual cannot see the failure at all.
   */
  test('commits a reference photo and label for each marker, and keeps one origin decal in the scene', async ({ page, request }) => {
    const place = await createPlace(request, 'photos')
    // What the page sends: the photos' route is the server's, and a server built before ADR 0011 has none for a frame's photos, so
    // what this can say is where the page sends them and under what name, not what the server then serves.
    const posts: string[] = []
    page.on('request', (sent) => {
      if (sent.method() === 'POST') posts.push(new URL(sent.url()).pathname)
    })
    let frameId = ''
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await placeBothMarkers(page, { a: 'north door frame', b: 'radiator corner' })

      // One origin decal, not two rings: the crosshair sits on the landmark and
      // the arrow runs to the heading point, so the arrow is the baseline the user
      // drew. The floor it stands on is kept for the rest of the scan. The flow used
      // to take the grid down at commit and leave the origin floating.
      const names = await sceneObjectNames(page)
      expect(names).toContain('calibration origin')
      expect(names).toContain('origin crosshair')
      expect(names).toContain('origin heading arrow')
      expect(names).toContain('calibration floor plane')

      await expect(async () => {
        const frame = twoPointFrame(await readPlace(request, place.id))
        expect(frame, 'a two-point frame was persisted').toBeTruthy()

        // pointLabels existed in 0002's schema with nothing populating it.
        // Order is load-bearing: index 0 is the landmark, and that is the
        // order +Z is built from.
        expect(frame!.pointLabels).toEqual(['north door frame', 'radiator corner'])

        const photos = frame!.referencePhotos
        expect(photos, 'both photos, or neither').toBeTruthy()
        for (const role of ['landmark', 'headingMarker'] as const) {
          const photo = photos![role]
          // WP-08: a frame has an id, and its photos are kept with it: the record names the frame's own photo path (the heading
          // marker's is `heading` there), and a phone keeps the blob under the id, so that a copy kept for an earlier generation
          // is never found by the record of a later one.
          expect(typeof frame!.frameId, 'the calibration gave the frame an id').toBe('string')
          frameId = frame!.frameId!
          expect(photo.url).toBe(`/projects/${place.id}/frames/${frame!.frameId}/ref-${role === 'headingMarker' ? 'heading' : role}.jpg`)
          expect(photo.localKey).toBe(`${place.id}:${frame!.frameId}:${role}`)
          // The tap point is what turns a photo of a wall into a photo of a
          // *spot* on that wall.
          expect(photo.tapPoint.x).toBeGreaterThanOrEqual(0)
          expect(photo.tapPoint.x).toBeLessThanOrEqual(1)
          expect(photo.tapPoint.y).toBeGreaterThanOrEqual(0)
          expect(photo.tapPoint.y).toBeLessThanOrEqual(1)
          expect(photo.pose).toBeTruthy()
        }
      }).toPass({ timeout: 20_000 })

      // The photos are sent, after the frame is saved, to the route that keeps that frame's photos, and never to the Place's own
      // route, which the server closes once the frame has an id. (Whether the server then serves them is the server slice's to
      // test: tests/unit/node/wp-08c-frame-sync.test.ts holds the page to the rules it will hold it to.)
      await expect(async () => {
        const toFrame = posts.filter((path) => path === `/projects/${place.id}/frames/${frameId}/reference-photos`)
        expect(toFrame.length, 'a photo of each marker was sent to the frame\'s route').toBeGreaterThanOrEqual(2)
      }).toPass({ timeout: 20_000 })
      expect(posts, 'and none to the Place\'s own route').not.toContain(`/projects/${place.id}/reference-photos`)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a return visit shows each stage its own photo, and draws the stored origin once the separation matches', async ({ page, request }) => {
    const place = await createPlace(request, 'return')
    try {
      // Visit 1 — establishes the frame and both photos.
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await placeBothMarkers(page, { a: 'north door frame', b: 'radiator corner' })
      await expect(async () => {
        expect(twoPointFrame(await readPlace(request, place.id))?.referencePhotos).toBeTruthy()
      }).toPass({ timeout: 20_000 })

      // Visit 2: same Place, fresh session. A Place with marks has no offer: the card finds them (A25).
      await startArWithPlace(page, place)
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await reachLandmarkStage(page)

      const figure = page.locator('#project-calibration-reference-figure')
      const title = page.locator('#project-calibration-reference-title')
      const status = page.locator('#project-calibration-status')
      await expect(page.locator('#project-calibration-reference')).toBeVisible()
      // Which photo is which has to be unmistakable: order determines the
      // frame's rotation, so a swapped pair is a silent 180°. The card asks for mark 1 by its stored name, beside its photo; the
      // panel's own heading is not drawn in the card (A25) but still says which point's photo it holds.
      await expect(status).toHaveText(findMark(1, 'north door frame'))
      await expect(title).toContainText(/Point A/i)
      await expect(page.locator('#project-calibration-reference-label')).toContainText('north door frame')
      await expect(figure).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#project-calibration-reference-img')).toHaveJSProperty('complete', true)

      await freezeMock(page)
      await tapCanvas(page, TAP_A, ROW)
      // This Place already has a two-point frame, so the one-point tier is not offered: a scan taken with it
      // would sit in another frame, rotated by the baseline's bearing (WP-02, D5).
      // Stage 2 shows point B's photo, not point A's. It asks for mark 2 by its stored name.
      await expect(status).toHaveText(markFound(1, 'radiator corner'))
      await expect(page.locator('#project-calibration-fallback')).toBeHidden()
      await expect(title).toContainText(/Point B/i)
      await expect(page.locator('#project-calibration-reference-label')).toContainText('radiator corner')
      await expect(figure).toBeVisible({ timeout: 15_000 })
      // A return visit is never told to walk farther: a longer pair is more than the tolerance off the stored one, which is the
      // mismatch screen (WP-02, WP-07). The plate says only to find the marks.
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.findFirst)
      await expect(page.locator('#project-calibration-copy')).toBeHidden()
      await expect(status).not.toContainText(/walk/i)

      await tapCanvas(page, TAP_B, ROW)
      await expect(page.locator(CALIB)).toHaveCount(0)

      // Step 4 of the return-visit flow, and the only moment it is possible:
      // the stored points are project-space and tautological, so drawing them
      // needs the very transform calibration had not produced until now.
      const names = await sceneObjectNames(page)
      expect(names).toContain('calibration stored origin')
      expect(names).toContain('calibration origin')
      expect(names).toContain('origin heading arrow')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a Place calibrated on another device loads its photos from the server, crosshaired on the recorded tap', async ({ page, request }) => {
    const place = await createPlace(request, 'seconddevice')
    try {
      // No local IndexedDB copy exists for this Place in this browser, so the
      // panel can only work through the server — which is the entire reason a
      // server copy is kept at all.
      const tapPoint = { x: 0.42, y: 0.71 }
      const landmarkUrl = await uploadPhoto(request, place.id, 'landmark', tapPoint)
      const headingUrl = await uploadPhoto(request, place.id, 'headingMarker', { x: 0.6, y: 0.4 })
      const capturedAt = new Date().toISOString()
      await storeFrame(request, place.id, {
        headingMarker: { x: 0, y: 0, z: 3.04 },
        separationM: 3.04,
        // This test is about the panel and never commits. The commit would not read the record's tolerance in any case (see
        // storeFrame), so this is only a value the server accepts.
        toleranceM: 25,
        pointLabels: ['north door frame', 'radiator corner'],
        referencePhotos: {
          landmark: { url: landmarkUrl, localKey: `${place.id}:landmark`, tapPoint, pose: { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, capturedAt },
          headingMarker: { url: headingUrl, localKey: `${place.id}:headingMarker`, tapPoint: { x: 0.6, y: 0.4 }, pose: { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, capturedAt },
        },
      })

      await startArWithPlace(page, place)
      await reachLandmarkStage(page)

      const img = page.locator('#project-calibration-reference-img')
      await expect(page.locator('#project-calibration-reference-figure')).toBeVisible({ timeout: 15_000 })
      await expect(img).toHaveJSProperty('complete', true)

      // The crosshair sits at the recorded tap, in pixels, over the photo as
      // rendered — the last step between a correctly-stored tap and a mark the
      // user acts on. The code gives its place as --ar-cross-x and --ar-cross-y and
      // the stylesheet turns them into left and top, so it is read as drawn: an
      // inline `left` is no longer there to read, and one would be NaN.
      const placed = await page.evaluate(() => {
        const image = document.getElementById('project-calibration-reference-img') as HTMLImageElement
        const cross = document.getElementById('project-calibration-reference-crosshair') as HTMLElement
        const drawn = getComputedStyle(cross)
        return { width: image.clientWidth, height: image.clientHeight, left: parseFloat(drawn.left), top: parseFloat(drawn.top) }
      })
      expect(placed.width).toBeGreaterThan(0)
      expect(placed.left).toBeCloseTo(tapPoint.x * placed.width, 1)
      expect(placed.top).toBeCloseTo(tapPoint.y * placed.height, 1)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a frame with no photos explains itself, and calibration still completes', async ({ page, request }) => {
    const place = await createPlace(request, 'nophotos')
    try {
      // Every Place calibrated before this ticket is in exactly this state.
      //
      // The stored pair is the one placeBothMarkers taps below. This test commits, and a commit against a stored pair compares
      // the distance of the pair it taps with the stored `separationM`, inside its own tolerance and not the record's
      // (`toleranceM` here is only what the server requires: see storeFrame). A stored pair that is more than that tolerance
      // longer or shorter than the taps (this test stored 3.04 m, with a tolerance of 25 m, before the commit stopped reading
      // the record's) is the mismatch screen, and the card never closes.
      await storeFrame(request, place.id, {
        headingMarker: { x: 0, y: 0, z: TAPPED_PAIR_M },
        separationM: TAPPED_PAIR_M,
        toleranceM: 0.15,
      })

      await startArWithPlace(page, place)
      await reachLandmarkStage(page)

      // An empty panel would read as "there is nothing to match", which on a
      // Place whose photo merely failed to upload is a lie.
      await expect(page.locator('#project-calibration-reference')).toBeVisible()
      await expect(page.locator('#project-calibration-reference-figure')).toBeHidden()
      await expect(page.locator('#project-calibration-reference-note'))
        .toContainText(/before reference photos existed/i)

      // And the photo is never a gate: this still commits.
      await placeBothMarkers(page)
      expect(await sceneObjectNames(page)).toContain('calibration origin')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('going offline mid-calibration still commits, keeps the frame and the bytes locally, and records where the photos will be served from', async ({ page, context, request }) => {
    const place = await createPlace(request, 'offline')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)

      // Real browser-level offline, not a page route: `/projects` is a
      // queueable prefix in `public/sw.js`, so a write goes through the
      // service worker and page-level interception never sees it. Going
      // offline here exercises the path a user on a basement floor actually
      // takes. The frame is the page's own to keep (the worker is asked not to
      // queue it), so it fails at once and waits in IndexedDB; the photos wait
      // behind it, and are uploaded only once the server holds the frame.
      //
      // Offline starts only now: selecting the Place needs the network, the
      // calibration that follows does not.
      await context.setOffline(true)
      await placeBothMarkers(page, { a: 'north door frame', b: 'radiator corner' })

      // The photo is an aid, never a gate — the calibration itself completed.
      expect(await sceneObjectNames(page)).toContain('calibration origin')
      expect(await sceneObjectNames(page)).toContain('origin heading arrow')

      // The server is unreachable, so local storage is the only place the truth
      // can be checked — which is the point: this device keeps working.
      //
      // Read until it is all there. The card closes when the calibration is committed; the page then writes the frame,
      // stores each photo's bytes, and only then patches the frame with their records, one write after another. Reading
      // once, the moment the card is gone, races that last write (a busy machine loses it: the frame is there, with no
      // photo records yet), so this waits for what it is about to assert on.
      const readLocal = () => page.evaluate(async (projectId) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('ci-xr-projects')
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
        // The frame the server has not taken waits in `pendingFrame`, and not in the mirror of the Place: the mirror
        // holds only what the server has said.
        // Both stores use the same per-server key, even without sign-in.
        const key = '@' + JSON.stringify([location.origin, null, null]) + ':' + projectId
        const waiting = await new Promise<{ frame: ProjectSpatialFrame; photos?: string[] } | null>((resolve, reject) => {
          const req = db.transaction('pendingFrame', 'readonly').objectStore('pendingFrame').get(key)
          req.onsuccess = () => resolve((req.result ?? null) as { frame: ProjectSpatialFrame; photos?: string[] } | null)
          req.onerror = () => reject(req.error)
        })
        const photos = await new Promise<Array<{ role: string; blob: Blob }>>((resolve, reject) => {
          const req = db.transaction('referencePhotos', 'readonly')
            .objectStore('referencePhotos').index('byProject').getAll(key)
          req.onsuccess = () => resolve(req.result as Array<{ role: string; blob: Blob }>)
          req.onerror = () => reject(req.error)
        })
        db.close()
        return {
          frame: waiting?.frame ?? null,
          waitingForPhotos: waiting?.photos ?? [],
          photos: photos.map((p) => ({ role: p.role, bytes: p.blob?.size ?? 0 })).sort((a, b) => a.role.localeCompare(b.role)),
        }
      }, place.id)
      let local = await readLocal()
      await expect.poll(async () => {
        local = await readLocal()
        const written = local.frame?.method === 'two-point-ground' ? local.frame : undefined
        return JSON.stringify({ frame: !!written, photoRecords: !!written?.referencePhotos, photos: local.photos.map((p) => p.role) })
      }, { timeout: 20_000, message: 'the frame, with its photo records, and both photos are written to the phone' })
        .toBe(JSON.stringify({ frame: true, photoRecords: true, photos: ['headingMarker', 'landmark'] }))

      const frame = local.frame
      expect(frame?.method).toBe('two-point-ground')
      const twoPoint = frame?.method === 'two-point-ground' ? frame : undefined
      expect(twoPoint!.pointLabels).toEqual(['north door frame', 'radiator corner'])

      const records = twoPoint!.referencePhotos
      expect(records, 'the frame still carries both photo records').toBeTruthy()
      for (const role of ['landmark', 'headingMarker'] as const) {
        // The path is fixed by Place and role, so it is known before the photo is up. Until the page has uploaded
        // it the path answers 404, and the panel on another device says the photo could not be loaded: it does not
        // show an empty box. Nothing is uploaded while the frame is not saved, so no later calibration of another
        // phone can have its photos replaced by this one's.
        // A frame with an id (WP-08) keeps its photos with it, so the path is its own, and so is the key: the photos belong to this
        // generation of the reference.
        expect(typeof twoPoint!.frameId, 'the frame has an id').toBe('string')
        expect(records![role].url, `${role} url is the path it will be served from`).toBe(`/projects/${place.id}/frames/${twoPoint!.frameId}/ref-${role === 'headingMarker' ? 'heading' : role}.jpg`)
        expect(records![role].localKey).toBe(`${place.id}:${twoPoint!.frameId}:${role}`)
      }
      expect(local.waitingForPhotos, 'both photos wait for the frame to be saved').toEqual(['landmark', 'headingMarker'])

      // And the bytes really are here, which is what makes the aid work offline
      // for the person who took the photo.
      expect(local.photos.map((p) => p.role)).toEqual(['headingMarker', 'landmark'])
      for (const p of local.photos) expect(p.bytes, `${p.role} blob has bytes`).toBeGreaterThan(0)
    } finally {
      await context.setOffline(false)
      await deletePlace(request, place.id)
    }
  })

  test('renders when the provider scene only exists a few frames after start', async ({ page, request }) => {
    const place = await createPlace(request, 'scenedelay')
    try {
      // A device's timing. `provider.start()` resolves as soon as it has called
      // XR8.run(), and the Three.js scene is created in `onStart`, which the
      // documentation puts after the camera status changes
      // (https://8thwall.org/docs/api/engine/xr8/addcamerapipelinemodule), so
      // getScene() returns null for a short window — and calibration opens
      // inside it.
      //
      // Capturing that null once disabled every visual in the flow for the
      // whole session: no floor grid to sweep toward, no marker decals, no
      // committed anchors. Each draw site just returned early, so it failed
      // silently and looked like AR was broken. The mock used to fire onStart
      // synchronously inside run(), which made it strictly more forgiving than
      // the device and is why no test caught this.
      await startArWithPlace(page, place, '&mockSceneDelay=6')

      await expect(async () => {
        expect(await sceneObjectNames(page)).toContain('calibration floor plane')
      }).toPass({ timeout: 30_000 })

      // And the rest of the flow still works, not just the grid.
      await reachLandmarkStage(page)
      await placeBothMarkers(page)
      const names = await sceneObjectNames(page)
      expect(names).toContain('calibration origin')
      expect(names).toContain('origin heading arrow')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * WP-05b. A calibration tap is a burst of hits read as one measurement (src/ar/calibration-taps.ts), through the real
   * provider against the scripted mock: it adds a pipeline module for the burst and removes it again. `?tap=single` is
   * the one-hit arm that DX2 compares it with: it reads one hit, through the same gates, and runs no burst.
   */
  for (const arm of [
    { query: '', name: 'reads each tap as a burst of hits', bursts: 2 },
    { query: '&tap=single', name: 'reads one hit per tap with ?tap=single', bursts: 0 },
  ]) {
    test(`${arm.name}, and commits a two-point frame either way`, async ({ page, request }) => {
      const place = await createPlace(request, `tap${arm.bursts}`)
      try {
        await startArWithPlace(page, place, arm.query)
        await reachLandmarkStage(page)
        // Count the bursts the provider opens: each is a pipeline module named for it, added while the session runs.
        await page.evaluate(() => {
          const xr8 = (window as unknown as Record<string, { addCameraPipelineModule(mod: { name?: string }): void }>)['XR8']!
          const add = xr8.addCameraPipelineModule
          ;(window as unknown as Record<string, number>)['__tapBursts'] = 0
          xr8.addCameraPipelineModule = (mod) => {
            if (mod?.name?.startsWith('ci-tap-burst-')) (window as unknown as Record<string, number>)['__tapBursts']! += 1
            return add.call(xr8, mod)
          }
        })
        await placeBothMarkers(page)
        expect(await page.evaluate(() => (window as unknown as Record<string, number>)['__tapBursts'])).toBe(arm.bursts)

        await expect(async () => {
          const frame = twoPointFrame(await readPlace(request, place.id))
          expect(frame?.separationM).toBeGreaterThanOrEqual(1.0)
        }).toPass({ timeout: 15_000 })
      } finally {
        await deletePlace(request, place.id)
      }
    })
  }

  test('a spot too far away is refused with how far, tapping it again takes it and says so, and tapping the marker then selects it', async ({ page, request }) => {
    const place = await createPlace(request, 'toofar')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      const status = page.locator('#project-calibration-status')
      // Leaving marks, a tap turned away is said on the plate, where the person is looking, in place of the step's sentence.
      const plate = page.locator('#project-calibration-title')

      // x 0.10 on the far row is 3.2 m from the scripted camera: past the 3 m the sampler reads.
      await tapCanvas(page, 0.10, FAR_ROW)
      await expect(plate).toHaveText('That spot is 3.2 m away. Move closer and tap again. Or tap the same spot again to use it anyway.')
      await expect(page.locator('#project-calibration-confirm')).toBeHidden()

      // The same spot again is the person insisting: the hits land where the refused ones did, so the range limit is let
      // past, the landmark is placed, and the card says it was used anyway.
      await tapCanvas(page, 0.10, FAR_ROW)
      await expect(page.locator('#project-calibration-confirm')).toBeVisible()
      await expect(status).toHaveText(markSet(1))
      await expect(plate).toHaveText(MARKS_COPY.mark1Line)
      await expect(page.locator('#project-calibration-tapnote')).toHaveText(/^Used anyway: that spot is 3\.\d\d m away, over the 3 m limit\.$/)
      // And the ring that showed the wait is gone.
      await expect(page.locator('#project-calibration-hold')).toBeHidden()

      // The landmark is still 3.2 m away. Tapping it only selects it: one hit and no limit, so nothing is refused.
      await tapCanvas(page, 0.10, FAR_ROW)
      await expect(plate).toHaveText(markSelected(1))
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * WP-05b. The map moving under the markers between confirming the landmark and the commit. The scripted camera steps a
   * metre with tracking still NORMAL, which is what a relocalization looks like from inside the app (`XR8.jumpAt`, the
   * same hook mock-frame-epoch.spec.ts uses); the provider counts it as a frame shift.
   */
  test('a frame shift between the landmark and the commit sends the flow back to the landmark, and nothing is saved', async ({ page, request }) => {
    const place = await createPlace(request, 'shift')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      // Frozen, and read by the provider before the first tap (freezeMock): the only jump the flow then sees is the one below.
      await freezeMock(page)

      await tapCanvas(page, TAP_A, ROW)
      await page.locator('#project-calibration-confirm').click()
      await tapCanvas(page, TAP_B, ROW)
      // Start the walk is on the card only once mark 2 is named, at its own Next, so the shift below still comes after both
      // markers and before the commit.
      await page.locator('#project-calibration-named').click()
      const commit = page.locator('#project-calibration-commit')
      await expect(commit).toBeVisible()
      await expect(commit).toBeEnabled()

      await page.evaluate(() => (window as unknown as Record<string, { jumpAt(n: number): number }>)['XR8'].jumpAt(300))
      await page.waitForTimeout(500) // a few frames, for the provider to count it
      await commit.click()

      // Back to mark 1. The plate says why, in place of the step's sentence.
      await expect(page.locator('#project-calibration-title')).toHaveText(placementDisturbedText('pose-jump'))
      await expect(page.locator('#project-calibration-title')).toHaveText('Your phone lost its place for a moment. Tap mark 1 again.')
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'landmark')
      await expect(page.locator(CALIB)).toHaveCount(1)
      await expect(page.locator('#project-calibration-commit')).toBeHidden()
      expect(twoPointFrame(await readPlace(request, place.id)), 'nothing was saved for a pair placed in a frame that moved').toBeUndefined()

      // A pass made in the frame as it now is commits: it is watched from its own confirmation. Mark 2 is asked for by its Next
      // again: a mark taken away is named again.
      await tapCanvas(page, TAP_A, ROW)
      await page.locator('#project-calibration-confirm').click()
      await tapCanvas(page, TAP_B, ROW)
      await page.locator('#project-calibration-named').click()
      await expect(commit).toBeVisible()
      await expect(commit).toBeEnabled()
      await commit.click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(async () => {
        expect(twoPointFrame(await readPlace(request, place.id))?.separationM).toBeGreaterThanOrEqual(1.0)
      }).toPass({ timeout: 15_000 })
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('shows a floor-plane overlay and removes it on exit', async ({ page, request }) => {
    const place = await createPlace(request, 'grid')
    try {
      await startArWithPlace(page, place)

      // The overlay makes the app's floor estimate visible. It was invisible
      // before, which is how a capture reached the point of rejecting genuine
      // floor taps while its idea of the floor sat ~2 m off.
      await expect(async () => {
        expect(await sceneObjectNames(page)).toContain('calibration floor plane')
      }).toPass({ timeout: 30_000 })

      await page.locator('#project-calibration-skip').click()
      await expect(page.locator(CALIB)).toHaveCount(0)

      // Every exit path clears the placement group, the grid included.
      const after = await sceneObjectNames(page)
      expect(after).not.toContain('calibration floor plane')
      expect(after).not.toContain('calibration placement')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * WP-07. A return visit is finding the same two spots again. It is given what helps: words that name the spot, a ring
   * on the floor at the stored distance round the landmark, both stored photos when the pair does not match and a chip that says
   * whether it is the stored distance apart while a point is adjusted.
   */
  test('a return visit asks for Point A and Point B again, with a ring on the floor at the stored distance, both photos on a mismatch and a chip that says whether the pair matches while a point is adjusted', async ({ page, request }) => {
    const place = await createPlace(request, 'aids')
    try {
      // Visit 1 sets the frame, with both photos and both labels.
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await placeBothMarkers(page, { a: 'north door frame', b: 'radiator corner' })
      let stored: TwoPointFrame | undefined
      await expect(async () => {
        stored = twoPointFrame(await readPlace(request, place.id))
        expect(stored?.referencePhotos, 'both photos were saved').toBeTruthy()
      }).toPass({ timeout: 20_000 })
      const separation = stored!.separationM

      // Visit 2: the same Place, a fresh session. The card finds the marks by their stored names, beside each one's photo (A25).
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      const status = page.locator('#project-calibration-status')
      await expect(page.locator('#project-calibration-reference-figure')).toBeVisible({ timeout: 15_000 })
      await expect(status).toHaveText(findMark(1, 'north door frame'))
      // A return visit is not told to pick a permanent feature, which a first visit is: it is finding one it already picked.
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.findFirst)
      await expect(page.locator('#project-calibration-copy')).toBeHidden()
      await expect(status).not.toContainText(/permanent feature|recognise next visit|won't move/i)

      // The same two pixels as visit 1 (placeBothMarkers), which the sampler reads: it refuses a spot over 3 m away, and the
      // far edges of the view this test used before it had that limit (x 0.10 and 0.86) are 3.18 and 3.10 m from the camera.
      await freezeMock(page)
      expect(await sceneMarks(page, 'calibration distance ring'), 'no ring until mark 1 is tapped').toHaveLength(0)
      await tapCanvas(page, TAP_A, ROW)

      // Point B's step asks for it by its stored name. The ring marks the distance it was on the floor, round the landmark.
      await expect(status).toHaveText(markFound(1, 'radiator corner'))
      const rings = await sceneMarks(page, 'calibration distance ring')
      expect(rings).toHaveLength(1)
      expect(rings[0]!.radius).toBeCloseTo(separation, 3)
      const decals = await sceneMarks(page, 'calibration anchor')
      expect(decals.length, 'the landmark decal').toBeGreaterThan(0)
      expect([rings[0]!.x, rings[0]!.y, rings[0]!.z]).toEqual([decals[0]!.x, decals[0]!.y, decals[0]!.z])

      // Point B about 48 cm closer to A than it was: the tap says the marks don't match. A later room's card is at the top, so the
      // floor between the two is camera view.
      await tapCanvas(page, 0.60, ROW)
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'mismatch')
      await expect(status).toHaveText(MARKS_COPY.mismatch)
      const chip = page.locator('#project-calibration-chip')
      await expect(chip).toBeHidden()

      // Adjust a point: the chip says how far off the pair is and follows B as it is moved. At visit 1's pixel it is the same
      // distance from A, so the chip passes and says what it did not check.
      await page.locator('#project-calibration-adjust').click()
      await expect(chip).toHaveAttribute('data-state', 'fail')
      await expect(chip).toContainText(/closer together than stored/i)
      await tapCanvas(page, 0.60, ROW)
      await tapCanvas(page, TAP_B, ROW)
      await expect(chip).toHaveAttribute('data-state', 'pass')
      await expect(chip).toContainText(/about as far apart as stored/i)
      await expect(chip).toContainText(/direction is not checked/i)
      // A later room draws no panel of both photos over the card meanwhile (A25 shows the marks' photos in the card instead).
      await expect(page.locator('#project-calibration-compare')).toBeHidden()

      // Back to the spot that was wrong: a move made with Adjust a point is checked when Start the walk is pressed.
      await tapCanvas(page, TAP_B, ROW)
      await tapCanvas(page, 0.60, ROW)
      await expect(chip).toHaveAttribute('data-state', 'fail')
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'mismatch')
      await expect(status).toHaveText(MARKS_COPY.mismatch)
      // The mismatch shows both stored marks' photos with their names (A25b3) and Try again.
      await expect(page.locator('#project-calibration-mark-photos')).toBeVisible()
      await expect(page.locator('#project-calibration-mark-name-landmark')).toHaveText('north door frame')
      await expect(page.locator('#project-calibration-mark-name-heading')).toHaveText('radiator corner')
      await expect(page.locator('#project-calibration-replace')).toHaveText(MARKS_COPY.tryAgain)
      await expect(page.locator('#project-calibration-mark-photo-landmark'), 'mark 1\'s photo').toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#project-calibration-mark-photo-heading'), 'mark 2\'s photo').toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#project-calibration-compare')).toBeHidden()
      expect(await sceneMarks(page, 'calibration distance ring'), 'and so does the ring').toHaveLength(1)

      // Try again (today's Re-place points) takes the ring and the photos down with the markers.
      await page.locator('#project-calibration-replace').click()
      expect(await sceneMarks(page, 'calibration distance ring')).toHaveLength(0)
      await expect(page.locator('#project-calibration-compare')).toBeHidden()
      await expect(page.locator('#project-calibration-mark-photos')).toBeHidden()
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * WP-07, and the symptom the owner reports as "No photo was saved". Moving the landmark after Confirm used to drop its
   * photo and take no other, so the commit had one photo, a frame keeps both or none, and the Place was saved with none.
   */
  test('a landmark moved after Confirm is photographed again, so the Place is saved with both photos and the landmark\'s crosshair is on where it was moved to', async ({ page, request }) => {
    const place = await createPlace(request, 'moved')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await freezeMock(page)
      // TAP_A and TAP_B, the pair placeBothMarkers taps, and not the far edges of the view this test used before the sampler
      // read no spot over 3 m away: x 0.10 and 0.86 are 3.18 and 3.10 m from the camera, and a tap there is turned away.
      const movedTo = 0.24 // 16 cm further out than TAP_A and 2.97 m from the camera
      await tapCanvas(page, TAP_A, ROW)
      await expect(page.locator('#project-calibration-confirm')).toBeVisible()
      await page.locator('#project-calibration-confirm').click()

      // Select the landmark where it is and put it somewhere else, after its Confirm. Leaving marks, this is done while mark 2 is asked
      // for: the card is down then. The done card that follows mark 2's Next sits over the floor these taps land on.
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'heading')
      await tapCanvas(page, TAP_A, ROW)
      await expect(page.locator('#project-calibration-title')).toHaveText(markSelected(1))
      await tapCanvas(page, movedTo, ROW)
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.mark2Line)

      await tapCanvas(page, TAP_B, ROW)
      await page.locator('#project-calibration-named').click()

      const commit = page.locator('#project-calibration-commit')
      await expect(commit).toBeVisible()
      await expect(commit).toBeEnabled()
      await commit.click()
      await expect(page.locator(CALIB)).toHaveCount(0)

      let frame: TwoPointFrame | undefined
      await expect(async () => {
        frame = twoPointFrame(await readPlace(request, place.id))
        expect(frame?.referencePhotos, 'a photo of each point, or the frame keeps none').toBeTruthy()
      }).toPass({ timeout: 20_000 })

      // The phone has not moved (the mock is frozen), so each crosshair is the pixel its marker was tapped at, in the
      // photo's own coordinates: the camera frame is cover-cropped to fill the canvas. The landmark's is where it was
      // moved to, not where it was first tapped.
      const box = await page.locator('canvas').first().boundingBox()
      const frameSize = { width: 480, height: 360 }
      const scale = Math.max(box!.width / frameSize.width, box!.height / frameSize.height)
      const intoPhoto = (u: number, v: number) => ({
        x: (u * box!.width - (box!.width - frameSize.width * scale) / 2) / (frameSize.width * scale),
        y: (v * box!.height - (box!.height - frameSize.height * scale) / 2) / (frameSize.height * scale),
      })
      const landmark = frame!.referencePhotos!.landmark.tapPoint
      expect(landmark.x).toBeCloseTo(intoPhoto(movedTo, ROW).x, 2)
      expect(landmark.y).toBeCloseTo(intoPhoto(movedTo, ROW).y, 2)
      expect(Math.abs(landmark.x - intoPhoto(TAP_A, ROW).x), 'not the spot it was first tapped at').toBeGreaterThan(0.01)
      const heading = frame!.referencePhotos!.headingMarker.tapPoint
      expect(heading.x).toBeCloseTo(intoPhoto(TAP_B, ROW).x, 2)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('the floor grid stays on screen after the alignment is committed, beside the markers', async ({ page, request }) => {
    const place = await createPlace(request, 'keptgrid')
    try {
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await placeBothMarkers(page)

      // Owner R10: the ground plane is for the whole scan. The flow's own group is gone; the grid is the scene's now.
      // What stands on it is the one origin decal (src/world/origin-decal.ts): a crosshair on the landmark and an arrow
      // along the heading. The committed pair is no longer two decals of its own, one per marker.
      const names = await sceneObjectNames(page)
      expect(names).toContain('calibration floor plane')
      expect(names).toContain('calibration origin')
      expect(names).toContain('origin crosshair')
      expect(names).toContain('origin heading arrow')
      expect(names).not.toContain('calibration placement')
      expect(await sceneMarks(page, 'calibration floor plane')).toHaveLength(1)
      expect(await sceneMarks(page, 'calibration origin')).toHaveLength(1)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * WP-07, on a phone. The stored photos sit in the top corner and the calibration card is anchored to the bottom, so on
   * a short screen the card is tall enough to reach them: the card hid the second photo's crosshair and both captions on
   * a 375 x 667 screen, and the whole panel on a 320 x 568 one. The panel now takes the room above the card and shrinks its
   * photos to it, and is left out when there is not enough. Where there is room it shows both photos with each crosshair
   * inside its picture, and where there is not it is not on screen: it is never under the card. It is measured on each draw,
   * so a screen that changes height (a toolbar that comes and goes, a phone turned) takes the panel away and brings it back.
   * Since 0010 a later room (A25) has no such panel: the card under the plate holds the photo of the mark being found, and a
   * mismatch shows both marks in the card. What is held now is that the photo is inside the card at each height.
   *
   * The taps are on PHONE_ROW, the strip of camera view between what the card and the camera draw at the foot of a phone's screen.
   */
  test('on a phone screen a later room\'s card holds the mark\'s photo inside it, and no panel of photos is drawn over or under it', async ({ page, request }) => {
    const place = await createPlace(request, 'phone')
    try {
      const tapPairOnPhone = async (markTwo = TAP_B): Promise<void> => {
        await freezeMock(page)
        await tapCanvas(page, TAP_A, PHONE_ROW)
        // Leaving marks, mark 1 has its Next. A later room has none (A25).
        if (await page.locator(CALIB).getAttribute('data-mode') === 'marks') await page.locator('#project-calibration-confirm').click()
        await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'heading')
        await tapCanvas(page, markTwo, PHONE_ROW)
      }

      // Visit 1 sets the frame at a small phone's size, with both photos.
      await page.setViewportSize({ width: 375, height: 667 })
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      await tapPairOnPhone()
      // Leaving marks, mark 2 is named at its own Next (as placeBothMarkers does). The done card follows.
      await page.locator('#project-calibration-label-input').fill('radiator corner')
      await page.locator('#project-calibration-named').click()
      await expect(page.locator('#project-calibration-commit')).toBeEnabled()
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(async () => {
        expect(twoPointFrame(await readPlace(request, place.id))?.referencePhotos, 'both photos were saved').toBeTruthy()
      }).toPass({ timeout: 20_000 })

      // Visit 2 is checked at three screen heights, one after another in the one session: the mark's photo sits inside the card
      // (A25's 96 px photo) and no panel of both photos is drawn, in the find steps or on a mismatch.
      await startArWithPlace(page, place)
      await reachLandmarkStage(page)
      const panel = page.locator('#project-calibration-compare')
      const figure = page.locator('#project-calibration-reference-figure')
      const photoInCard = async (size: { width: number; height: number }): Promise<void> => {
        const label = `${size.width}x${size.height}`
        await page.setViewportSize(size)
        await page.waitForTimeout(700)
        await expect(figure, `${label}: mark 1's photo`).toBeVisible({ timeout: 15_000 })
        const card = (await page.locator('#project-calibration-card').boundingBox())!
        const photo = (await figure.boundingBox())!
        expect(photo.y, `${label}: the photo starts inside the card`).toBeGreaterThanOrEqual(card.y - 1)
        expect(photo.y + photo.height, `${label}: and ends inside it`).toBeLessThanOrEqual(card.y + card.height + 1)
        await expect(panel, `${label}: no panel of photos`).toBeHidden()
      }
      await photoInCard({ width: 375, height: 667 })
      await photoInCard({ width: 360, height: 640 })
      await photoInCard({ width: 375, height: 667 })
      await tapPairOnPhone(0.60)
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'mismatch')
      await expect(page.locator('#project-calibration-mark-photo-heading')).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(700)
      await expect(panel, 'none on a mismatch').toBeHidden()
    } finally {
      await deletePlace(request, place.id)
    }
  })
})

/**
 * The check point (WP-04b): a third point after the heading marker, so that a later visit is checked by where its points are and
 * which way they face, and not only by how far apart two of them are.
 *
 * Three things about the scripted mock decide how these tests tap.
 *
 * **Where it puts a tap.** Its hit test maps a screen tap to the floor as `x = pose.x + (nx - 0.5) * 4` and `z = pose.z - 2.2 - (1 - ny) * 1.2`,
 * and only heights that are about the floor (`ny` above about 0.7) are accepted without a second tap. So every tap on the floor has nearly
 * the same `z`, and a third point a metre or so off the line between the first two needs the camera to be somewhere else along Z. The mock is
 * deterministic, so a second visit that taps the same pixels taps the same points, and its three points agree exactly.
 *
 * **How far it reaches.** The pair is tapped at 0.14 and 0.90 across on FAR_ROW, which are 3.04 m apart, and 3.13 m and 3.21 m from the camera: past
 * the 3 m a calibration tap is read from (`TAP_RANGE_MAX_M`, src/ar/tap-sampling.ts). A spot past it is refused with how far it is, and
 * the same spot tapped again is the person using it anyway (src/ar/calibration-taps.ts), so each of the two is tapped twice.
 * `?tap=single` reads one hit per tap, with no burst of hits and no hold-still wait, and it keeps the range limit: the second tap is
 * needed with it as well. These tests are not about how a tap is read, so each page is opened with it and no tap waits for a burst.
 *
 * **How the camera gets to the check point.** The mock's only move of the camera along Z is `XR8.jumpAt`, which puts it 1 m further in a
 * single frame. That is a frame shift, and a shift after the landmark is confirmed sends the flow back to the landmark and clears the
 * markers (WP-05b: `restartAfterDisturbance` in src/ar/project-calibration.ts; the test above that jumps the camera between the
 * landmark and the commit holds it to that). A person walking to the check point is not a shift, so `walkToCheckPoint` walks the
 * camera there a few millimetres a frame instead.
 *
 * **Which card asks for it.** A first calibration leaves the check point as mark 3 (0010): marks mode opens no check step by itself, so
 * it is asked for from the done card (Add a third mark) and named at its own Next, as mark 2 is. A return visit to a Place that stores
 * one asks for it after mark 2 by itself, as before, with the check button as its skip.
 */
test.describe('check point', () => {
  test.setTimeout(240_000)

  /**
   * How far the camera walks to the check point, which is how far off the A-B line the check point is: A, B and C are tapped on one row.
   * Exactly 1 m comes out a rounding under it, which the guidance line writes as "100 cm off the A-B line" (describeOffset in
   * src/world/baseline-guidance.ts writes centimetres under a metre), so the walk is longer than that.
   */
  const WALK_M = 1.2

  /** Where a return visit taps the check point it gets wrong: 0.4 m along the baseline from 0.30, where it was. */
  const CHECK_OFF = 0.40

  /**
   * Walks the mock's camera along Z. The mock has no such move, so the engine it installs on the page is wrapped before anything else
   * runs: every pipeline module is handed a pose `offset` metres further along Z, and every hit comes back `offset` metres further
   * along it, so a tap after the walk is read from a camera that has moved. `offset` moves 8 mm a frame (0.24 m/s at the mock's 30
   * frames a second, which the frame-epoch tracker, src/ar/frame-epoch.ts, follows as walking) towards the target that
   * `window.__checkPointWalk.to(metres)` sets. Each page starts at 0, as each session does.
   */
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const STEP_M = 0.008
      let offset = 0
      let target = 0
      interface Point { x: number; y: number; z: number }
      interface Reality { position?: Point; walked?: boolean }
      interface PipelineModule { onUpdate?: (args: { processCpuResult?: { reality?: Reality } }) => unknown; walks?: boolean }
      interface Hit { position: Point }
      interface Engine {
        addCameraPipelineModule(mod: PipelineModule): unknown
        addCameraPipelineModules(mods: PipelineModule[]): unknown
        XrController: { hitTest(x: number, y: number, types?: unknown): Hit[] }
      }
      const walkModule = (mod: PipelineModule): PipelineModule => {
        const onUpdate = mod?.onUpdate
        if (typeof onUpdate !== 'function' || mod.walks) return mod
        mod.walks = true
        mod.onUpdate = (args) => {
          const reality = args?.processCpuResult?.reality
          // One step a frame, however many modules are handed the frame, and the same pose to all of them.
          if (reality?.position && !reality.walked) {
            reality.walked = true
            offset = Math.abs(target - offset) <= STEP_M ? target : offset + Math.sign(target - offset) * STEP_M
            reality.position = { ...reality.position, z: reality.position.z + offset }
          }
          return onUpdate.call(mod, args)
        }
        return mod
      }
      const walkEngine = (engine: Engine): void => {
        const addOne = engine.addCameraPipelineModule
        const addMany = engine.addCameraPipelineModules
        engine.addCameraPipelineModule = function (this: unknown, mod) { return addOne.call(this, walkModule(mod)) }
        engine.addCameraPipelineModules = function (this: unknown, mods) { return addMany.call(this, mods.map(walkModule)) }
        const controller = engine.XrController
        const hitTest = controller.hitTest
        controller.hitTest = function (this: unknown, x, y, types) {
          return hitTest.call(this, x, y, types).map((hit) => ({ ...hit, position: { ...hit.position, z: hit.position.z + offset } }))
        }
      }
      let installed: unknown
      Object.defineProperty(window, 'XR8', {
        configurable: true,
        get: () => installed,
        set: (engine: Engine) => {
          installed = engine
          walkEngine(engine)
        },
      })
      ;(window as unknown as Record<string, unknown>)['__checkPointWalk'] = {
        to: (metres: number) => { target = metres },
        arrived: () => offset === target,
      }
    })
  })

  /**
   * Walk the camera WALK_M along Z, as a person walks to the check point, and wait until the page has read the last of it. The tracking line on
   * the card counts the frame shifts the provider has seen, and a walk is none: if the line changes, the tracker read a step of the walk as a
   * shift, which sends the flow back to the landmark at the next tap, and this says so here and not there.
   */
  async function walkToCheckPoint(page: Page): Promise<void> {
    const tracking = page.locator('#project-calibration-tracking')
    const before = await tracking.textContent()
    await page.evaluate((metres) => (window as unknown as Record<string, { to(metres: number): void }>)['__checkPointWalk'].to(metres), WALK_M)
    await page.waitForFunction(() => (window as unknown as Record<string, { arrived(): boolean }>)['__checkPointWalk'].arrived(), null, { timeout: 120_000, polling: 100 })
    // The card is redrawn every 200 ms.
    await page.waitForTimeout(300)
    expect(await tracking.textContent(), 'the walk was read as a frame shift').toBe(before)
  }

  /** The page of a check-point test: one hit per tap unless `query` says otherwise (see above), and the calibration open at the landmark. */
  async function openAtLandmark(page: Page, place: { id: string; name: string }, query = '&tap=single'): Promise<void> {
    await startArWithPlace(page, place, query)
    await reachLandmarkStage(page)
  }

  /** Tap a spot that is past the range a tap is read from: refused the first time, with how far it is, and taken the second, at the same spot. */
  async function tapFarSpot(page: Page, nx: number): Promise<void> {
    await tapCanvas(page, nx, FAR_ROW)
    await expect(await tapAnswer(page)).toHaveText(/^That spot is 3\.\d m away\. Move closer and tap again\. Or tap the same spot again to use it anyway\.$/)
    await tapCanvas(page, nx, FAR_ROW)
  }

  /**
   * Tap A and B (0.14 and 0.90 across, 3.04 m apart), confirming A between them, with the camera held still while they are read. Leaving
   * marks, B is then named and its Next pressed, which is the done card; finding them, the card is on the step after B.
   */
  async function tapPair(page: Page, labels: { a?: string; b?: string } = {}): Promise<void> {
    await freezeMock(page)
    const leaving = await page.locator(CALIB).getAttribute('data-mode') === 'marks'
    // The return visit shows the floor map down to the bottom of the view.
    // Start just beyond it and shift both targets equally to keep the baseline.
    await tapFarSpot(page, 0.14)
    if (leaving) {
      await expect(page.locator('#project-calibration-confirm')).toBeVisible()
      if (labels.a) await page.locator('#project-calibration-label-input').fill(labels.a)
      await page.locator('#project-calibration-confirm').click()
    }
    // A later room goes on to mark 2 from the tap (A25).
    await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'heading')
    await tapFarSpot(page, 0.90)
    if (!leaving) return
    await expect(page.locator('#project-calibration-named')).toBeVisible()
    if (labels.b) await page.locator('#project-calibration-label-input').fill(labels.b)
    await page.locator('#project-calibration-named').click()
  }

  /**
   * Tap A and B, then the check point at `cx` across on ROW, from a camera WALK_M further along Z. The check point is read from the walked
   * camera, inside the 3 m a tap is read from for x from 0.22 to 0.78 on that row: further out the card would say how far it is and not
   * take the point. Leaving marks, it is mark 3, opened from the done card and named at its own Next.
   */
  async function placeAbAndC(page: Page, cx: number, labels: { a?: string; c?: string } = {}): Promise<void> {
    const leaving = await page.locator(CALIB).getAttribute('data-mode') === 'marks'
    await tapPair(page, labels)
    if (leaving) {
      await expect(page.locator('#project-calibration-check')).toHaveText(MARKS_COPY.addThird)
      await page.locator('#project-calibration-check').click()
      await expect(page.locator('#project-calibration-eyebrow')).toHaveText(MARKS_COPY.mark3Step)
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.mark3Line)
    }
    await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'check')
    // The step has no label field until its marker is down: a field here would name a point that is not there yet.
    await expect(page.locator('#project-calibration-label-field')).toBeHidden()
    await walkToCheckPoint(page)
    await tapCanvas(page, cx, ROW)
    if (!leaving) {
      if (labels.c) throw new Error('a Place that has marks finds the check point by its stored name: it is not named again')
      return
    }
    // The field then names the check point, the marker placed last. Its Next reads the name.
    await expect(page.locator('#project-calibration-status')).toHaveText(markSet(3))
    if (labels.c) await page.locator('#project-calibration-label-input').fill(labels.c)
    await page.locator('#project-calibration-named').click()
  }

  /**
   * How the card draws its small lines (0010): the type and colour of the line under Skip lining up. Also the colour a line that warns
   * takes (`--destructive`, which the separation line takes when a pair is too short).
   */
  async function smallLineStyle(page: Page): Promise<{ fontSize: string; color: string; warning: string }> {
    return page.evaluate(() => {
      const cost = getComputedStyle(document.getElementById('project-calibration-cost')!)
      const probe = document.createElement('span')
      probe.style.color = 'var(--destructive)'
      document.getElementById('project-calibration-card')!.appendChild(probe)
      const warning = getComputedStyle(probe).color
      probe.remove()
      return { fontSize: cost.fontSize, color: cost.color, warning }
    })
  }

  /** The Place's frame once the server holds it with a check point that has a photo record (the frame is sent after the commit). */
  async function savedFrameWithCheckPoint(request: APIRequestContext, id: string): Promise<TwoPointFrame> {
    let frame: TwoPointFrame | undefined
    await expect(async () => {
      frame = twoPointFrame(await readPlace(request, id))
      expect(frame?.checkPoints?.[0]?.photo, 'the check point is saved with its photo record').toBeTruthy()
    }).toPass({ timeout: 30_000 })
    return frame!
  }

  test('a first calibration can add a check point: the step, its guidance, the stored point with its name, and its photo', async ({ page, request }) => {
    const place = await createPlace(request, 'checkpoint')
    try {
      // The default reader (a burst of hits, held still), which the rest of this describe sets aside for one hit: the first calibration with a
      // check point is the flow a person takes, so one test reads all three of its taps the way they are read.
      await openAtLandmark(page, place, '')
      await placeAbAndC(page, 0.30, { a: 'north door frame', c: 'by the radiator' })

      // In review, with three markers: the check point is named, placed and judged by what the fit can do with it. Leaving marks, the
      // done card says both marks are set (the check point does not change that). The guidance line is worked out but not drawn.
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'review')
      await expect(page.locator('#project-calibration-status')).toHaveText(bothSet(place.name))
      const separation = page.locator('#project-calibration-separation')
      await expect(separation).toContainText(/Point C: \d\.\d m from A, \d(\.\d)? m off the A–B line\./)
      await expect(separation).toContainText(/Estimate: two scans would place a spot 5 m away up to about \d+\.\d cm apart \(95 of 100 times\)\./)
      // A first calibration compares nothing, so there is no readout of a comparison.
      await expect(page.locator('#project-calibration-fit')).toBeHidden()
      // The done card offers a third mark only while there is none.
      await expect(page.locator('#project-calibration-check')).toBeHidden()

      const commit = page.locator('#project-calibration-commit')
      await expect(commit).toBeEnabled()
      await commit.click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      expect(await sceneObjectNames(page)).toContain('calibration anchor check')

      const frame = await savedFrameWithCheckPoint(request, place.id)
      expect(frame.checkPoints).toHaveLength(1)
      const point = frame.checkPoints![0]!
      expect(point.label).toBe('by the radiator')
      // In the Place frame: a point off the line between the pair, at about the height of the landmark.
      expect(Math.abs(point.x)).toBeGreaterThan(0.5)
      expect(Math.abs(point.y)).toBeLessThan(0.1)
      // A frame has an id and keeps its photos with it (WP-08): the record names the frame's own photo path, and the phone keeps the
      // blob under the frame's id too, so that a copy kept for an earlier generation is never found by the record of a later one.
      expect(typeof frame.frameId, 'the calibration gave the frame an id').toBe('string')
      const photoPath = `/projects/${place.id}/frames/${frame.frameId}/ref-check1.jpg`
      expect(point.photo!.url).toBe(photoPath)
      expect(point.photo!.localKey).toBe(`${place.id}:${frame.frameId}:check1`)
      // Mark 2 was left unnamed, so it is saved as its number.
      expect(frame.pointLabels).toEqual(['north door frame', markDefaultName(2)])
      expect(frame.referencePhotos, 'the two markers keep their photos').toBeTruthy()
      await expect(async () => {
        const served = await request.get(photoPath)
        expect(served.status()).toBe(200)
        expect(served.headers()['content-type']).toContain('image/jpeg')
      }).toPass({ timeout: 30_000 })
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a return visit that re-taps the check point is lined up by that tap and draws the stored points beside the markers', async ({ page, request }) => {
    const place = await createPlace(request, 'checkreturn')
    try {
      await openAtLandmark(page, place)
      await placeAbAndC(page, 0.30, { c: 'by the radiator' })
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      const stored = await savedFrameWithCheckPoint(request, place.id)

      // Visit 2: the same three points tapped again. The Place has marks, so the card finds them.
      await openAtLandmark(page, place)
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await tapPair(page)

      // The step asks for last time's point by its name, with its photo in the reference panel.
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'check')
      await expect(page.locator('#project-calibration-status')).toHaveText(markFound(2, 'by the radiator'))
      await expect(page.locator('#project-calibration-reference-title')).toContainText(/Point C/)
      await expect(page.locator('#project-calibration-reference-label')).toContainText('by the radiator')
      await expect(page.locator('#project-calibration-reference-figure')).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#project-calibration-commit')).toBeHidden()
      await expect(page.locator('#project-calibration-check')).toHaveText('Skip the check point')

      // The tap on the last mark checks all three (A25): they agree, so the card goes.
      await walkToCheckPoint(page)
      await tapCanvas(page, 0.30, ROW)
      await expect(page.locator(CALIB)).toHaveCount(0)

      // What the commit leaves in the scene (dropCommittedOrigin, drawStoredConstellation and drawStoredPair in
      // src/ar/project-calibration.ts). The stored points are drawn where this visit puts them: a ring for each of the three that were
      // compared. The landmark and the heading marker are not rings of their own but one origin decal (the crosshair on the
      // landmark, the arrow to the heading marker), and the stored pair is drawn as a second decal beside it; the check point keeps
      // a marker of its own.
      const names = await sceneObjectNames(page)
      expect(names.filter((name) => name === 'calibration stored reference')).toHaveLength(3)
      expect(names.filter((name) => name === 'calibration origin')).toHaveLength(1)
      expect(names.filter((name) => name === 'calibration stored origin')).toHaveLength(1)
      // Each decal has its arrow to the heading point: the committed one and the stored one beside it.
      expect(names.filter((name) => name === 'origin heading arrow'), 'an arrow on the committed decal and one on the stored decal').toHaveLength(2)
      expect(names).toContain('calibration anchor check')
      for (const name of ['calibration anchor landmark', 'calibration anchor heading']) expect(names, `${name} was replaced by the origin decal`).not.toContain(name)

      // A visit that matched leaves the Place's frame as it was: same record, same time.
      const after = twoPointFrame(await readPlace(request, place.id))
      expect(after?.createdAt).toBe(stored.createdAt)
      expect(after?.checkPoints).toEqual(stored.checkPoints)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a check point tapped a metre and more from where it was is a mismatch and "Adjust a point" reads the residuals in cm and goes back to fix it', async ({ page, request }) => {
    const place = await createPlace(request, 'checkoff')
    try {
      await openAtLandmark(page, place)
      await placeAbAndC(page, 0.30)
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      const stored = await savedFrameWithCheckPoint(request, place.id)

      await openAtLandmark(page, place)
      // The check point 0.4 m along the baseline from where it was: the pair is exactly right, so the distance between the two is as
      // stored, and only the third point can say so. (0.20 across, the other way, is past the 3 m a tap is read from on ROW.)
      await placeAbAndC(page, CHECK_OFF)

      // The mismatch, in the marks' words (A25b3): the plate still says to find the marks. The card says what went wrong.
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'mismatch')
      await expect(page.locator('#project-calibration-status')).toHaveText(MARKS_COPY.mismatch)
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.findFirst)
      await expect(page.locator('#project-calibration-copy')).toBeHidden()
      const live = page.locator('#project-calibration-fit')
      await expect(live, 'no figures beside the sentence').toBeHidden()
      // The ways out: adjust a point, try again (re-place them), replace the Place's reference with them (which asks first: WP-08)
      // and skip lining up. A mismatch can be a visit to the wrong Place, so the last is to choose another, which the host supplies
      // (`onWrongPlace`, src/ar/calibration-run.ts).
      for (const id of ['adjust', 'replace', 'override', 'skip', 'wrong-place']) await expect(page.locator(`#project-calibration-${id}`)).toBeVisible()
      await expect(page.locator('#project-calibration-replace')).toHaveText(MARKS_COPY.tryAgain)
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.skip)
      await expect(page.locator('#project-calibration-override')).toHaveText("Replace this Place's reference")
      await expect(page.locator('#project-calibration-wrong-place')).toHaveText(WRONG_PLACE_LABEL)
      await expect(page.locator('#project-calibration-commit')).toBeHidden()

      // Back to the markers: select the check point by tapping it, tap where it was, and the readout follows.
      await page.locator('#project-calibration-adjust').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'review')
      await expect(live).toBeVisible()
      await expect(live).toHaveAttribute('data-state', 'mismatch')
      await expect(live).toContainText(/3 points are \d+\.\d cm off the stored ones on average \(limit 8\.4 cm\)\./)
      await expect(live).toContainText(/The worst point is \d+\.\d cm off/)
      await expect(live).toContainText(/A \d+\.\d cm · B \d+\.\d cm · C \d+\.\d cm/)
      // In the warning colour, as a pair too short or too far from the stored one is: a readout that says the points do not match
      // must not read as calm as one that says they do. (Soft, so the rest of the flow is still checked when this fails.)
      expect.soft(await live.evaluate((el) => getComputedStyle(el).color), 'the mismatch readout is in the warning colour')
        .toBe((await smallLineStyle(page)).warning)
      // And the card does not say the last mark is found beside a readout that says the points do not match.
      await expect(page.locator('#project-calibration-status')).toHaveText(REVIEW_MISMATCH_STATUS)
      await expect(page.locator('#project-calibration-status')).toHaveText('These points do not match the stored ones yet.')
      await tapCanvas(page, CHECK_OFF, ROW)
      await expect(page.locator('#project-calibration-status')).toHaveText(markSelected(3))
      await tapCanvas(page, 0.30, ROW)

      // The residuals, in the verdict's words: how many points, how far off on average and the limit, then the points one by one,
      // then what taps cannot see. The mock is exact, so every residual is a rounding.
      await expect(live).toHaveAttribute('data-state', /ok|warn/)
      await expect(live).toContainText(/3 points are \d+\.\d cm off the stored ones on average \(limit 8\.4 cm\)\./)
      await expect(live).toContainText(/A \d+\.\d cm · B \d+\.\d cm · C \d+\.\d cm/)
      await expect(live).toContainText('Not checked: that these are the same physical spots. Compare with the photos.')
      await expect(page.locator('#project-calibration-status')).toHaveText(lastFound(3))
      // Styled as the card styles its other small lines (0010): one sentence to a line (the limit taps cannot see stays a line of its
      // own) in the type of the line under Skip lining up. Its colour is that line's inside the limits and verifiable, else the warning colour.
      await expect(live).toHaveCSS('white-space', 'pre-line')
      const smallLine = await smallLineStyle(page)
      await expect(live).toHaveCSS('font-size', smallLine.fontSize)
      const state = await live.getAttribute('data-state')
      await expect(live).toHaveCSS('color', state === 'ok' ? smallLine.color : smallLine.warning)

      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      expect(twoPointFrame(await readPlace(request, place.id))?.createdAt, 'the Place\'s frame was not replaced').toBe(stored.createdAt)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('skipping the check point on a return visit says what is then checked, and commits a visit that is checked by distance', async ({ page, request }) => {
    const place = await createPlace(request, 'checkskip')
    try {
      await openAtLandmark(page, place)
      await placeAbAndC(page, 0.30)
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      const stored = await savedFrameWithCheckPoint(request, place.id)

      await openAtLandmark(page, place)
      await tapPair(page)
      // Last time's check point was left unnamed, so it is asked for by its number.
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'check')
      await expect(page.locator('#project-calibration-status')).toHaveText(markFound(2, null))
      await page.locator('#project-calibration-check').click()

      await expect(page.locator('#project-calibration-status')).toHaveText(CHECK_SKIPPED_RETURN)
      await expect(page.locator('#project-calibration-status')).toHaveText('Skipped. Only the distance between the two points will be checked.')
      await expect(page.locator('#project-calibration-fit')).toBeHidden()
      // The way back stays open: review offers last time's point again.
      await expect(page.locator('#project-calibration-check')).toHaveText('Tap the check point from last time')
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      // Compared by distance, the stored pair is drawn as it always was: a ring for each of the two, and the pair as a decal.
      const names = await sceneObjectNames(page)
      expect(names.filter((name) => name === 'calibration stored reference'), 'the pair, as it always was').toHaveLength(2)
      expect(names.filter((name) => name === 'calibration stored origin')).toHaveLength(1)
      expect(names, 'the visit took no check point').not.toContain('calibration anchor check')
      expect(twoPointFrame(await readPlace(request, place.id))?.checkPoints).toEqual(stored.checkPoints)
    } finally {
      await deletePlace(request, place.id)
    }
  })

  /**
   * How much of the camera view the card leaves to aim a tap in at a phone's size. Also where the card and its plate start. The view is
   * the band down the middle of the screen between what takes taps at its top (a later room's card) and what takes them at its foot
   * (the card while marks are left, Cancel's well, the camera's own well and footprint), in px. The stage is reached at the desktop
   * size and the page is then made the phone's: the card's size is its content's and the width it is given. Both are the phone's.
   */
  async function cameraViewAt(page: Page, size: { width: number; height: number }): Promise<{ view: number; top: number }> {
    await page.setViewportSize(size)
    await page.waitForTimeout(300)
    return page.evaluate(() => {
      const middle = window.innerWidth / 2
      const height = window.innerHeight
      let above = 0
      let below = height
      let top = height
      const parts = '#project-calibration-plate, #project-calibration-card, #project-calibration-well, .fp-camera .fp-cam-well, .fp-camera .fp-cam-panel'
      for (const el of document.querySelectorAll(parts)) {
        const box = el.getBoundingClientRect()
        if (box.height === 0 || getComputedStyle(el).visibility === 'hidden' || box.left > middle || box.right < middle) continue
        if (el.id === 'project-calibration-plate' || el.id === 'project-calibration-card') top = Math.min(top, box.top)
        // The plate takes no taps (pointer-events: none), as the coach plate it stands in for does not: a tap through it reaches the camera.
        if (el.id === 'project-calibration-plate') continue
        if (box.top + box.height / 2 < height / 2) above = Math.max(above, box.bottom)
        else below = Math.min(below, box.top)
      }
      return { view: Math.round(below - above), top: Math.round(top) }
    })
  }

  /**
   * What a person needs of the camera view to aim a tap at the floor: the band the card leaves, which the check point's step must not
   * eat. Adopted, not measured (ADR 0005 rule 5): about a fifth of a 640 px phone, which the card left before the check point's step
   * and the readout were added, and which the review of the constellation flow asked it to keep. Revisit with a person's thumb on a phone.
   */
  const ENOUGH_CAMERA_VIEW_PX = 120
  const PHONES = [{ width: 360, height: 640 }, { width: 375, height: 667 }]

  /** At each phone's size the card and its plate start on the screen. On the two that are 640 px or taller they leave enough camera view. */
  async function expectRoomOnPhones(page: Page, what: string): Promise<void> {
    const desktop = page.viewportSize() ?? { width: 1280, height: 720 }
    for (const phone of [...PHONES, { width: 320, height: 568 }]) {
      const { view, top } = await cameraViewAt(page, phone)
      expect(top, `the card's first line is on the screen at ${phone.width}x${phone.height} (${what})`).toBeGreaterThanOrEqual(0)
      if (phone.height >= 640) expect(view, `${what} at ${phone.width}x${phone.height}`).toBeGreaterThanOrEqual(ENOUGH_CAMERA_VIEW_PX)
    }
    await page.setViewportSize(desktop)
  }

  test('on a small phone the card leaves the camera view to tap on at the check step, in review and on the mismatch screen, with its first line never cut off', async ({ page, request }) => {
    const place = await createPlace(request, 'smallphone')
    const desktop = page.viewportSize() ?? { width: 1280, height: 720 }
    try {
      // Leaving marks, the check point is mark 3: asked for from the done card, then tapped, then named at its Next.
      await openAtLandmark(page, place)
      await tapPair(page)
      await expect(page.locator('#project-calibration-status')).toHaveText(bothSet(place.name))
      await expectRoomOnPhones(page, 'the done card')
      await page.locator('#project-calibration-check').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'check')
      await expectRoomOnPhones(page, 'the check step')
      await walkToCheckPoint(page)
      await tapCanvas(page, 0.30, ROW)
      await expect(page.locator('#project-calibration-label-field')).toBeVisible()
      await expectRoomOnPhones(page, 'naming the check point')
      await page.locator('#project-calibration-named').click()
      await expect(page.locator('#project-calibration-status')).toHaveText(bothSet(place.name))
      await expectRoomOnPhones(page, 'review with the check point')
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await savedFrameWithCheckPoint(request, place.id)

      // The return visit with the check point a long way off: the mismatch screen, which has the most words on it. A later room's card
      // is at the top, under its plate.
      await openAtLandmark(page, place)
      await placeAbAndC(page, CHECK_OFF)
      await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'mismatch')
      await expect(page.locator('#project-calibration-status')).toHaveText(MARKS_COPY.mismatch)
      await expectRoomOnPhones(page, 'the mismatch screen')
      await page.locator('#project-calibration-adjust').click()
      await expect(page.locator('#project-calibration-fit')).toHaveAttribute('data-state', 'mismatch')
      await expectRoomOnPhones(page, 'the readout while a point is adjusted')
    } finally {
      await page.setViewportSize(desktop).catch(() => {})
      await deletePlace(request, place.id)
    }
  })

  test('a Place with a pair and no check point is never offered one', async ({ page, request }) => {
    const place = await createPlace(request, 'nocheck')
    try {
      await storeFrame(request, place.id, { headingMarker: { x: 0, y: 0, z: 3.04 }, separationM: 3.04, toleranceM: 25 })
      await openAtLandmark(page, place)
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await tapPair(page)
      // Lined up by the pair alone: nothing is added to an existing frame, because a check point would be taken through this visit's
      // own pair.
      await expect(page.locator(CALIB)).toHaveCount(0)
    } finally {
      await deletePlace(request, place.id)
    }
  })
})
