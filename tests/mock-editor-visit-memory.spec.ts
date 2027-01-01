/** The production editor and two generated GLBs. Only Scan's HTTP boundary is mocked. */
import { test, expect, type Page } from '@playwright/test'
import sharp from 'sharp'
import { homeWorld, openSampleHome, ROOMS, sampleHome } from './support/sample-home'
import { openEditorTab } from './support/editor-page'
import { roomGlb } from './support/room-glb'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })

const earlierScan = 's-earlier'
const laterScan = 's-kitchen'
const revision = 'abcd'.repeat(8)
const reading = {
  status: 'available', revision, total: 2, differenceCount: 1, singleCount: 1, reviewCount: 0,
  earlier: { scan: earlierScan }, later: { scan: laterScan }, nextOffset: null,
  rows: [
    { id: 'table', label: 'Table', comparison: 'position-differs', distance: { value: 0.5, confidence: 'high' },
      earlier: { scan: earlierScan, targetId: earlierScan + ':table:lod' },
      later: { scan: laterScan, targetId: laterScan + ':table:lod' } },
    { id: 'fridge', label: 'Fridge', comparison: 'unobserved-earlier', distance: null, earlier: null,
      later: { scan: laterScan, targetId: laterScan + ':fridge:lod' } },
  ],
}
const path = '/worlds/project-home/visit-comparison'

async function kitchen(page: Page, viewer = false, extra = false) {
  const scans = homeWorld().scans as Record<string, unknown>[]
  // The scale bar covers every visible room. All sample room GLBs are authored in metres.
  for (const scan of scans) scan.scaleKind = 'metric'
  const end = scans.find(s => s.scanId === laterScan)!
  Object.assign(end, { calibrationFrameId: 'kitchen-reference', capturedAt: '2026-11-14T18:00:00Z' })
  scans.push({ ...end, scanId: earlierScan, name: 'First visit', filename: earlierScan + '.glb',
    glbUrl: '/scans/' + earlierScan + '.glb', capturedAt: '2026-11-08T18:00:00Z' })
  if (extra) scans.push({ ...end, scanId: 's-old', name: 'Before remodel', filename: 's-old.glb',
    glbUrl: '/scans/s-old.glb', capturedAt: '2026-11-01T18:00:00Z' })
  const members = viewer ? [{ memberId: 'viewer', role: 'viewer', token: 'viewer-key', createdAt: '2026-11-14T18:00:00Z' }] : []
  const { writes } = await sampleHome(page, { world: { scans, members },
    ...(viewer ? { share: { status: 403, json: { role: 'viewer', error: 'editor capability required' } } } : {}) })
  const table = ROOMS.find(r => r.scanId === laterScan)!.things[0]!
  if (extra) await page.route('**/scans/s-old.glb', route => route.fulfill({ contentType: 'model/gltf-binary',
    body: roomGlb([{ ...table, at: [-1, 0.38, 0] }]) }))
  await page.route('**/scans/s-earlier.glb', route => route.fulfill({ contentType: 'model/gltf-binary',
    body: roomGlb([{ ...table, at: [0.5, 0.38, 0] }]) }))
  await page.route('**' + path, route => route.fulfill({ json: reading }))
  await openSampleHome(page, viewer ? '&token=viewer-key' : '')
  await openEditorTab(page, 'scans', { room: 'Kitchen' })
  const fold = page.locator('#tab-scans .visit-memory')
  if (!viewer) {
    await fold.locator('summary').click()
    await expect(fold.getByLabel('Earlier visit')).toHaveValue(earlierScan)
    await expect(fold.getByLabel('Later visit')).toHaveValue(laterScan)
    await fold.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(fold).toContainText('0.5 m apart')
  }
  return { fold, writes }
}

