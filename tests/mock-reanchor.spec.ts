/**
 * One scan, one frame, in the page (WP-09b, in wave 29's words from docs/factory/29-footprint-redesign/0010): a frame
 * shift after the Place calibration puts the frame-shift sheet to the person. Save this part, then line up again ends the
 * scan and lines the next one up with the place's marks. More's Check it lines up measures what a shift did.
 *
 * Driven headlessly against the scripted XR8 mock, no device and no SLAM binary. The mock's `?mockJumpAt=<tick>` puts the
 * scripted camera 1 m further along Z from that tick on, with tracking still NORMAL: the whole map moving under the camera,
 * which is what a relocalization looks like from inside the app and which nothing but the frame-epoch detector
 * (src/ar/frame-epoch.ts) can tell from walking. `XR8.jumpAt(tick)` is the same hook called from a script, and
 * `jumpAt(null)` takes the shift away again: another shift, the other way. `?mockFreeze=<tick>` pins the session before its
 * first frame, so every hit test answers the same until a script moves it: the geometry of a calibration is then exact, and
 * so is what Check it lines up finds after the shift (1 m).
 *
 * A pinned session cannot lock a floor, though: the floor is fitted again only when the map gains points (src/scene/pointcloud.ts),
 * and a pinned map gains none after its first harvest. A calibration there can go on only by "Set the mark anyway". A commit
 * that bypassed the floor check never writes the Place's frame (`mayWritePlaceFrame`, src/ar/ground-gate.ts).
 * So a test that needs the calibration to SET the Place's frame lets the floor lock while the mock walks
 * (`reachMark1OnLockedFloor`) and freezes it after that: where it is (`freezeInPlace`) when the calibration has to stay
 * in one frame, or by a seek (`holdStill`) in the test that wants a shift in it. A test that stores the Place's frame itself pins
 * the session from its first frame.
 *
 * A place with no marks opens the card on the offer (A16): Leave marks starts the taps and mark 2 is named (or left
 * unnamed) with its own Next. A place with marks finds them (A25). The calibration a re-anchor runs asks for mark 1 again.
 *
 * What this covers that the unit tests cannot: the real page puts the pieces together. tests/unit/node/wp-09b-*.test.ts hold
 * the decisions, the closure maths, the sequence against the real store and the screen against a stand-in document; only a
 * browser shows that main.ts wires them, that the sheet is where a thumb can reach it, that the calibration card really
 * opens again to find the marks, that the old scan reaches the server with the sidecar it should have and that a check
 * taken through the real tap path measures the shift that was put in.
 *
 * The uploads are read off the wire (`page.route` on /upload-scan, with the service worker blocked so the page makes the
 * request itself): the sidecar is what the server and the editor will see.
 *
 * Run: npx playwright test --project=chromium-mock mock-reanchor
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { addressLookupHost } from '../src/geo/geocode-consent'
import { MARKS_COPY, bothSet, checkAnswer, findMark, markFound, markSet } from '../src/ui/fp/marks-copy'
import {
  CAPTURE_HELD_TEXT,
  FRAME_SET_ACROSS_SHIFT_WARNING,
  KEEP_GOING_LABEL,
  REANCHOR_LABEL,
  SHIFT_BODY,
  SHIFT_TITLE,
  TAP_MARK_1_TEXT,
  TAP_MARK_2_TEXT,
} from '../src/ar/reanchor-copy'
import { keepScanning, openFinish } from './support/finish'
import { openScanMore } from './support/scan-more'

const CALIB = '#project-calibration'
const BANNER = '#reanchor-banner'
/** More's Check it lines up row (wave 29's A14, src/ui/fp/walk-sheets.ts), which starts a drift check. */
const CHECK = 'dialog.fp-more-sheet #check-lines-up-btn'
const LAT = 35.00466
const LNG = -116.00159

// The service worker would make the upload itself, and `page.route` does not see a worker's requests.
test.use({ serviceWorkers: 'block' })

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

