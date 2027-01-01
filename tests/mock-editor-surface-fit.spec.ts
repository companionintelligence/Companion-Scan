/** A scan-local floor and two wall planes. The wall on the left has a 50 mm
 * discrepancy. The far wall has an occlusion. Only HTTP is stubbed. */
import { test, expect, type Page } from '@playwright/test'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { homePlace, homeWorld, openSampleHome, sampleHome } from './support/sample-home'
import { openScanPanel, openRightPanel } from './support/editor-page'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' })

async function room(planes = true): Promise<Buffer> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene()
  const vec = (vertices: number[]) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(vertices)).setBuffer(buffer)
  const plane = (label: string, vertices: number[]) => {
    if (!planes) return
    const primitive = doc.createPrimitive().setAttribute('POSITION', vec(vertices)).setIndices(
      doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 2, 3, 0])).setBuffer(buffer))
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)).setExtras({ type: 'xr_plane', semanticLabel: label }))
  }
  plane('floor', [-2,0,-1.5, -2,0,1.5, 2,0,1.5, 2,0,-1.5])
  plane('wall', [-2,0,-1.5, 2,0,-1.5, 2,2.4,-1.5, -2,2.4,-1.5])
  plane('wall', [-2,0,-1.5, -2,2.4,-1.5, -2,2.4,1.5, -2,0,1.5])
  const dots: number[] = []
  for (let x = -100; x <= 100; x += 2) {
    for (let z = -75; z <= 75; z += 2) dots.push(x / 50, 0, z / 50)
    for (let y = 2; y <= 120; y += 2) {
      if (Math.abs(x - 32) > 37 || Math.abs(y - 65) > 30) dots.push(x / 50, y / 50, -1.5)
      if (Math.abs(x) <= 75) dots.push(Math.abs(x) < 50 && Math.abs(y - 60) < 40 ? -1.95 : -2, y / 50, x / 50)
    }
  }
  const cloud = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', vec(dots))
  scene.addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(cloud)).setExtras({ type: 'slam_feature_points' }))
  return Buffer.from(await new NodeIO().writeBinary(doc))
}

async function inspect(page: Page, scaleKind = 'metric', planes = true) {
  const scans = homeWorld().scans as Record<string, unknown>[]
  for (const scan of scans) scan.scaleKind = scaleKind
  const { writes } = await sampleHome(page, { world: { scans } })
  const body = await room(planes)
  await page.route('**/scans/s-kitchen.glb', route => route.fulfill({ contentType: 'model/gltf-binary', body }))
  await openSampleHome(page)
  await openScanPanel(page, { room: 'Kitchen' })
  const panel = page.locator('#surface-fit')
  await page.screenshot({ path: test.info().outputPath('surface-before.png') })
  await panel.locator(':scope > summary').click()
  return { panel, writes }
}

test('a scan with a shifted wall and a gap can be inspected without edits or moving the samples', async ({ page }) => {
  const { panel, writes } = await inspect(page)
  const rows = panel.locator('.fit-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText(/[1-9][\d,]* offset of 6,?000/)
  await expect(rows.last()).toContainText(/[1-9][\d,]* unsupported of 6,?000/)
  await expect(panel).toContainText('Check the wall')
  const before = await rows.allTextContents()
  await panel.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('surface-check.png') })
  await panel.getByRole('checkbox').check()
  await panel.getByRole('button', { name: 'Show target' }).click()
  await expect(panel.getByLabel('Heatmap layer')).toHaveValue('model')
  expect(await rows.allTextContents()).toEqual(before)
  await page.screenshot({ path: test.info().outputPath('surface-target.png') })
  await panel.getByRole('button', { name: 'Whole scan' }).click()
  await panel.getByLabel('Distance tolerance').selectOption('75')
  await expect(rows.first()).toContainText('100% within')
  await expect(rows.last()).toContainText(/[1-9][\d,]* unsupported/)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#details-reopen-tab')).toBeVisible()
  await openRightPanel(page)
  await expect(panel).toBeVisible()
  await panel.scrollIntoViewIfNeeded()
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('surface-mobile.png') })
  await panel.getByLabel('Distance tolerance').selectOption('20')
  await panel.locator(':scope > summary').click()
  await expect(rows).toHaveCount(0)
  expect(writes).toEqual([])
})