test('dated visits pick the exact table on both scans without editing the Place', async ({ page }) => {
  const { fold, writes } = await kitchen(page)
  await expect(fold).toContainText('Later only')
  await expect(fold.getByRole('button', { name: 'Earlier · Fridge' })).toHaveCount(0)
  expect(writes).toEqual([{ method: 'POST', path, body: { earlierScan, laterScan, limit: 6, offset: 0 } }])
  await expect(fold).toContainText('high confidence')
  await expect(fold).toContainText('Movement unverified')
  await expect(page.locator('#scale-label')).not.toContainText('unit not checked')
  await page.screenshot({ path: test.info().outputPath('Compare.png') })
  for (const [name, scan] of [['Earlier', earlierScan], ['Later', laterScan]]) {
    const button = fold.getByRole('button', { name: name + ' · Table' })
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.scan-item.active')).toHaveAttribute('data-scan-id', scan)
    await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Table')
    await page.screenshot({ path: test.info().outputPath(name + '.png') })
  }
  expect(writes.map(w => w.path)).toEqual([path, path, path])
  expect(writes.at(-1)?.body).toMatchObject({ revision })
  await openEditorTab(page, 'scans', { room: 'Living room' })
  await expect(fold).toBeHidden()
  await expect(fold.locator('article')).toHaveCount(0)
})

test('scrubbing three dates isolates each 3D scan and restores the original layers', async ({ page }) => {
  const { fold, writes } = await kitchen(page, false, true)
  await page.route('**' + path, route => {
    if (route.request().postDataJSON().earlierScan !== 's-old') return route.fulfill({ json: reading })
    const table = { ...reading.rows[0], earlier: { scan: 's-old', targetId: 's-old:table:lod' },
      displacement: { kind:'displacement', version:1, unit:'m', status:'moved', reason:'above-error',
        distanceM:1, uncertaintyM:0.2 },
      distance: { value: 1, confidence: 'high' } }
    return route.fulfill({ json: { ...reading, earlier: { scan: 's-old' }, rows: [table, reading.rows[1]] } })
  })
  const slider = fold.getByRole('slider')
  await expect(slider).toHaveValue('2')
  const fridge = page.locator('.label3d:visible').filter({ hasText: /^Fridge$/i })
  await expect(fridge).toHaveCount(1)
  await slider.press('Home')
  await expect(fold).toContainText('1 of 3')
  await expect(fold).toContainText('1 m apart')
  await expect(fold).toContainText('Moved beyond measurement error')
  await expect(fridge).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('first-of-three.png') })
  await fold.getByRole('button', { name: 'Newer visit' }).click()
  await expect(fold).toContainText('Showing')
  await expect(fold).toContainText('2 of 3')
  await expect(fold).toContainText('0.5 m apart')
  await fold.getByRole('button', { name: 'Newer visit' }).click()
  await expect(fold).toContainText('3 of 3')
  await expect(fridge).toHaveCount(1)
  await fold.getByRole('button', { name: 'Show all visits' }).click()
  await expect(fold).toContainText('Showing all selected visits')
  await expect(page.locator('.label3d:not(.is-hidden)').filter({ hasText: /^Table$/i })).toHaveCount(3)
  await slider.press('Home')
  await expect(fold).toContainText('1 m apart')
  await fold.getByRole('button', { name: 'Earlier · Table' }).click()
  await expect(page.locator('.scan-item.active')).toHaveAttribute('data-scan-id', 's-old')
  await page.screenshot({ path: test.info().outputPath('earliest-object.png') })
  expect(writes.every(w => w.path === path)).toBe(true)
})

test('a stale sighting or revoked read loses its controls before any selection', async ({ page }) => {
  const { fold } = await kitchen(page)
  await page.route('**' + path, route => route.fulfill({ json: { ...reading, revision: 'bbbb'.repeat(8) } }), { times: 1 })
  await fold.getByRole('button', { name: 'Earlier · Table' }).click()
  await expect(fold).toContainText('The visits changed')
  await expect(fold.locator('article')).toHaveCount(0)
  await fold.getByRole('button', { name: 'Compare', exact: true }).click()
  await expect(fold).toContainText('Later only')
  await page.route('**' + path, route => route.fulfill({ status: 403, json: {} }))
  await fold.getByRole('button', { name: 'Later · Table' }).click()
  // The sample server has sign-in off (whoami is a 404) and the page opened with no link.
  await expect(fold).toContainText('Can edit link')
  await expect(fold.locator('article')).toHaveCount(0)
  await expect(page.locator('.label3d.is-picked:visible')).toHaveCount(0)
})