/** A disposable Place: a stored frame left behind by one run would be what the next run is measured against. */
async function createPlace(request: APIRequestContext, label: string): Promise<{ id: string; name: string }> {
  const name = `zz-reanchor-${label}-${Date.now()}`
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
 * Give a new Place the two-point frame a first visit leaves behind, so the next calibration finds its marks and is measured
 * against them. The pair is 2 m apart: what the mock's two floor taps (MARK_1_AT and MARK_2_AT) read.
 */
async function storeFrame(request: APIRequestContext, id: string): Promise<void> {
  const frame = {
    version: 1,
    createdAt: '2026-11-01T09:00:00.000Z',
    method: 'two-point-ground',
    landmark: { x: 0, y: 0, z: 0 },
    headingMarker: { x: 0, y: 0, z: 2 },
    separationM: 2,
    toleranceM: 0.15,
    anchorBearingDeg: null,
  }
  const res = await request.put(`/projects/${id}/spatial-frame`, { data: { frame, expectedRevision: 0 } })
  expect(res.ok(), `PUT /projects/${id}/spatial-frame failed: ${res.status()}`).toBeTruthy()
}

/**
 * The scan counts a frame shift and is marked for it: the reason Review gives, "Tracking was interrupted". The camera says it
 * once, in the coach's line 12 (tests/mock-frame-epoch.spec.ts), but the gap and mirror lines rank above it and the mock's walk
 * shows both, so the line is not something to wait for here.
 */
async function expectShiftRecorded(page: Page, timeout = 10_000): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const hooks = (window as unknown as { __playwright_hooks: { qualitySummary(): { frameShifts: number, guidanceCodes: string[] } } }).__playwright_hooks
    const summary = hooks.qualitySummary()
    return summary.frameShifts > 0 && summary.guidanceCodes.includes('tracking-interrupted')
  }), { timeout }).toBe(true)
}

/**
 * Boot the mock AR session with the Place `placeId` shown on Home (`?project=`), so Scan a room calibrates it. Home starts
 * the walk in the place it shows, with no sheet first (docs/factory/29-footprint-redesign/0004).
 */
async function startArWithPlace(page: Page, placeId: string, query: string): Promise<void> {
  await page.goto(`/?mock=xr8&project=${encodeURIComponent(placeId)}${query}`)
  await page.locator('#start-ar-btn').waitFor({ state: 'attached', timeout: 30_000 })
  await page.waitForFunction(
    () => !(document.getElementById('start-ar-btn') as HTMLButtonElement | null)?.disabled,
    null,
    { timeout: 30_000 },
  )
  // The place the walk is for is the one Home names: the server listed it, and the query chose it.
  await expect(page.locator('#home-place-name')).not.toHaveText('Home', { timeout: 30_000 })
  await page.click('#start-ar-btn')
  await page.locator(CALIB).waitFor({ state: 'attached', timeout: 30_000 })
}

/**
 * A place with no marks opens the card on the offer (A16). Leave marks starts leaving them: the calibration that sets the
 * Place's frame.
 */
async function leaveMarks(page: Page): Promise<void> {
  await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'offer')
  await page.locator('#project-calibration-leave').click()
  await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'marks')
}

/**
 * Advance past the environment-scan gate, with the explicit override the flow offers once the floor wait expires ("Set the
 * mark anyway"). For a calibration that writes nothing to the Place, or whose floor cannot lock (a frozen mock gains no points,
 * which is what the floor's fit waits for): the override is a floor-check bypass.
 */
async function reachMark1(page: Page): Promise<void> {
  const card = page.locator(CALIB)
  await expect(async () => {
    if ((await card.getAttribute('data-stage')) === 'landmark') return
    const override = page.locator('#project-calibration-skip-ground')
    if (await override.isVisible().catch(() => false)) await override.click()
    throw new Error(`still on the ${await card.getAttribute('data-stage')} stage`)
  }).toPass({ timeout: 60_000 })
}

/**
 * Advance past the environment-scan gate on a floor that locked, and never by the override. A commit that bypassed the floor check
 * never writes the Place's frame (`mayWritePlaceFrame`, src/ar/ground-gate.ts), so a calibration that has to SET the frame must not
 * press it: if the floor has not locked in a minute this fails here, on the stage, and not later on a Place with no frame.
 */
async function reachMark1OnLockedFloor(page: Page): Promise<void> {
  await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'landmark', { timeout: 60_000 })
}

/**
 * Wait until the mock has emitted `count` more frames. A frozen camera is the provider's only once a frame has gone by, and a clock
 * only guesses at that on a loaded machine, where the mock's 33 ms timer runs late. The frames are counted by a pipeline module of
 * this spec's own, added through the call the app uses (public/test-fixtures/xr8-mock.js runs its modules in the order they were
 * added, the app's first), so a frame counted here is one the provider has already taken.
 */
