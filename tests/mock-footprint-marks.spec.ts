/**
 * Marks as a walk begins (docs/factory/29-footprint-redesign/0010): the design's A16 and A25 over the scripted XR8
 * mock at the design's 411 x 960. A place with no marks offers them; Leave marks asks for two taps with their names and
 * Cancel goes back to the offer; a later walk in the place finds them and says it lined up. The flow underneath is
 * today's calibration (src/ar/project-calibration.ts), whose mechanics tests/mock-two-point-calibration.spec.ts covers.
 *
 * The mock maps a tap at (x, y) to the floor at x' = (x - 0.5) * 4 m and, for y over 0.833, on the floor 1.5 m under
 * the camera. At y 0.88 a tap is above the Cancel well and inside the 3 m a tap is read from for x from 0.29 to 0.71.
 * A later room keeps the footprint panel, which covers x up to 0.36 on that row. Marks at 0.40 and 0.70 are 1.2 m
 * apart. A tap at 0.55 is 0.6 m from mark 1, past the 0.35 m within which a tap picks mark 1 up to move it.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { addressLookupHost } from '../src/geo/geocode-consent'
import { MARKS_COPY } from '../src/ui/fp/marks-copy'
import { openScanMore } from './support/scan-more'

const CALIB = '#project-calibration'
const LAT = 35.00466
const LNG = -116.00159
const ROW = 0.88
const MARK_1 = 0.40
const MARK_2 = 0.70
const TOO_CLOSE = 0.55

test.use({ viewport: { width: 411, height: 960 } })

test.beforeEach(async ({ context }) => {
  await context.addInitScript((key) => window.localStorage.setItem(key, '1'), ONBOARDING_KEY)
  await context.addInitScript(([key, answer]) => window.localStorage.setItem(key!, answer!), [GEOCODE_CONSENT_KEY, JSON.stringify({ host: addressLookupHost({ provider: 'opencage', via: 'direct' }), allowed: false })] as const)
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation({ latitude: LAT, longitude: LNG })
})

const BANNER = '#reanchor-banner'
const bannerButton = (page: Page, action: string) => page.locator(`${BANNER} button[data-action="${action}"]`)

/** Check it lines up, from More's row (A14): More shuts as it is pressed and the check's taps go to the camera. */
async function startCheck(page: Page): Promise<void> {
  await openScanMore(page)
  await page.locator('dialog.fp-more-sheet #check-lines-up-btn').click()
  await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
}