test('view-only links do not show or read comparisons', async ({ page }) => {
  const { fold, writes } = await kitchen(page, true)
  await expect(fold).toBeHidden()
  expect(writes).toEqual([])
})

test('a second page keeps its revision and wraps a long name in the narrow drawer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { fold, writes } = await kitchen(page)
  const entries = Array.from({ length: 7 }, (_, i) => ({ ...reading.rows[0], id: String(i), label: 'Sighting ' + i }))
  entries[6]!.label = 'Long label ' + 'W'.repeat(120)
  await page.route('**' + path, route => {
    const { offset } = route.request().postDataJSON()
    return route.fulfill({ json: { ...reading, total: entries.length, nextOffset: offset ? null : 6,
      rows: entries.slice(offset, offset + 6) } })
  })
  await fold.getByRole('button', { name: 'Compare', exact: true }).click()
  await fold.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(fold).toContainText('Long label')
  expect(writes.at(-1)?.body).toMatchObject({ revision, offset: 6 })
  expect(await fold.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await fold.getByRole('button', { name: 'Previous', exact: true }).click()
  await expect(fold).toContainText('Sighting 0')
  expect(writes.at(-1)?.body).toMatchObject({ revision, offset: 0 })
})

test('an empty unaligned revisit keeps the earlier visit with named objects in view', async ({ page }) => {
  const scans = homeWorld().scans as Record<string, unknown>[]
  const previous = scans.find(s => s.scanId === laterScan)!
  previous.calibrationStatus = 'uncalibrated'
  scans.unshift({ ...previous, scanId: 's-empty', name: 'Walk without tags', filename: 's-empty.glb',
    glbUrl: '/scans/s-empty.glb', detectionCount: 0, capturedAt: new Date().toISOString() })
  await sampleHome(page, { world: { scans } })
  await page.route('**/scans/s-empty.glb', route => route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb([]) }))
  await openSampleHome(page)
  await openEditorTab(page, 'things', { room: 'Kitchen' })
  await expect(page.locator('.label3d:not(.is-hidden)').filter({ hasText: /^Table$/i })).toHaveCount(1)
  await expect(page.locator('.scan-item.active')).toHaveAttribute('data-scan-id', laterScan)
})

test('private transfer requires a review, rechecks access and excludes location by default', async ({ page }) => {
  const { fold } = await kitchen(page)
  const requests: unknown[] = []
  await page.route('**/worlds/project-home/visit-transfer', async route => {
    requests.push(route.request().postDataJSON())
    if (requests.length === 2) return route.fulfill({ status: 403, json: {} })
    return route.fulfill({ headers: { 'X-Companion-Memory-Origin': 'https://memory.example' }, json: { schema: 'companion.visits.v1', visits: [0,1].map(i => ({
      visitId: String(i).repeat(32), roomName: 'Kitchen', observedAt: '2026-11-1' + i + 'T18:00:00Z',
      placeId: 'home', roomId: 'kitchen', frameId: 'fixed', aligned: true,
      revision: 1, objects: [{ objectId: 'table', label: 'Table', confirmed: true,
        positionM: [i, 0, 1], earth: null, accuracyM: 0.08 }],
    })) } })
  })
  const prepare = fold.getByRole('button', {name:'Review for Memory'})
  await prepare.click()
  const comparison = fold.getByRole('region', { name: 'Position comparison' })
  await expect(comparison).toContainText('Shared frame')
  await expect(comparison).toContainText('Table · 1.00 m apart')
  const download = fold.getByRole('button', {name:'Download private visit file'})
  await expect(download).toBeDisabled()
  if (!process.env.VITE_MEMORY_WEB_ORIGIN) {
    await expect(fold.getByRole('button', { name: 'Open Memory at https://memory.example' })).toBeDisabled()
  }
  await fold.getByLabel('I checked the matches', {exact:false}).check()
  await download.click()
  await expect(fold).toContainText('Access or evidence changed')
  await expect(comparison).toHaveCount(0)
  await expect(download).toHaveCount(0)
  await prepare.click()
  await fold.getByLabel('I checked the matches', {exact:false}).check()
  const result = page.waitForEvent('download')
  await download.click()
  expect((await result).suggestedFilename()).toBe('companion-visits.json')
  expect(requests).toEqual(Array(4).fill({ earlierScan, laterScan, revision, includeEarth: false }))
  await fold.getByLabel('Include available Earth coordinates').check()
  await expect(download).toHaveCount(0)
})