async function waitForMockFrames(page: Page, count: number): Promise<void> {
  await page.evaluate((wanted) => new Promise<void>((resolve, reject) => {
    const xr8 = (window as unknown as Record<string, {
      addCameraPipelineModule(mod: { name: string; onUpdate(): void }): void
      removeCameraPipelineModule(name: string): void
    }>)['XR8']!
    const name = 'spec-frame-counter'
    let seen = 0
    const giveUp = setTimeout(() => {
      xr8.removeCameraPipelineModule(name)
      reject(new Error(`the mock emitted ${seen} of ${wanted} frames in 10 s`))
    }, 10_000)
    xr8.addCameraPipelineModule({
      name,
      onUpdate: () => {
        if (++seen < wanted) return
        clearTimeout(giveUp)
        xr8.removeCameraPipelineModule(name)
        resolve()
      },
    })
  }), count)
}

/**
 * Freeze the mock's scripted camera. A person holds the phone still while a tap is read, which is a burst of hits over about
 * half a second (src/ar/calibration-taps.ts); the mock's camera glides, and after a jump it is moving when the burst starts,
 * which the sampler reads as a hand that moved and refuses ('That spot did not read steadily'). Frozen, every frame of the
 * burst is the same.
 *
 * `freezeAt()` SEEKS the mock to tick 300 and holds it there (public/test-fixtures/xr8-mock.js), and the provider takes the
 * frozen pose from the next frame, up to one frame (33 ms) after the call. The step from the old tick to 300 is normally a step of
 * the camera that a hand cannot make in one frame, so the frame-epoch detector (src/ar/frame-epoch.ts) counts it as a shift of
 * its own, and a tap made inside that frame is read in the old pose, or across the step, which the sampler refuses
 * (`trackingWasDisturbed`, src/ar/tap-sampling.ts). So the helper waits for three frames before it returns, as freezeMock() does
 * in mock-two-point-calibration.spec.ts with a pause. The shift is no harm to the test that uses this: it is about a calibration
 * that ran across a shift. This one comes before mark 1 is set.
 */
async function holdStill(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as Record<string, { freezeAt(n: number): number }>)['XR8']!.freezeAt(300))
  await waitForMockFrames(page, 3)
}

/**
 * Freeze the mock's scripted camera where it is, with no step, for a calibration that has to stay in one frame.
 *
 * `holdStill()` seeks, and a seek inside a calibration that is running is a frame shift: this test's first scan would run across
 * a shift it did not put in. Pinning the session before its first frame is no way round it (see the header: its floor never
 * locks). So the camera is frozen after the floor has locked, at a tick where the mock's walk is at the camera's x now. The mock
 * cannot be asked which tick it is at, so this tries each tick of a full cycle of the walk (it repeats about every 471 ticks) and
 * keeps the one whose camera x is nearest: a hit test through the middle of the screen reports it, since the screen's x maps to
 * the world's as `(x - 0.5) * 4`. All of it is one call of the page's script, in which the mock emits no frame, so the app sees
 * the last seek only: a step of some millimetres in x and at most 6 cm in height, which is no shift. Waits for three frames, as
 * `holdStill()` does, for the provider to take the frozen pose.
 */
async function freezeInPlace(page: Page): Promise<void> {
  const gapM = await page.evaluate(() => {
    const xr8 = (window as unknown as Record<string, {
      freezeAt(n: number): number
      XrController: { hitTest(x: number, y: number): Array<{ position: { x: number } }> }
    }>)['XR8']!
    const cameraX = (): number => xr8.XrController.hitTest(0.5, 0.5)[0]!.position.x
    const now = cameraX()
    // From tick 12 on, the mock's tracking is NORMAL and a hit test answers; its walk repeats about every 471 ticks.
    let best = 12
    let bestGapM = Number.POSITIVE_INFINITY
    for (let tick = 12; tick <= 600; tick++) {
      xr8.freezeAt(tick)
      const gap = Math.abs(cameraX() - now)
      if (gap < bestGapM) {
        best = tick
        bestGapM = gap
      }
    }
    xr8.freezeAt(best)
    return bestGapM
  })
  expect(gapM, "some tick of the mock's walk is at the camera's x of now").toBeLessThan(0.05)
  await waitForMockFrames(page, 3)
}

/**
 * Tap the AR canvas at normalised coordinates. The tap has to reach the camera: not the calibration card or its well, which
 * take their own taps, not the sheet or the check's card and not the HUD. A tap that would land on any of them fails here,
 * by name, rather than later as a mark that was never set.
 */