test('estimated scale cannot claim millimetre agreement', async ({ page }) => {
  const { panel, writes } = await inspect(page, 'estimated-metric')
  await expect(panel).toContainText('Choose a scan in metres')
  await expect(panel.locator('.fit-row')).toHaveCount(0)
  expect(writes).toEqual([])
})

// Supply the nine GLBs produced by tests/support/simulator-fit-glb.mjs to run
// all recorded environments alongside the self-contained regression cases.
const rooms = ['Bedroom', 'Corridor', 'Furniture-filledRoom', 'GameRoom', 'High-ceilingRoom', 'L-shapeRoom',
  'LivingRoom', 'Office', 'TrapezoidalRoom']
const directory = process.env['SCAN_FIT_ROOMS_DIR']
if (directory) for (const name of rooms) test('recorded simulator ' + name + ' comparison in the editor', async ({ page }) => {
  const replay = join(directory, name + '.glb')
  const title = name.replace(/([a-z])Room/, '$1 Room')
  const world = homeWorld()
  const scan = (world.scans as Record<string, unknown>[]).find(s => s.scanId === 's-kitchen')!
  Object.assign(scan, { name: title + ' · simulator', scaleKind: 'metric', detectionCount: 0 })
  Object.assign(world, { name: 'Simulator', scans: [scan], things: [], thingObservations: [] })
  const place = homePlace()
  const roomArea = (place.areas as Record<string, unknown>[]).find(a => a.areaId === 'kitchen')!
  roomArea.name = title
  Object.assign(place, { name: 'Simulator', areas: [roomArea] })
  const { writes } = await sampleHome(page, { world })
  await page.route('**/projects', route => route.fulfill({ json: [place] }))
  await page.route('**/projects/home', route => route.fulfill({ json: place }))
  const body = await readFile(replay)
  await page.route('**/scans/s-kitchen.glb', route => route.fulfill({ contentType: 'model/gltf-binary', body }))
  await page.goto('/editor?project=home&mock=editor')
  await expect(page.locator('#loading-overlay')).toBeHidden()
  await expect(page.locator('#room-plates button')).toHaveCount(1)
  await openScanPanel(page, { room: title })
  const panel = page.locator('#surface-fit')
  await page.screenshot({ path: test.info().outputPath(name + '-before.png') })
  await panel.locator(':scope > summary').click()
  await expect(panel).toContainText('Registered depth')
  await expect(panel.locator('.fit-row')).toHaveCount(2)
  await panel.scrollIntoViewIfNeeded()
  await test.info().attach(name + '-fit', { body: JSON.stringify(await panel.locator('.fit-row').allInnerTexts()), contentType: 'application/json' })
  await page.screenshot({ path: test.info().outputPath(name + '-after.png') })
  await panel.getByLabel('Heatmap layer').selectOption('model')
  await panel.getByRole('checkbox').check()
  await page.screenshot({ path: test.info().outputPath(name + '-gaps.png') })
  await panel.getByRole('button', { name: 'Show target' }).click()
  await page.screenshot({ path: test.info().outputPath(name + '-target.png') })
  expect(writes).toEqual([])
})