test('a local fit stays out of exports and its 3D view labels the estimated positions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { fold } = await kitchen(page)
  let count = 0
  const points = [[0, 0, 0], [-1, 1, 0], [2, 0, 2], [2, 0, -2], [0, 2, -1]]
  await page.route('**/worlds/project-home/visit-transfer', route => {
    count++
    return route.fulfill({ headers: { 'X-Companion-Memory-Origin': 'https://memory.example' },
      json: { schema: 'companion.visits.v1', visits: [0, 1].map(i => ({
        placeId: 'home', roomId: 'kitchen', frameId: null, aligned: false,
        visitId: String(i).repeat(32), roomName: 'Kitchen', observedAt: '2026-11-1' + i + 'T18:00:00Z',
        revision: 1, objects: points.slice(0, count > 2 ? 3 : 5).map(([x, y, z], index) => ({
          objectId: 'thing' + index, label: index ? 'Reference ' + index : 'Lamp', confirmed: true,
          positionM: i ? [4 - y!, z! - 1, 2 - x! - (index === 0 ? 0.6 : 0)] : [x, y, z], earth: null, accuracyM: 0.01,
        })),
      })) },
    })
  })
  const prepare = fold.getByRole('button', { name: 'Review for Memory' })
  await prepare.click()
  const comparison = fold.getByRole('region', { name: 'Position comparison' })
  await expect(comparison).toContainText('Local estimate using 4 of 5 matches')
  await expect(comparison).toContainText('Lamp · Estimate · 0.60 m apart')
  await expect(fold.getByRole('button', { name: /Download private|Open Memory/ })).toHaveCount(0)
  await expect(fold.getByLabel('I checked the matches', {exact:false})).toHaveCount(0)
  const explore = fold.getByRole('button', { name: 'Explore in 3D' })
  await explore.click()
  const dialog = page.getByRole('dialog', { name: 'Room replay' })
  await expect(dialog).toContainText('I estimate')
  await expect(dialog).toContainText('Estimated alignment in earlier frame')
  await expect(dialog).toContainText('0.6 / 0 / 0 m · estimate')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await prepare.click()
  await expect(fold).toContainText('Match at least four fixed landmarks')
  await expect(explore).toHaveCount(0)
  await expect(fold.getByRole('button', { name: /Download private|Open Memory/ })).toHaveCount(0)
  expect(count).toBe(3)
})

test('missing capture time explains why a Place cannot be transferred', async ({ page }) => {
  const { fold } = await kitchen(page)
  await page.route('**/worlds/project-home/visit-transfer', route => route.fulfill({ status: 422, json: {} }))
  await fold.getByRole('button', {name:'Review for Memory'}).click()
  await expect(fold).toContainText('capture time')
  await expect(fold.getByRole('button', {name:'Download private visit file'})).toHaveCount(0)
  await expect(fold.getByRole('button', {name:/Open Memory at/})).toHaveCount(0)
})