async function tapCanvas(page: Page, nx: number, ny: number): Promise<void> {
  const box = await page.locator('canvas').first().boundingBox()
  if (!box) throw new Error('no AR canvas')
  const x = box.x + box.width * nx
  const y = box.y + box.height * ny
  const under = await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!)
    return el instanceof HTMLCanvasElement ? null : el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${el.className}` : 'nothing'
  }, [x, y])
  if (under) throw new Error(`the tap at (${nx}, ${ny}) lands on ${under}, not the camera`)
  await page.mouse.click(x, y)
  await page.waitForTimeout(800)
}

/**
 * Two floor points the mock reads 1 m either side of the camera, so they are 2 m apart (over the 1 m the commit asks for)
 * and each is under 3 m from the camera (the farthest a check's tap is read from, src/ar/tap-sampling.ts). The row is
 * above the well that Cancel fills while marks are left (80 px at the foot, from 0.89 of this 720 px page down). A row
 * higher up than 0.85 would put the marks over the 3 m.
 */
const MARK_1_AT = { x: 0.25, y: 0.87 }
const MARK_2_AT = { x: 0.75, y: 0.87 }

const status = (page: Page) => page.locator('#project-calibration-status')
const commit = (page: Page) => page.locator('#project-calibration-commit')

/**
 * Leave both marks (A16) unnamed and Start the walk. Mark 1's Next is `#project-calibration-confirm`, mark 2's is
 * `#project-calibration-named`; leaving marks never opens a check step by itself, so the done card follows mark 2's Next.
 * Unnamed marks save as "Mark 1" and "Mark 2".
 */
async function leaveBothMarks(page: Page, placeName: string): Promise<void> {
  await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'marks')
  await tapCanvas(page, MARK_1_AT.x, MARK_1_AT.y)
  await expect(status(page)).toHaveText(markSet(1), { timeout: 15_000 })
  await page.locator('#project-calibration-confirm').click()
  await tapCanvas(page, MARK_2_AT.x, MARK_2_AT.y)
  await expect(status(page)).toHaveText(markSet(2), { timeout: 15_000 })
  await page.locator('#project-calibration-named').click()
  await expect(status(page)).toHaveText(bothSet(placeName))
  await expect(commit(page)).toHaveText(MARKS_COPY.startWalk)
  await expect(commit(page)).toBeEnabled()
  await commit(page).click()
  await expect(page.locator(CALIB)).toHaveCount(0)
}

/**
 * Find both of a place's marks (A25). The marks here were never named, so they are asked for by number. A place that stores no
 * check point (every one here) is not asked for one: the tap on mark 2 lines the walk up and the card goes.
 */
async function findBothMarks(page: Page): Promise<void> {
  await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
  await tapCanvas(page, MARK_1_AT.x, MARK_1_AT.y)
  await expect(status(page)).toHaveText(markFound(1, null), { timeout: 15_000 })
  await tapCanvas(page, MARK_2_AT.x, MARK_2_AT.y)
  await expect(page.locator(CALIB)).toHaveCount(0, { timeout: 15_000 })
}

// ── What the page sends the server ──────────────────────────────────────────────────────────────────

type Sidecar = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

/** The `metadata` part of a multipart upload body: the sidecar the server stores, as text between the boundaries. */
function metadataFrom(body: string): Sidecar | null {
  const at = body.indexOf('name="metadata"')
  if (at < 0) return null
  const start = body.indexOf('\r\n\r\n', at)
  if (start < 0) return null
  const end = body.indexOf('\r\n--', start + 4)
  try {
    return JSON.parse(body.slice(start + 4, end < 0 ? undefined : end)) as Sidecar
  } catch {
    return null
  }
}

/** Every scan the page uploads from now on, its sidecar parsed. The request goes on to the real server. */
async function captureUploads(page: Page): Promise<Sidecar[]> {
  const uploads: Sidecar[] = []
  await page.route('**/upload-scan', async (route) => {
    const metadata = metadataFrom(route.request().postDataBuffer()?.toString('utf8') ?? '')
    if (metadata) uploads.push(metadata)
    await route.continue()
  })
  return uploads
}

interface EntrySummary {
  sessionId: string
  status: string
  scanFilename: string | null
  calibrationMethod: string | null
  calibrationStatus: string | null
  /** What the calibration was checked by: set only when a visit was compared with the Place's stored points (`ScanCalibration.checkedBy`). */
  calibrationCheckedBy: string | null
}