test('a local OBJ comparison can be replaced with the original room planes without sending the file', async ({ page }) => {
  const { panel, writes } = await inspect(page)
  const rows = panel.locator('.fit-row')
  await expect(rows).toHaveCount(2)
  const original = await rows.allTextContents()
  const attempts: string[] = []
  const origin = new URL(page.url()).origin
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return
    if (url.origin !== origin || request.method() !== 'GET' || url.href.includes('private-model')) attempts.push(url.href)
  })
  await panel.locator('summary', { hasText: 'Compare a design' }).click()
  await panel.getByLabel('Design coordinates').selectOption('scan')
  await panel.getByLabel('Design OBJ').setInputFiles({
    name: 'private-model.obj',
    mimeType: 'text/plain',
    buffer: Buffer.from('o Wall\nv -2 0 -1.5\nv -2 2.4 -1.5\nv -2 2.4 1.5\nf 1 2 3\n'),
  })
  await expect(panel).toContainText('Design · 1 surface')
  await expect(rows).toHaveCount(2)
  expect(await rows.allTextContents()).not.toEqual(original)
  await expect(panel).not.toContainText('private-model')
  await page.screenshot({ path: test.info().outputPath('design-check.png') })
  const designStats = await rows.allTextContents()
  const offset = panel.getByLabel('Offset in millimetres')
  const save = panel.getByRole('button', { name: 'Save OBJ' })
  const preview = panel.getByRole('button', { name: 'Preview', exact: true })
  await expect(save).toBeDisabled()
  await offset.fill('1001')
  await expect(preview).toBeDisabled()
  await offset.fill('-100')
  await preview.click()
  await expect(panel).toContainText('Group 1 -100 mm')
  await expect(rows).toHaveCount(2)
  expect(await rows.allTextContents()).not.toEqual(designStats)
  await panel.locator('.fit-results').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('design-preview.png') })
  const download = page.waitForEvent('download')
  await save.click()
  const file = await download
  expect(file.suggestedFilename()).toBe('draft-scan.obj')
  const text = await readFile(await file.path(), 'utf8')
  expect(text).toContain('v -2.1 0 -1.5')
  expect(text).not.toMatch(/private|Wall/)
  await panel.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(rows).toHaveCount(2)
  expect(await rows.allTextContents()).toEqual(designStats)
  await expect(save).toBeDisabled()
  await panel.getByRole('button', { name: 'Use room planes' }).click()
  await expect(rows).toHaveCount(2)
  expect(await rows.allTextContents()).toEqual(original)
  expect(attempts).toEqual([])
  expect(writes).toEqual([])
})

test('switching design groups resets an offset and blocks a non-planar group', async ({ page }) => {
  const { panel, writes } = await inspect(page)
  await expect(panel.locator('.fit-row')).toHaveCount(2)
  await panel.locator('summary', { hasText: 'Compare a design' }).click()
  await panel.getByLabel('Design coordinates').selectOption('scan')
  await panel.getByLabel('Design OBJ').setInputFiles({
    name: 'walls.obj', mimeType: 'text/plain',
    buffer: Buffer.from('v -2 0 -1.5\nv -2 2.4 -1.5\nv -2 2.4 1.5\nv -2 0 1.5\nv 2 0 -1.5\nv 2 2.4 -1.5\nv 2 0 1.5\n' +
      'g left\nf 1 2 3\nf 1 3 4\ng rest\nf 1 4 7\nf 1 7 5\nf 1 5 6\nf 1 6 2\n'),
  })
  await expect(panel).toContainText('Design · 2 surfaces')
  const rows = panel.locator('.fit-row')
  const original = await rows.allTextContents()
  const offset = panel.getByLabel('Offset in millimetres')
  await offset.fill('50')
  await panel.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(panel).toContainText('Group 1 +50 mm')
  await panel.locator('.fit-results').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('design-groups.png') })
  await panel.getByLabel('Design group').selectOption('2')
  await expect(panel).toContainText('Choose a flat group')
  await expect(offset).toBeDisabled()
  await expect(panel.getByRole('button', { name: 'Save OBJ' })).toBeDisabled()
  expect(await rows.allTextContents()).toEqual(original)
  expect(writes).toEqual([])
})


test('metric observations without room planes can still check and remove a local design', async ({page}) => {
  const {panel,writes} = await inspect(page,'metric',false)
  await expect(panel).toContainText('No room planes')
  await panel.locator('summary', { hasText: 'Compare a design' }).click()
  await panel.getByLabel('Design coordinates').selectOption('scan')
  await panel.getByLabel('Design OBJ').setInputFiles({
    name:'outline.obj', mimeType:'text/plain', buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 1 0 1\nf 1 2 3'),
  })
  await expect(panel.locator('.fit-row')).toHaveCount(2)
  await panel.getByRole('button',{ name:'Remove design' }).click()
  await expect(panel).toContainText('No room planes')
  await expect(panel.locator('.fit-row')).toHaveCount(0)
  expect(writes).toHaveLength(0)
})