test('local replay checks access, changes visits, and tears down without exporting', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { fold } = await kitchen(page)
  let reads = 0
  await page.route('**/worlds/project-home/visit-transfer', route => {
    if (++reads > 2) return route.fulfill({ status: 403, json: {} })
    const sighting = (id: string, x: number) => ({ objectId: id, label: id, confirmed: true,
      earth: null, positionM: [x, 1, 0], accuracyM: 0.07, evidenceId: null })
    return route.fulfill({ json: { schema: 'companion.visits.v1', visits: [0, 1].map(i => ({
      placeId: 'home', roomId: 'kitchen', frameId: 'fixed', aligned: true,
      visitId: String(i).repeat(32), roomName: 'Kitchen', observedAt: '2026-11-1' + i + 'T18:00:00Z',
      revision: 1, objects: i ? [sighting('lamp', 0.5)] : [sighting('lamp', 0), sighting('drill', -0.3)],
    })) } })
  })
  await fold.getByRole('button', { name: 'Review for Memory' }).click()
  const preview = fold.getByRole('button', { name: 'Explore in 3D' })
  await preview.click()
  const dialog = page.getByRole('dialog', { name: 'Room replay' })
  await expect(dialog).toContainText('0.50 m apart')
  const canvas = dialog.locator('canvas')
  await expect(canvas).toBeVisible()
  // A restored context can have a full-size canvas but zero visible markers.
  const markers = async () => {
    const pixels = await sharp(await canvas.screenshot()).removeAlpha().raw().toBuffer()
    let gold = 0, mint = 0
    for (let i = 0; i < pixels.length; i += 3) {
      const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!
      if (r > 200 && g > 115 && b < 150) gold++
      if (r < 170 && g > 190 && b > 125) mint++
    }
    return Math.min(gold, mint)
  }
  await expect.poll(markers).toBeGreaterThan(15)
  await canvas.evaluate(async el => {
    const ctx = (el as HTMLCanvasElement).getContext('webgl2')!
    const extension = ctx.getExtension('WEBGL_lose_context')!
    await new Promise<void>(resolve => {
      el.addEventListener('webglcontextrestored', () => resolve(), { once: true })
      el.addEventListener('webglcontextlost', () => setTimeout(() => extension.restoreContext(), 100), { once: true })
      extension.loseContext()
    })
  })
  await expect.poll(markers).toBeGreaterThan(15)
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const name of [/^Earlier/, /^Later/]) {
    const button = dialog.getByRole('button', { name })
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
  }
  await dialog.getByRole('button', { name: /drill/i }).click()
  await expect(dialog).toContainText('may have missed')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('.room-replay')).toHaveCount(0)
  await expect(fold.getByRole('button', {name:'Download private visit file'})).toBeDisabled()
  await preview.click()
  await expect(fold).toContainText('Access or evidence changed')
  await expect(dialog).toHaveCount(0)
  expect(reads).toBe(3)
})

test('Memory sharing requires a second review on permission change and reports partial delivery', async ({page}) => {
  const {fold, writes} = await kitchen(page)
  const receipts = [earlierScan, laterScan].map(scanId => ({jobId:'job-' + scanId, scanId, revision:'revision-' + scanId}))
  await page.route('**' + path + '/memory', route => {
    const {includeOrigin, roomReview} = route.request().postDataJSON()
    return roomReview ? route.fulfill({status:202, json:{receipts}}) : route.fulfill({json:{
      roomReview:(includeOrigin ? 'a' : 'b').repeat(64), room:'Kitchen', simulated:false,
      earlier:1, later:2, shared:1, originAccuracyM:0.05,
    }})
  })
  await page.route('**/worlds/project-home/jobs', route => route.fulfill({json:receipts.map(receipt => ({
    ...receipt, type:'memory-push', status:receipt.scanId === earlierScan ? 'completed' : 'failed',
    artifacts:[{type:'memory-event', metadata:{roomVisitRevision:receipt.revision, ingested:1, sourceId:'received', glbFileId:'file'}}],
  }))}))
  await fold.getByRole('button', {name:'Review full scan upload'}).click()
  await expect(fold).toContainText('Both full scans share')
  expect(writes.at(-1)?.body).toEqual({earlierScan, laterScan, revision, includeOrigin:false})
  await fold.getByRole('checkbox', {name:/confirmed map coordinates/}).check()
  await fold.getByRole('button', {name:'Review sharing again'}).click()
  await expect(fold).toContainText('0.05 m')
  expect(writes.at(-1)?.body).toEqual({earlierScan, laterScan, revision, includeOrigin:true})
  await fold.getByRole('button', {name:'Send both full scans'}).click()
  await expect(fold).toContainText('Earlier visit received. Later visit unconfirmed.')
  expect(writes.at(-1)?.body).toEqual({earlierScan, laterScan, revision, includeOrigin:true,roomReview:'a'.repeat(64)})
})