/** The Place's scan entries in the phone's own database, oldest first: the bookkeeping the export reads its calibration from. */
async function scanEntries(page: Page, projectId: string): Promise<EntrySummary[]> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('ci-xr-projects')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const rows = await new Promise<Array<Record<string, any>>>((resolve, reject) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const request = db.transaction('scans', 'readonly').objectStore('scans').getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    db.close()
    return rows
      .filter((row) => row['projectId'] === id)
      .sort((a, b) => a['capturedAt'] - b['capturedAt'])
      .map((row) => ({
        sessionId: row['sessionId'],
        status: row['status'],
        scanFilename: row['scanFilename'] ?? null,
        calibrationMethod: row['calibration']?.method ?? null,
        calibrationStatus: row['calibration']?.status ?? null,
        calibrationCheckedBy: row['calibration']?.checkedBy ?? null,
      }))
  }, projectId)
}

/** The mock engine's frame-shift hook, from a script. */
async function jumpAt(page: Page, tick: number | null): Promise<void> {
  await page.evaluate((target) => (window as unknown as { XR8: { jumpAt(t: number | null): void } }).XR8.jumpAt(target), tick)
}

const button = (page: Page, action: string) => page.locator(`${BANNER} button[data-action="${action}"]`)

/**
 * The frame-shift sheet (A25c1): its title and line, Keep going over Save this part, then line up again, the two the same
 * size because it is not known whether anything moved.
 */
async function expectShiftSheet(page: Page): Promise<void> {
  await expect(page.locator(BANNER)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(BANNER)).toHaveAttribute('data-shape', 'sheet')
  await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(SHIFT_TITLE)
  await expect(page.locator(`${BANNER} .reanchor-detail`)).toHaveText(SHIFT_BODY)
  await expect(page.locator(`${BANNER} button`)).toHaveText([KEEP_GOING_LABEL, REANCHOR_LABEL])
  await expect(button(page, 'keep')).toHaveAttribute('data-primary', 'false')
  await expect(button(page, 'reanchor')).toHaveAttribute('data-primary', 'false')
}

/** Shuts More and waits until it has left the page, so the next tap reaches the camera. */
async function closeMore(page: Page): Promise<void> {
  await page.locator('dialog.fp-more-sheet .fp-sheet-close').click()
  await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
}

/**
 * Whether More offers Check it lines up. More builds its rows each time it opens, from `ReanchorFlow.checkOffered` (a
 * lined-up walk that is watching), so this opens it, reads the row and shuts it again, until the answer is `offered`.
 */
async function expectCheckOffered(page: Page, offered: boolean): Promise<void> {
  await expect(async () => {
    await openScanMore(page)
    const rows = await page.locator(CHECK).count()
    await closeMore(page)
    expect(rows, offered ? 'More offers Check it lines up' : 'More does not offer Check it lines up').toBe(offered ? 1 : 0)
  }).toPass({ timeout: 10_000 })
}

/** Starts a check from More's row. More shuts as the row is pressed. The check's taps go to the camera. */
async function startCheck(page: Page): Promise<void> {
  await openScanMore(page)
  await page.locator(CHECK).click()
  await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
}