/** The mock's runtime frame moves a metre along Z from `tick` on, or back with null: a frame shift. */
async function jumpAt(page: Page, tick: number | null): Promise<void> {
  await page.evaluate((target) => (window as unknown as { XR8: { jumpAt(t: number | null): void } }).XR8.jumpAt(target), tick)
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

async function createPlace(request: APIRequestContext, label: string): Promise<{ id: string, name: string }> {
  const name = `zz-marks-${label}-${Date.now()}`
  const res = await request.post('/projects', {
    data: { name, placeType: 'room', geoPose: { lat: LAT, lng: LNG, altitudeM: null, bearing: null, accuracyM: 5 } },
  })
  expect(res.ok(), `POST /projects failed: ${res.status()}`).toBeTruthy()
  const body = await res.json()
  return { id: body.project?.projectId ?? body.projectId, name }
}

async function deletePlace(request: APIRequestContext, id: string): Promise<void> {
  await request.delete(`/projects/${id}`).catch(() => {})
}

/** Scan a room in the place, from a link that chooses it, until the card is up. */
async function walkIn(page: Page, place: { id: string, name: string }): Promise<void> {
  await page.goto(`/?mock=xr8&project=${encodeURIComponent(place.id)}`)
  await page.waitForFunction(() => !(document.getElementById('start-ar-btn') as HTMLButtonElement | null)?.disabled, null, { timeout: 30_000 })
  await expect(page.locator('#home-place-name')).toHaveText(place.name, { timeout: 60_000 })
  await page.click('#start-ar-btn')
  await page.locator(CALIB).waitFor({ state: 'attached', timeout: 30_000 })
}

/**
 * Past the floor gate, then hold the camera still where it is. The floor has to lock: a mark set anyway, with the floor
 * not checked, never writes the place's marks, and a later room would have nothing to find.
 */
async function reachMark1(page: Page): Promise<void> {
  await expect(page.locator(CALIB)).toHaveAttribute('data-stage', 'landmark', { timeout: 60_000 })
  await freezeInPlace(page)
}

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
 * A person holds still while a tap is read; the mock's camera glides unless it is frozen. Frozen where it is, with no
 * step: a seek to another tick moves the camera metres in a frame, which the walk reads as a frame shift. As
 * mock-reanchor.spec.ts's freezeInPlace: try each tick of the walk's cycle and keep the one whose camera x is nearest now.
 */
async function freezeInPlace(page: Page): Promise<void> {
  const gapM = await page.evaluate(() => {
    const xr8 = (window as unknown as Record<string, {
      freezeAt(n: number): number
      XrController: { hitTest(x: number, y: number): Array<{ position: { x: number } }> }
    }>)['XR8']!
    const cameraX = (): number => xr8.XrController.hitTest(0.5, 0.5)[0]!.position.x
    const now = cameraX()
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

async function tap(page: Page, nx: number): Promise<void> {
  const box = await page.locator('canvas').first().boundingBox()
  if (!box) throw new Error('no AR canvas')
  const x = box.x + box.width * nx
  const y = box.y + box.height * ROW
  const under = await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!)
    return el instanceof HTMLCanvasElement ? null : el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${el.className}` : 'nothing'
  }, [x, y])
  if (under) throw new Error(`the tap at ${nx} lands on ${under}, not the camera`)
  await page.mouse.click(x, y)
  await page.waitForTimeout(800)
}

const plate = (page: Page) => ({
  step: page.locator('#project-calibration-eyebrow'),
  line: page.locator('#project-calibration-title'),
  hint: page.locator('#project-calibration-copy'),
})

/** Leave marks, both taps with their names, and Start the walk: the place then has marks. */
async function leaveMarks(page: Page): Promise<void> {
  await page.locator('#project-calibration-leave').click()
  await reachMark1(page)
  await tap(page, MARK_1)
  await page.locator('#project-calibration-label-input').fill('Door frame by the hall')
  await page.locator('#project-calibration-confirm').click()
  await tap(page, MARK_2)
  await page.locator('#project-calibration-label-input').fill('Corner of the hall cupboard')
  await page.locator('#project-calibration-named').click()
}

test.describe('Marks as a walk begins', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)

  test('A16: a place with no marks offers them; marks are tapped and named, Cancel goes back to the offer, and Start the walk saves them', async ({ page, request }) => {
    const place = await createPlace(request, 'leave')
    try {
      await walkIn(page, place)
      const card = page.locator(CALIB)
      await expect(card).toHaveAttribute('data-mode', 'offer')
      await expect(page.locator('#project-calibration-context')).toHaveText(`New room in ${place.name}`)
      await expect(page.locator('#project-calibration-offer-title')).toHaveText(`Line up the rooms in ${place.name}?`)
      await expect(page.locator('#project-calibration-offer')).toContainText(MARKS_COPY.offerBody)
      await expect(page.locator('#project-calibration-leave')).toHaveText(MARKS_COPY.leaveMarks)
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.notNow)
      // The coach waits for the answer.
      await expect(page.locator('#camera-hud .fp-coach')).toBeHidden()
      await shot(page, 'A16-offer')

      await page.locator('#project-calibration-leave').click()
      await expect(card).toHaveAttribute('data-mode', 'marks')
      await expect(plate(page).step).toHaveText('Mark 1 of 2')
      await expect(plate(page).line).toHaveText(MARKS_COPY.mark1Line)
      await expect(plate(page).hint).toHaveText(MARKS_COPY.mark1Hint)
      await expect(page.locator('#project-calibration-cancel')).toHaveText(MARKS_COPY.cancel)
      // Leaving marks, the footprint and the well give way to Cancel.
      await expect(page.locator('#camera-hud .fp-cam-panel')).toBeHidden()
      await reachMark1(page)
      await expect(page.locator('#project-calibration-ring')).toBeVisible()
      await shot(page, 'A16a-mark-1')

      await tap(page, MARK_1)
      await expect(page.locator('#project-calibration-status')).toHaveText('Mark 1 set. Name it so you can find it again.')
      // The plate keeps the step while the mark is named.
      await expect(plate(page).line).toHaveText(MARKS_COPY.mark1Line)
      await expect(page.locator('#project-calibration-label-input')).toHaveAttribute('placeholder', MARKS_COPY.namePlaceholder)
      await expect(page.locator('#project-calibration-confirm')).toHaveText(MARKS_COPY.next)
      await shot(page, 'A16a-name-mark-1')
      await page.locator('#project-calibration-label-input').fill('Door frame by the hall')
      await page.locator('#project-calibration-confirm').click()

      await expect(plate(page).step).toHaveText('Mark 2 of 2')
      await expect(plate(page).line).toHaveText(MARKS_COPY.mark2Line)
      await shot(page, 'A16b1-mark-2')

      await tap(page, TOO_CLOSE)
      await expect(plate(page).line).toHaveText("That's 0.6 m from mark 1. Walk a bit further.")
      await expect(plate(page).hint).toHaveText(MARKS_COPY.tooCloseHint)
      await shot(page, 'A16b2-too-close')

      await tap(page, MARK_2)
      await expect(page.locator('#project-calibration-status')).toHaveText('Mark 2 set. Name it so you can find it again.')
      await page.locator('#project-calibration-label-input').fill('Corner of the hall cupboard')
      await page.locator('#project-calibration-named').click()
      await expect(page.locator('#project-calibration-status')).toHaveText(`Both marks are set. Later rooms in ${place.name} line up with them.`)
      await expect(page.locator('#project-calibration-commit')).toHaveText(MARKS_COPY.startWalk)
      await expect(page.locator('#project-calibration-check')).toHaveText(MARKS_COPY.addThird)
      // A16b4 has no plate and no Cancel. Today's one-point fallback stays as a text button (0010's open question).
      await expect(page.locator('#project-calibration-plate')).toBeHidden()
      await expect(page.locator('#project-calibration-cancel')).toBeHidden()
      await shot(page, 'A16b4-both-set')

      await page.locator('#project-calibration-check').click()
      await expect(plate(page).step).toHaveText(MARKS_COPY.mark3Step)
      await expect(plate(page).line).toHaveText(MARKS_COPY.mark3Line)
      await shot(page, 'A16b5-third-mark')

      // Cancel, on any step: back to the offer, with nothing kept.
      await page.locator('#project-calibration-cancel').click()
      await expect(card).toHaveAttribute('data-mode', 'offer')

      await leaveMarks(page)
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(page.locator('#camera-hud .fp-coach')).toBeVisible()

      await expect(async () => {
        const after = await (await request.get('/projects')).json()
        const saved = (after.projects ?? after).find((p: { projectId: string }) => p.projectId === place.id)
        expect(saved?.spatialFrame?.method).toBe('two-point-ground')
        expect(saved?.spatialFrame?.pointLabels).toEqual(['Door frame by the hall', 'Corner of the hall cupboard'])
      }).toPass({ timeout: 15_000 })

      // A25: the next walk in the place finds the marks, with their photos, and says it lined up.
      await walkIn(page, place)
      await expect(card).toHaveAttribute('data-mode', 'find')
      await expect(plate(page).step).toHaveText(`New room in ${place.name}`)
      await expect(plate(page).line).toHaveText(MARKS_COPY.findFirst)
      await reachMark1(page)
      await expect(page.locator('#project-calibration-status')).toHaveText('Find mark 1: Door frame by the hall. Tap the floor at its foot.')
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.skip)
      await expect(page.locator('#project-calibration-cost')).toHaveText(MARKS_COPY.skipCost)
      await expect(page.locator('#project-calibration-label-field')).toBeHidden()
      await expect(page.locator('#project-calibration-reference-figure img')).toBeVisible({ timeout: 15_000 })
      await shot(page, 'A25-finding-the-marks')

      // One tap and the card moves on: nothing else to press (A25).
      await tap(page, MARK_1)
      await expect(page.locator('#project-calibration-status')).toHaveText('Mark 1 found. Now find mark 2: Corner of the hall cupboard.')
      await expect(page.locator('#project-calibration-confirm')).toBeHidden()
      await expect(page.locator('#project-calibration-reference-figure img')).toBeVisible({ timeout: 15_000 })
      await shot(page, 'A25b1-mark-1-found')
      // And one on mark 2 lines the walk up: there is no Start the walk on a later room (A25b2).
      await tap(page, MARK_2)
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(page.locator('#camera-hud .fp-cam-lined')).toHaveText(`Lined up with ${place.name}`)
      // Two marks matched by their distance apart: lined up, and nothing read as a shift.
      await expect(page.locator('#reanchor-banner')).toBeHidden()
      // The later room keeps the marks' names, which it asked for by name and never offered to change.
      await expect(async () => {
        const after = await (await request.get('/projects')).json()
        const saved = (after.projects ?? after).find((p: { projectId: string }) => p.projectId === place.id)
        expect(saved?.spatialFrame?.pointLabels).toEqual(['Door frame by the hall', 'Corner of the hall cupboard'])
      }).toPass({ timeout: 15_000 })
      await shot(page, 'A25b2-lined-up')

      // A25c3: Check it lines up with nothing moved. The card asks for mark 1 with its photo, then mark 2 (our words).
      await startCheck(page)
      await expect(page.locator(BANNER)).toHaveAttribute('data-shape', 'card')
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(MARKS_COPY.checkAsk)
      await expect(page.locator(`${BANNER} .reanchor-photo img`)).toBeVisible({ timeout: 15_000 })
      await tap(page, MARK_1)
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText('Tap the floor at mark 2 again.', { timeout: 15_000 })
      await tap(page, MARK_2)
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText("Your tap landed 0 cm from mark 1. It's lined up.", { timeout: 15_000 })
      await expect(page.locator(`${BANNER} button`)).toHaveText([MARKS_COPY.keepGoing])
      await shot(page, 'A25c3-check-lined-up')
      await bannerButton(page, 'done').click()
      await expect(page.locator(BANNER)).toBeHidden()

      // A25c1: the phone loses its place. A sheet over the dimmed camera; nothing is added until a choice.
      await jumpAt(page, 0)
      await expect(page.locator(BANNER)).toBeVisible({ timeout: 20_000 })
      await expect(page.locator(BANNER)).toHaveAttribute('data-shape', 'sheet')
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText(MARKS_COPY.shiftTitle)
      await expect(page.locator(`${BANNER} .reanchor-detail`)).toHaveText(MARKS_COPY.shiftBody)
      await expect(page.locator(`${BANNER} button`)).toHaveText([MARKS_COPY.keepGoing, MARKS_COPY.saveAndLineUp])
      await shot(page, 'A25c1-phone-lost-its-place')
      await bannerButton(page, 'keep').click()
      await expect(page.locator(BANNER)).toBeHidden()

      // A25c2: Check it lines up after the shift finds it, and offers to save this part first.
      await startCheck(page)
      await tap(page, MARK_1)
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText('Tap the floor at mark 2 again.', { timeout: 15_000 })
      await tap(page, MARK_2)
      await expect(page.locator(`${BANNER} .reanchor-text`)).toHaveText('Your tap landed 1.0 m from mark 1. Parts of this walk have shifted.', { timeout: 15_000 })
      await expect(page.locator(`${BANNER} button`)).toHaveText([MARKS_COPY.saveAndLineUp, MARKS_COPY.keepGoing])
      await expect(bannerButton(page, 'reanchor')).toHaveAttribute('data-primary', 'true')
      await shot(page, 'A25c2-check-shifted')

      // Save this part: the walk so far is saved, and the next part finds mark 1 again.
      await bannerButton(page, 'reanchor').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'find', { timeout: 60_000 })
      await expect(page.locator('#project-calibration-status')).toHaveText(MARKS_COPY.findAgain, { timeout: 60_000 })
      await shot(page, 'A25-find-mark-1-again')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('A25b3: marks that do not match say so, with both marks and their names, and Try again goes back to mark 1', async ({ page, request }) => {
    // Left 1.24 m apart and found 1.02 m apart: 22 cm off, past the 16.8 cm two taps may differ by, and still over the 1 m minimum.
    const LEFT_2 = 0.71
    const FOUND_2 = 0.655
    const place = await createPlace(request, 'mismatch')
    try {
      await walkIn(page, place)
      await page.locator('#project-calibration-leave').click()
      await reachMark1(page)
      await tap(page, MARK_1)
      await page.locator('#project-calibration-label-input').fill('Door frame by the hall')
      await page.locator('#project-calibration-confirm').click()
      await tap(page, LEFT_2)
      await page.locator('#project-calibration-label-input').fill('Corner of the hall cupboard')
      await page.locator('#project-calibration-named').click()
      await page.locator('#project-calibration-commit').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(async () => {
        const after = await (await request.get('/projects')).json()
        const saved = (after.projects ?? after).find((p: { projectId: string }) => p.projectId === place.id)
        expect(saved?.spatialFrame?.referencePhotos?.headingMarker?.url).toBeTruthy()
      }).toPass({ timeout: 20_000 })

      await walkIn(page, place)
      const card = page.locator(CALIB)
      await expect(card).toHaveAttribute('data-mode', 'find')
      await reachMark1(page)
      await tap(page, MARK_1)
      await expect(page.locator('#project-calibration-status')).toHaveText('Mark 1 found. Now find mark 2: Corner of the hall cupboard.')
      await tap(page, FOUND_2)
      await expect(card).toHaveAttribute('data-stage', 'mismatch')
      await expect(plate(page).line).toHaveText(MARKS_COPY.findFirst)
      await expect(page.locator('#project-calibration-status')).toHaveText(MARKS_COPY.mismatch)
      const photos = page.locator('#project-calibration-mark-photos')
      await expect(photos.locator('figcaption')).toHaveText(['Door frame by the hall', 'Corner of the hall cupboard'])
      await expect(photos.locator('img').nth(0)).toBeVisible({ timeout: 15_000 })
      await expect(photos.locator('img').nth(1)).toBeVisible({ timeout: 15_000 })
      // The sentence and the photos say what to do: no distances and no Start the walk beside them.
      for (const id of ['separation', 'fit', 'chip', 'commit']) await expect(page.locator(`#project-calibration-${id}`)).toBeHidden()
      await expect(page.locator('#project-calibration-replace')).toHaveText(MARKS_COPY.tryAgain)
      await expect(page.locator('#project-calibration-skip')).toHaveText(MARKS_COPY.skip)
      await expect(page.locator('#project-calibration-cost')).toHaveText(MARKS_COPY.skipCost)
      await shot(page, 'A25b3-marks-dont-match')

      await page.locator('#project-calibration-replace').click()
      await expect(card).toHaveAttribute('data-stage', 'landmark')
      await expect(page.locator('#project-calibration-status')).toHaveText('Find mark 1: Door frame by the hall. Tap the floor at its foot.')
      await expect(photos).toBeHidden()
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('on a tablet the offer and Cancel keep to the middle and leave More in reach', async ({ page, request }) => {
    await page.setViewportSize({ width: 1376, height: 1032 })
    const place = await createPlace(request, 'tablet')
    const middle = async (selector: string): Promise<void> => {
      const box = (await page.locator(selector).boundingBox())!
      expect(box.width).toBeLessThanOrEqual(560)
      expect(Math.abs(box.x + box.width / 2 - 688)).toBeLessThan(2)
    }
    try {
      await walkIn(page, place)
      await middle('#project-calibration-leave')
      await page.locator('#project-calibration-leave').click()
      await middle('#project-calibration-cancel')
      await page.locator('#project-calibration-cancel').click()
      await expect(page.locator(CALIB)).toHaveAttribute('data-mode', 'offer')
    } finally {
      await deletePlace(request, place.id)
    }
  })

  test('Not now starts the walk at once, with no line about it', async ({ page, request }) => {
    const place = await createPlace(request, 'notnow')
    try {
      await walkIn(page, place)
      await page.locator('#project-calibration-skip').click()
      await expect(page.locator(CALIB)).toHaveCount(0)
      await expect(page.locator('#camera-hud .fp-coach')).toBeVisible()
      await expect(page.locator('.fp-toast')).toHaveCount(0)
    } finally {
      await deletePlace(request, place.id)
    }
  })
})