test('alignment review uses the chosen visit even with another overlapping walk and never saves a refusal', async ({ page }) => {
  const { fold, writes } = await kitchen(page, false, true)
  await page.route('**' + path, route => route.fulfill({ json: {
    status: 'unknown', needsAlignment: true, notes: ['Check alignment and calibration in the editor.'],
  } }))
  await page.route('**/neighbour-match', route => route.fulfill({ json: {
    status: 'refused', referenceName: 'Before remodel', message: 'Too few overlapping walls.',
  } }))
  await fold.getByLabel('Earlier visit').selectOption('s-old')
  await fold.getByRole('button', { name: 'Compare', exact: true }).click()
  await expect(fold).toContainText('verified calibration')
  await expect(fold.getByRole('button', { name: 'Review full scan upload' })).toHaveCount(0)
  await fold.getByRole('button', { name: 'Review alignment' }).click()
  const panel = page.locator('#picked-lineup')
  await expect(panel).toBeVisible()
  const match = page.locator('#stitch-match')
  if (!await match.isVisible()) await panel.locator('summary').first().click()
  const request = page.waitForRequest(r => r.url().endsWith('/neighbour-match'))
  await match.click()
  expect((await request).postDataJSON()).toMatchObject({ scanId: laterScan, referenceScanId: 's-old' })
  await expect(panel).toContainText('Too few overlapping walls.')
  await expect(page.locator('#stitch-proposal')).toBeHidden()
  expect(writes.every(w => w.path === path || w.path.endsWith('/neighbour-match'))).toBe(true)
})

test('private history requires explicit confirmation, reopens a revision and forgets the pair locally', async ({ page }) => {
  const {fold}=await kitchen(page)
  const actions:string[]=[]
  let linked=false
  const pair={earlierScan,laterScan,revision,approval:'a'.repeat(64),shared:1,
    earlier:'2026-11-08T18:00:00Z',later:'2026-11-14T18:00:00Z'}
  await page.route('**'+path+'/history',route=>{
    const body=route.request().postDataJSON()
    actions.push(body.action)
    if(body.action==='review')return route.fulfill({json:{...pair,room:'Kitchen',linked}})
    if(body.action==='link'||body.action==='unlink'){
      expect(body.approval).toBe(pair.approval)
      linked=body.action==='link'
      return route.fulfill({json:{linked}})
    }
    expect(body.scans).toContain(earlierScan)
    expect(body.scans).toContain(laterScan)
    return route.fulfill({json:{groups:linked?[{room:'Kitchen',visits:2,recurring:[{label:'Table',visits:2}],pairs:[pair]}]:[],
      stale:[],nextOffset:null}})
  })
  const click=(name:string)=>fold.getByRole('button',{name,exact:true}).click()
  await click('Review private link')
  await expect(fold).toContainText('Nothing is sent to Memory')
  expect(actions).toEqual(['review'])
  await click('Link these visits')
  await expect(fold).toContainText('Table in 2 visits')
  await click('Compare pair')
  await expect(fold).toContainText('Movement unverified')
  await click('Private visit history')
  await click('Unlink')
  expect(linked).toBeTruthy()
  await click('Remove link')
  await expect(fold).toContainText('No links here yet')
  expect(actions).toEqual(['review','link','list','list','unlink','list'])
  expect(linked).toBeFalsy()
})