test.describe('one scan, one frame', () => {
  test.setTimeout(240_000)

  test('a shift after the marks are left puts the sheet up; Save this part ends the scan and the next one finds mark 1 again; Check it lines up measures the next shift', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const place = await createPlace(request, 'flow')
    try {
      const uploads = await captureUploads(page)
      // The shutter shows only with Auto photos off (decision 6 of wave 29), and this walk taps it.
      await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
      // This calibration is the one that sets the Place's frame, so its floor has to lock, and the mock has to walk for that. Frozen
      // after that, where it is: the calibration's geometry is then exact, and nothing shifts until the script says so.
      await startArWithPlace(page, place.id, '')
      await leaveMarks(page)
      await reachMark1OnLockedFloor(page)
      await freezeInPlace(page)
      await leaveBothMarks(page, place.name)
      await expect(async () => {
        const saved = (await (await request.get('/projects')).json() as { projects?: Array<Record<string, any>> } | Array<Record<string, any>>) // eslint-disable-line @typescript-eslint/no-explicit-any
        const projects = Array.isArray(saved) ? saved : (saved.projects ?? [])
        const frame = projects.find((p) => p['projectId'] === place.id)?.['spatialFrame']
        expect(frame?.method).toBe('two-point-ground')
        expect(frame?.pointLabels, 'marks left unnamed save by their numbers').toEqual(['Mark 1', 'Mark 2'])
      }).toPass({ timeout: 20_000 })

      // Calibrated, recording, and nothing has happened: nothing is asked, and Check it lines up is on offer.
      await expect(page.locator(BANNER)).toBeHidden()
      await expectCheckOffered(page, true)

      // ── The runtime's frame shifts by a metre ──────────────────────────────────────────────────
      // From tick 0 on: the mock is frozen at whatever tick its walk had got to, so the shift is on at once.
      await jumpAt(page, 0)
      await expectShiftSheet(page)
      await expectCheckOffered(page, false)
      // The HUD says so as well, and a scan that is held is not shown as ready, whatever it holds so far.
      await expect(page.locator('#camera-hud .fp-coach-hint')).toContainText('Recording paused', { timeout: 10_000 })
      await expect(page.locator('#camera-hud')).not.toHaveAttribute('data-verdict', 'ready')
      // Nothing is added to the scan while the choice is open: a capture is turned away in words.
      await page.click('#capture-btn')
      await expect(page.locator('#status-text')).toContainText(CAPTURE_HELD_TEXT)

      // ── Save this part, then line up again ─────────────────────────────────────────────────────
      await button(page, 'reanchor').click()
      await page.locator(CALIB).waitFor({ state: 'attached', timeout: 60_000 })
      // The calibration opened again to find the marks the first scan left. It asks for mark 1 again.
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.findFirst)
      await expect(status(page)).toHaveText(MARKS_COPY.findAgain)
      await expect(page.locator(BANNER)).toBeHidden()

      // The scan that ended was saved through the export it already has, with the sidecar a scan in one epoch should carry.
      expect(uploads).toHaveLength(1)
      expect(uploads[0]!['frameEpochs']).toMatchObject({ baseEpoch: 0, calibrationEpoch: 0, currentEpoch: 1, mixedEpochs: false, jumpCount: 1 })
      expect(uploads[0]!['calibrationMethod']).toBe('two-point-ground')
      expect(uploads[0]!['qualitySummary'].frameShifts, 'ended at the interruption: nothing was recorded after it').toBe(0)

      await reachMark1(page)
      // Past the floor gate the card still asks for mark 1 again, not by its name.
      await expect(status(page)).toHaveText(MARKS_COPY.findAgain)
      await findBothMarks(page)
      // The second scan is calibrated in the epoch the runtime moved to, and is watched as the first was.
      await expect(page.locator(BANNER)).toBeHidden()
      await expectCheckOffered(page, true)
      await expect(async () => {
        const entries = await scanEntries(page, place.id)
        expect(entries, 'a second entry').toHaveLength(2)
        expect(new Set(entries.map((entry) => entry.sessionId)).size, 'with a session of its own').toBe(2)
        // The first scan compared nothing (it set the Place's pair), so it has no `checkedBy`.
        expect(entries[0]).toMatchObject({ status: 'ready', calibrationMethod: 'two-point-ground', calibrationStatus: 'provisional', calibrationCheckedBy: null })
        expect(entries[0]!.scanFilename).toBeTruthy()
        // The second was measured against that pair, as a later room is: `checkedBy` says so. It found two marks against a pair
        // with no check point, which compares the spacing and nothing else, and a distance check is never `'verified'` (only a fit of
        // three or more points is: `verifyTwoPoint`, src/world/frame-fit.ts), so it is `'provisional'` with `checkedBy: 'separation'`.
        // Its floor check was bypassed too (a frozen mock cannot lock a floor), which caps a commit at `'provisional'` by itself
        // (`committedStatus`, src/ar/ground-gate.ts).
        expect(entries[1]).toMatchObject({ calibrationMethod: 'two-point-ground', calibrationStatus: 'provisional', calibrationCheckedBy: 'separation' })
      }).toPass({ timeout: 15_000 })

      // ── Another shift, the other way: Keep going, then Check it lines up ───────────────────────
      await jumpAt(page, null)
      await expectShiftSheet(page)
      await button(page, 'keep').click()
      await expect(page.locator(BANNER)).toBeHidden()
      // Kept through: the scan carries on, and stays marked for review.
      await expect(page.locator('#camera-hud')).not.toHaveAttribute('data-verdict', 'ready', { timeout: 10_000 })
      await expectShiftRecorded(page)

      // The check is a card, not the sheet. It asks for mark 1 with the photo the first scan took of it.
      await startCheck(page)
      await expect(page.locator(BANNER)).toHaveAttribute('data-shape', 'card')
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(TAP_MARK_1_TEXT)
      await expect(page.locator(`${BANNER} .reanchor-photo img`)).toBeVisible({ timeout: 15_000 })
      await tapCanvas(page, MARK_1_AT.x, MARK_1_AT.y)
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(TAP_MARK_2_TEXT, { timeout: 15_000 })
      await tapCanvas(page, MARK_2_AT.x, MARK_2_AT.y)
      // The shift was a metre along Z. That is where the re-tap of mark 1 landed: past the check's limits.
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(checkAnswer(1, true), { timeout: 15_000 })
      await expect(page.locator(`${BANNER} button`)).toHaveText([REANCHOR_LABEL, KEEP_GOING_LABEL])
      await expect(button(page, 'reanchor')).toHaveAttribute('data-primary', 'true')

      // ── Save this part from the check: the second scan ends with the check in its sidecar ──────
      await button(page, 'reanchor').click()
      await page.locator(CALIB).waitFor({ state: 'attached', timeout: 60_000 })
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await expect(status(page)).toHaveText(MARKS_COPY.findAgain)
      expect(uploads).toHaveLength(2)
      const second = uploads[1]!
      expect(second['frameEpochs'].calibrationEpoch).toBe(1)
      expect(second['frameEpochs'].closures).toHaveLength(1)
      const closure = second['frameEpochs'].closures[0]
      // The card no longer reads out the turn. The sidecar still measures it: none.
      expect(closure.translationM).toBeCloseTo(1, 2)
      expect(closure.yawDeg).toBeCloseTo(0, 1)
      expect(closure.points).toBe(2)
      expect(closure.exceeded).toBe(true)
      expect(closure.limits.basis).toBe('adopted, not measured')
      expect(closure.taps).toHaveLength(2)
      expect(second['qualitySummary'].status).toBe('needs-review')
      expect(second['qualitySummary'].recommendations).toContain('A drift check found a gap: parts may be shifted')

      // The person may go on without lining the next scan up: it has no calibration, so nothing is offered for it.
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.skip)
      await page.locator('#project-calibration-skip').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expectCheckOffered(page, false)
      await expect(page.locator(BANNER)).toBeHidden()
      expect(pageErrors, 'the page threw nothing').toEqual([])
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('?mockJumpAt: a shift while a later room was finding its marks is put to the person once they are found and Keep going leaves the scan marked for review', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const place = await createPlace(request, 'mockjump')
    try {
      await storeFrame(request, place.id)
      // Frozen from its first frame, so the geometry of the calibration is exact; the script moves it once.
      await startArWithPlace(page, place.id, '&mockFreeze=300')
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find')
      await expect(page.locator('#project-calibration-title')).toHaveText(MARKS_COPY.findFirst)
      await reachMark1(page)
      // The stored marks have no names, so mark 1 is asked for by its number.
      await expect(status(page)).toHaveText(findMark(1, null))
      // The runtime's frame moves while the marks are not yet found, so the calibration began in the epoch before it.
      await jumpAt(page, 300)
      await page.waitForTimeout(3_000)
      // The floor under the new epoch may need a moment: the stage is waited for again, as at the start.
      await reachMark1(page)
      await findBothMarks(page)

      // The shift came between the start of the flow and its commit, so it counts against the calibration: asked at once. The
      // Place's saved points are older than this calibration, so a re-anchor is measured against something else.
      await expectShiftSheet(page)
      await expectCheckOffered(page, false)

      await button(page, 'keep').click()
      await expect(page.locator(BANNER)).toBeHidden()
      await expectCheckOffered(page, true)
      await expect(page.locator('#camera-hud')).not.toHaveAttribute('data-verdict', 'ready', { timeout: 10_000 })
      await expectShiftRecorded(page)
      expect(pageErrors, 'the page threw nothing').toEqual([])
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a shift under the Finish sheet: nothing after it is saved, and Keep scanning puts the choice to the person', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const place = await createPlace(request, 'finish')
    try {
      await storeFrame(request, place.id)
      await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
      // Photos stay with the server until the test lets them go, so Finish has one still being read.
      let answerPhotos = (): void => {}
      const answered = new Promise<void>((resolve) => { answerPhotos = resolve })
      await page.route('**/infer*', async (route) => { await answered; await route.continue() })
      await startArWithPlace(page, place.id, '&mockFreeze=300')
      await reachMark1(page)
      await findBothMarks(page)
      await page.click('#capture-btn')

      // The sheet is up and the frame moves: the choice isn't put over it. Keep scanning goes on with the walk, so it is put then.
      const sheet = await openFinish(page)
      await expect(sheet).toContainText('Finding objects in 1 photo.', { timeout: 10_000 })
      await jumpAt(page, 0)
      await expect(page.locator(BANNER)).toHaveAttribute('data-kind', 'interruption', { timeout: 20_000 })
      await expect(sheet).toBeVisible()
      await keepScanning(page)
      await expectShiftSheet(page)
      await button(page, 'keep').click()
      await expect(page.locator(BANNER)).toBeHidden()

      answerPhotos()
      expect(pageErrors, 'the page threw nothing').toEqual([])
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('a shift during queued recognition: the save goes on, and its scan holds nothing from after the shift', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const place = await createPlace(request, 'finish-wait')
    try {
      await storeFrame(request, place.id)
      const uploads = await captureUploads(page)
      await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
      let answerPhotos = (): void => {}
      const answered = new Promise<void>((resolve) => { answerPhotos = resolve })
      await page.route('**/infer*', async (route) => { await answered; await route.continue() })
      await startArWithPlace(page, place.id, '&mockFreeze=300')
      await reachMark1(page)
      await findBothMarks(page)
      await page.click('#capture-btn')
      const sheet = await openFinish(page)
      await sheet.getByRole('button', { name: 'Save room', exact: true }).click({ timeout: 10_000 })
      await jumpAt(page, 0)
      await expect(page.locator(BANNER)).toHaveAttribute('data-kind', 'interruption', { timeout: 20_000 })

      // The walk is over, so there is nothing to keep going with: the photo is read and the scan is saved, unasked.
      answerPhotos()
      await expect.poll(() => uploads.length, { timeout: 30_000 }).toBe(1)
      const saved = uploads[0]!
      expect(saved['frameEpochs']).toMatchObject({ currentEpoch: 1, mixedEpochs: false, jumpCount: 1 })
      expect(saved['frameEpochs'].epochs.map((epoch: Sidecar) => epoch['pointCount'] > 0), 'points from before the shift only').toEqual([true, false])
      expect(saved['qualitySummary'].frameShifts, 'not marked as moved').toBe(0)
      expect(saved['qualitySummary'].detectionCount, 'with the things in the photo it waited for').toBeGreaterThan(0)
      expect(pageErrors, 'the page threw nothing').toEqual([])
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('?mockJumpAt: marks left across a shift are the Place\'s saved points themselves, so no re-anchor is offered against them', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const place = await createPlace(request, 'mockjump-first')
    try {
      // The scripted camera is a metre further along Z from tick 75 (2.5 s in), while the ground is still being mapped.
      await startArWithPlace(page, place.id, '&mockJumpAt=75')
      await leaveMarks(page)
      // This calibration sets the Place's frame (it is what is asserted below), so its floor has to lock: a commit that bypassed the
      // floor check writes none. The shift starts the floor's fit again in the new epoch (src/scene/pointcloud.ts), so the lock comes
      // some seconds after it; the override is not pressed.
      await reachMark1OnLockedFloor(page)
      // Leaving marks compares nothing, so the moving camera does not matter to its outcome. The two taps are the pair every
      // other test here places: inside the range a tap is read from (src/ar/tap-sampling.ts), which 0.86 was not.
      await holdStill(page)
      await leaveBothMarks(page, place.name)

      // The shift came between the start of the flow and its commit, and this calibration made the saved points: they may be
      // shifted, and a re-anchor would be measured against them. The person is told and nothing is held.
      await expect(page.locator('#status-text')).toContainText(FRAME_SET_ACROSS_SHIFT_WARNING, { timeout: 20_000 })
      await expect(page.locator(BANNER)).toBeHidden()
      await expectCheckOffered(page, true)
      await expect(page.locator('#camera-hud')).not.toHaveAttribute('data-verdict', 'ready', { timeout: 10_000 })
      await expectShiftRecorded(page)
      expect(pageErrors, 'the page threw nothing').toEqual([])
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('without a calibration nothing is asked and nothing is offered', async ({ page }) => {
    // A page that holds no place selection and names none: Home shows the Home a first save will create, so the walk has
    // no Place, no calibration and no frame to have moved from.
    await page.goto('/?mock=xr8&mockJumpAt=90')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    // Points are coming in, which a calibration would have held: none was asked for.
    await expect(page.locator(CALIB)).toHaveCount(0)
    // The shift happens and the scan counts it, and the person is not asked.
    await expectShiftRecorded(page, 20_000)
    await expect(page.locator(BANNER)).toBeHidden()
    await expectCheckOffered(page, false)
  })
})
