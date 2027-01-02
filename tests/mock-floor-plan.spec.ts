/**
 * The floor plan in the editor, against the test box's server (PR #273's spec, ported).
 *
 * What this covers:
 *   1. The server serves the four floor-plan files through the scan artifact allowlist, with their types, the two
 *      drawings under a policy that lets them run nothing, and turns away other suffixes and traversal.
 *   2. POST /worlds/:slug/jobs accepts `floor-plan` (202, and the job it returns is one).
 *   3. The Layers tab's Floor plan section, for the selected scan: the status, the numbers, the drawing and the three
 *      downloads, as the page renders them (viewer.ts, and floor-plan-dxf-link.ts for the DXF; not a copy of that code
 *      in the test).
 *   4. Generate posts a floor-plan job for the selected scan.
 *
 * Fixture: scripts/make-splat-fixture.mjs writes a synthetic 4 x 3 plan for the `splat-fixture` scan in the schema
 * scripts/floor_plan_worker.py writes. The test box generates it into its own scans dir before the servers start, so
 * readiness is asked of the server, not of the working tree. The worker itself runs in
 * tests/unit/server/floor_plan.test.ts and floor_plan_server.test.ts.
 *
 * Run:
 *   TEST_BOX_API_PORT=… TEST_BOX_VITE_PORT=… node scripts/test-box.mjs tests/mock-floor-plan.spec.ts --workers=1 --retries=0
 */
import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openEditorTab, openScanPanel } from './support/editor-page'

const SCAN_BASE = 'splat-fixture'
const SCAN_ID = `scan-${SCAN_BASE}`

const API_URL = process.env['API_URL'] ?? ''
const apiPath = (p: string): string => (API_URL ? `${API_URL}${p}` : p)

let fixtureReady = false

test.describe('Floor plan: served files, the jobs API, and the editor\'s Floor plan section', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)
  // The viewer registers /sw.js, and a service worker sends fetches past page.route: the Generate test's POST would
  // reach the server and run a real job against the fixture scan. Block the worker, as the other mock specs do.
  test.use({ serviceWorkers: 'block' })

  test.beforeAll(async () => {
    if (API_URL) {
      const reply = await fetch(apiPath(`/scans/${SCAN_BASE}.floor-plan.manifest.json`)).catch(() => null)
      fixtureReady = reply?.ok === true
    } else {
      fixtureReady = existsSync(join(process.cwd(), 'scans', `${SCAN_BASE}.floor-plan.manifest.json`))
    }
  })

  test.beforeEach(() => {
    test.skip(!fixtureReady, 'Fixture missing: run npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
  })

  test('the server serves the manifest, the plan and the two drawings, with their types', async ({ request }) => {
    const manifest = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.manifest.json`))
    expect(manifest.ok(), 'manifest 200').toBeTruthy()
    expect(manifest.headers()['content-type']).toContain('application/json')
    const body = await manifest.json() as { status: string; areaM2?: number; wallCount?: number; planPath?: string; svgPath?: string; dxfPath?: string; disclaimer?: string; units?: string }
    expect(body.status).toBe('ok')
    expect(body.areaM2).toBe(12)
    expect(body.wallCount).toBe(4)
    expect(body.planPath).toBe(`${SCAN_BASE}.floor-plan.json`)
    expect(body.svgPath).toBe(`${SCAN_BASE}.floor-plan.svg`)
    expect(body.dxfPath).toBe(`${SCAN_BASE}.floor-plan.dxf`)
    expect(body.disclaimer).toContain('metres, from the capture\'s AR tracking')
    expect(body.units).toBe('m')

    const plan = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.json`))
    expect(plan.ok(), 'plan 200').toBeTruthy()
    expect(plan.headers()['content-type']).toContain('application/json')
    const planBody = await plan.json() as { walls: unknown[]; rooms: unknown[]; disclaimer: string }
    expect(planBody.walls.length).toBe(4)
    expect(planBody.rooms.length).toBe(1)
    expect(planBody.disclaimer).toBe('derived, not survey-grade; metres, from the capture\'s AR tracking')

    const svg = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.svg`))
    expect(svg.ok(), 'svg 200').toBeTruthy()
    expect(svg.headers()['content-type']).toContain('image/svg+xml')
    expect(svg.headers()['content-security-policy']).toContain('default-src \'none\'')
    expect(await svg.text()).toContain('<svg xmlns="http://www.w3.org/2000/svg"')

    const dxf = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.dxf`))
    expect(dxf.ok(), 'dxf 200').toBeTruthy()
    expect(dxf.headers()['content-type']).toContain('image/vnd.dxf')
    expect(dxf.headers()['content-security-policy']).toBe(svg.headers()['content-security-policy'])
    expect(await dxf.text()).toContain('SECTION')
  })

  test('the artifact route turns away other suffixes and traversal', async ({ request }) => {
    const bad = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.exe`))
    expect([400, 404]).toContain(bad.status())
    const traversal = await request.get(apiPath(`/scans/${SCAN_BASE}.floor-plan.svg/../../main.ts`))
    expect([400, 404]).toContain(traversal.status())
  })

  test('the jobs API queues a floor-plan job', async ({ request }) => {
    // No scan: the job is accepted and then fails by name, so it never runs against the fixture scan, whose session has no
    // LingBot-Map cloud (a run would replace the fixture's plan with a skip). A scan id no world holds is refused with a
    // 404 before anything is queued (tests/unit/server/job_request_bounds.test.ts).
    const resp = await request.post(apiPath('/worlds/default/jobs'), {
      data: { type: 'floor-plan' },
    })
    expect(resp.status()).toBe(202)
    const job = await resp.json() as { type?: string; status?: string }
    expect(job.type).toBe('floor-plan')
    expect(job.status).toBe('queued')
  })

  test('the Floor plan section shows the selected scan\'s plan: status, numbers, drawing and downloads', async ({ page, request }) => {
    // A download is saved under the scan's name as the world has it (the fixture's is the one derived from its file).
    const world = await (await request.get(apiPath('/worlds/default'))).json() as { scans: Array<{ scanId: string; name: string }> }
    const scanName = world.scans.find((scan) => scan.scanId === SCAN_ID)?.name
    expect(scanName, `the default world lists ${SCAN_ID}`).toBeTruthy()
    // A versioned manifest fetch by a second DXF-only reader used to hide a good download
    // on a transient error. The viewer must use its original authenticated manifest.
    let duplicateReads = 0
    await page.route((url) => url.pathname.endsWith('.floor-plan.manifest.json') && url.searchParams.has('v'), route => {
      duplicateReads++
      return route.fulfill({ status: 503 })
    })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto('/viewer.html?world=default')
    await openEditorTab(page, 'scans')
    const row = page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`)
    await expect(row).toBeVisible({ timeout: 60_000 })
    await row.click()
    await openScanPanel(page)
    const section = page.locator('#floor-plan-section')
    await section.locator('summary').click()

    await expect(page.locator('#floor-plan-status')).toContainText('Floor plan ready', { timeout: 20_000 })
    await expect(page.locator('#floor-plan-status')).toContainText('fitted to the capture\'s AR poses for scale and up, in metres')
    await expect(page.locator('#floor-plan-stats')).toHaveText('4 walls · 1 room · area 12.0 m² · ceiling 2.50 m')

    const preview = page.locator('#floor-plan-preview-img')
    await expect(page.locator('#floor-plan-preview')).toBeVisible()
    // Wait for the browser to decode this preview instead of polling across slow WebGL frames.
    await expect(preview).toHaveAttribute('src', /\.floor-plan\.svg\?v=/)
    const width = await preview.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      return img.naturalWidth
    })
    expect(width, 'the drawing loads').toBeGreaterThan(0)
    expect(await preview.getAttribute('src')).toContain(`${SCAN_BASE}.floor-plan.svg?v=`)

    const svgLink = page.locator('#floor-plan-download-svg')
    const jsonLink = page.locator('#floor-plan-download-json')
    const dxfLink = page.locator('#floor-plan-download-dxf')
    await expect(svgLink).toBeVisible()
    await expect(jsonLink).toBeVisible()
    await expect(dxfLink).toBeVisible()
    expect(duplicateReads).toBe(0)
    expect(await dxfLink.getAttribute('href')).toContain(`${SCAN_BASE}.floor-plan.dxf?v=`)
    expect(await dxfLink.getAttribute('download')).toBe(`${scanName}.floor-plan.dxf`)
    expect(await svgLink.getAttribute('href')).toContain(`${SCAN_BASE}.floor-plan.svg`)
    expect(await svgLink.getAttribute('download')).toBe(`${scanName}.floor-plan.svg`)
    expect(await jsonLink.getAttribute('href')).toContain(`${SCAN_BASE}.floor-plan.json`)
    expect(await jsonLink.getAttribute('download')).toBe(`${scanName}.floor-plan.json`)

    // The plan is a drawing and no layer: Show has no switch for it.
    await expect(page.locator('#show-menu [data-show*="lan"]')).toHaveCount(0)

    await section.scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('floor-plan-section.png'), fullPage: false })
    expect(errors, `page errors: ${errors.join('; ')}`).toEqual([])
  })

  test('refuses stale review commands before exporting a corrected drawing', async ({ request }) => {
    const path = apiPath(`/scans/${SCAN_BASE}.glb/floor-plan-review`)
    const edits = [{kind: 'corner', room: 0, vertex: 0, x: -.5, y: 0}]
    const stale = await request.post(path, { data: {format:'svg', edits, revision:'stale'} })
    expect(stale.status()).toBe(409)
    const large = await request.post(path, { data: {format:'svg', edits, revision:'a'.repeat(34000)} })
    expect(large.status()).toBe(413)
  })

  test('check a metric plan, move the shared wall ends, undo and export a copy', async ({ page }) => {
    await page.goto('/viewer.html?world=default')
    await openEditorTab(page, 'scans')
    await page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`).click()
    await openScanPanel(page)
    await page.locator('#floor-plan-section summary').click()
    await page.locator('#btn-floor-plan-review').click()
    const panel = page.getByRole('dialog', { name: 'Check floor plan' })
    await expect(panel).toBeVisible()
    const [source] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'JSON' }).click()])
    expect(source.suggestedFilename()).toMatch(/\.floor-plan\.json$/)
    const initial = JSON.parse(await (await import('node:fs/promises')).readFile(await source.path(), 'utf8'))
    expect(initial.reviewed).not.toBe(true)
    expect(initial.areaM2).toBe(12)
    await panel.getByLabel('X (m)').fill('-0.5')
    await panel.getByRole('button', { name: 'Move corner' }).click()
    await expect(panel.locator('.pr-dim')).toContainText('12.75 m²')
    await panel.getByRole('button', { name: 'Undo' }).click()
    await expect(panel.locator('.pr-dim')).toContainText('12.00 m²')
    await panel.getByRole('button', { name: 'Redo' }).click()
    const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'JSON' }).click()])
    const copy = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'))
    expect(copy.areaM2).toBe(12.75)
    expect(copy.walls[0].lengthM).toBe(4.5)
    expect(copy.walls.at(-1).x2).toBe(-.5)
    expect(copy.reviewed).toBe(true)
    if (process.env['SCAN_PLAN_REVIEW_E2E']) {
      for (const format of ['SVG','DXF','IFC4']) {
        const [copy] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name:format }).click()])
        expect(await copy.failure()).toBeNull()
      }
    }
    await panel.screenshot({ path: test.info().outputPath('plan-review.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => panel.evaluate(p => p.scrollWidth <= p.clientWidth)).toBe(true)
    await panel.screenshot({ path: test.info().outputPath('plan-review-phone.png') })
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator('#floor-plan-stats')).toContainText('area 12.0 m²')
  })

  test('review identifies the rooms sharing a corner and a door through edits and undo', async ({ page }) => {
    const outline = (polygon: number[][], areaM2: number) => ({polygon,areaM2,method:'scene-plane'})
    const rooms = [outline([[0,0],[4,0],[4,3],[0,3]],12), outline([[4,0],[7,0],[7,3],[4,3]],9)]
    const walls = rooms.flatMap(({polygon}) => polygon.map(([x1,y1],i) => {
      const [x2,y2] = polygon[(i+1)%4]!
      return {x1,y1,x2,y2,lengthM:Math.hypot(x1!-x2!,y1!-y2!)}
    })).slice(0,7)
    await page.route(/splat-fixture\.floor-plan\.json(\?|$)/, route => route.fulfill({json:{
      schemaVersion:1, units:'m', frame:'scan', upAxis:'y', tool:'scene-planes', rooms,walls,
      floorZ:0, ceilingZ:2.5, areaM2:21, perimeterM:26, wallCount:7, disclaimer:'fixture',
      openings:[{kind:'door',wallIndex:1,planeId:'door-1',widthM:1,bottomZ:0,topZ:2,x1:4,x2:4,y1:.75,y2:1.75}],
    }}))
    await page.goto('/viewer.html?world=default')
    await openEditorTab(page,'scans')
    await page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`).click()
    await openScanPanel(page)
    await page.locator('#floor-plan-section summary').click()
    await page.locator('#btn-floor-plan-review').click()
    const panel = page.getByRole('dialog',{name:'Check floor plan'})
    const picker = panel.getByLabel('Selection')
    await picker.selectOption({label:'Room 1 · Corner 2'})
    await expect(panel.locator('.pr-hint')).toContainText('Rooms 1 and 2')
    await panel.getByLabel('X (m)').fill('4.5')
    await panel.getByRole('button',{name:'Move corner'}).click()
    await expect(panel.locator('.pr-dim')).toContainText('21.00 m²')
    await picker.selectOption({label:'door 1'})
    await expect(panel.locator('.pr-hint')).toContainText('between rooms 1 and 2')
    await panel.screenshot({path:test.info().outputPath('plan-adjacent.png')})
    await panel.getByRole('button',{name:'Undo'}).click()
    await expect(panel.locator('.pr-dim')).toContainText('0 edits')
    await expect(panel.locator('.pr-hint')).toContainText('between rooms 1 and 2')
    await panel.getByRole('button',{name:'Close'}).click()
  })

  test('Generate posts a floor-plan job for the selected scan', async ({ page }) => {
    // The POST is answered here, so the server never runs a job against the fixture scan; every other request goes on.
    const posted: Array<{ type?: string; scanId?: string; payload?: { source?: string } }> = []
    await page.route('**/worlds/*/jobs*', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      posted.push(route.request().postDataJSON() as (typeof posted)[number])
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          jobId: 'job-mock-floor-plan',
          worldId: 'world-default',
          type: 'floor-plan',
          status: 'queued',
          scanId: SCAN_ID,
          capabilities: [],
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        }),
      })
    })
    await page.goto('/viewer.html?world=default')
    await openEditorTab(page, 'scans')
    const row = page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`)
    await expect(row).toBeVisible({ timeout: 60_000 })
    await row.click()
    await openScanPanel(page)
    await page.locator('#floor-plan-section summary').click()
    await expect(page.locator('#btn-floor-plan')).toHaveText('Generate floor plan')
    await page.click('#btn-floor-plan')
    await expect(page.locator('#btn-floor-plan')).toHaveText('Queued')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.type).toBe('floor-plan')
    expect(posted[0]?.scanId).toBe(SCAN_ID)
    expect(posted[0]?.payload?.source).toBe('viewer-floor-plan')
  })
})

test('revise a wall and opening in 2D, compare the original and inspect in 3D on mobile', async({page})=>{
  test.setTimeout(120000)
  await page.setViewportSize({width:390,height:844})
  await page.route('**/fix-plan-fixture',r=>r.fulfill({contentType:'text/html',body:'<!DOCTYPE html><meta name="viewport" content="width=device-width"><body></body>'}))
  await page.goto('/fix-plan-fixture')
  await page.evaluate(async()=>{
    const {reviewFloorPlan}=await import('/src/viewer/floor-plan-review.ts' as string)
    const polygon=[[0,0],[4,0],[4,3],[0,3]]
    const walls=polygon.map(([x1,y1],i)=>{
      const [x2,y2]=polygon[(i+1)%4]!
      return {x1,y1,x2,y2,lengthM:Math.hypot(x2!-x1!,y2!-y1!)}
    })
    await reviewFloorPlan(new Response(JSON.stringify({schemaVersion:1,units:'m',frame:'scan',upAxis:'y',tool:'scene-planes',
      rooms:[{polygon,areaM2:12,method:'scene-plane'}],walls,floorZ:0,ceilingZ:2.6,areaM2:12,perimeterM:14,wallCount:4})), 'qa.glb',()=>true)
  })
  const panel=page.getByRole('dialog',{name:'Check floor plan'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const draw=panel.locator('.pr-drawing')
  await panel.getByLabel('Selection').selectOption({label:'Wall 1'})
  await panel.getByLabel('Shift (m)').fill('-.25')
  await button('Update wall').click()
  await expect(panel.locator('.pr-dim')).toContainText('13.00 m²')
  await button('Original').click()
  await expect(panel.locator('.pr-dim')).toContainText('12.00 m²')
  await button('Original').click()
  await button('Door').click()
  const rect=(await draw.boundingBox())!
  const scale=Math.min((rect.width-90)/4,(rect.height-105)/3.25)
  await draw.click({position:{x:rect.width/2,y:(rect.height+3.25*scale)/2}})
  await expect(panel.getByLabel('Width (m)')).toHaveValue('0.9')
  await panel.getByLabel('Width (m)').fill('1.05')
  await button('Update opening').click()
  await button('Remove').click()
  await button('Undo').click()
  await panel.getByLabel('Selection').selectOption({label:'door 1'})
  await expect(panel.getByLabel('Width (m)')).toHaveValue('1.05')
  await button('3D').click()
  await expect(panel.locator('.pr-model')).toBeVisible({timeout:30000})
  await expect.poll(()=>panel.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true)
  await panel.screenshot({path:test.info().outputPath('cutaway-mobile.png')})
  await button('2D').click()
  const down=page.waitForEvent('download')
  await button('JSON').click()
  const saved=JSON.parse(await (await import('node:fs/promises')).readFile(await (await down).path(),'utf8'))
  expect(saved.openings[0]).toMatchObject({estimate:true,width:1.05,wall:0})
  await button('Close').click()
})
