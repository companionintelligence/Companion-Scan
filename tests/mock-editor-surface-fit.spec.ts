/** A scan-local floor and two wall planes. The wall on the left has a 50 mm
 * discrepancy. The far wall has an occlusion. Only HTTP is stubbed. */
import { test, expect, type Page } from '@playwright/test'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { homePlace, homeWorld, openSampleHome, sampleHome } from './support/sample-home'
import { askPage, openAsk, openScanPanel, openRightPanel } from './support/editor-page'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' })

async function room(planes = true, ceiling = false): Promise<Buffer> {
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
  if (ceiling) plane('ceiling', [-2,2.4,-1.5, -2,2.4,1.5, 2,2.4,1.5, 2,2.4,-1.5])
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

async function signIn(page:Page) {
  await page.route('**/authenticate/status',route=>route.fulfill({json:{enabled:true}}))
  await page.route('**/authenticate/whoami**',route=>route.fulfill({json:{name:'Test operator',sub:'mock-owner'}}))
}

async function inspect(page: Page, scaleKind = 'metric', planes = true, ceiling = false, signedIn = false) {
  const scans = homeWorld().scans as Record<string, unknown>[]
  for (const scan of scans) scan.scaleKind = scaleKind
  const { writes } = await sampleHome(page, { world: { scans } })
  if (signedIn) await signIn(page)
  const body = await room(planes, ceiling)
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
  await signIn(page)
  const bodies:string[] = []
  await page.route('**/capture/ask/draft-review',route=>{
    bodies.push(route.request().postData()!)
    return route.fulfill({json:{choice:'compare'}})
  })
  await page.route('**/projects', route => route.fulfill({ json: [place] }))
  await page.route('**/projects/home', route => route.fulfill({ json: place }))
  const body = await readFile(replay)
  await page.route('**/scans/s-kitchen.glb', route => route.fulfill({ contentType: 'model/gltf-binary', body }))
  await page.goto('/editor?project=home&mock=editor')
  await expect(page.locator('#loading-overlay')).toBeHidden()
  await expect(page.locator('#room-plates button')).toHaveCount(1)
  await openScanPanel(page, { room: title })
  const panel = page.locator('#surface-fit')
  const warning = page.locator('#strip-live button')
  if (await warning.isVisible()) await warning.click()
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
  await panel.getByRole('button', {name:'Whole scan'}).click()
  await panel.getByRole('button', {name:'Create room draft'}).click()
  await expect(panel).toContainText('Adjust connected room')
  await panel.getByLabel('Offset in millimetres').fill('50')
  await panel.getByRole('button', {name:'Preview', exact:true}).click()
  await expect(panel).toContainText('wall 1 +50 mm')
  await expect(panel).toContainText('supported design area')
  await panel.locator('.fit-results').scrollIntoViewIfNeeded()
  if (await warning.isVisible()) await warning.click()
  await page.screenshot({ path: test.info().outputPath(name + '-joined.png') })
  const download = page.waitForEvent('download')
  await panel.getByRole('button', {name:'Save OBJ'}).click()
  const obj = await download
  expect(obj.suggestedFilename()).toBe('draft-scan.obj')
  await obj.saveAs(test.info().outputPath(name + '-joined.obj'))
  // A second wall, then a cap, must leave the first change in place.
  const group = panel.getByLabel('Design group')
  const offset = panel.getByLabel('Offset in millimetres')
  for (const [label, value] of [['wall 2','25'],['ceiling','-20']] as const) {
    await group.selectOption({label})
    await expect(offset).toHaveValue('0')
    await offset.fill(value)
    await panel.getByRole('button',{name:'Preview',exact:true}).click()
    await expect(panel).toContainText(label + (value==='25' ? ' +25 mm' : ' -20 mm'))
  }
  await expect(panel).toContainText('3 changes')
  await expect(panel).toContainText('wall 1 +50 mm')
  await panel.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(panel).toContainText('2 changes')
  await expect(panel).not.toContainText('ceiling -20 mm')
  await panel.getByRole('button',{name:'Redo',exact:true}).click()
  await expect(panel).toContainText('3 changes')
  await expect(panel).toContainText('ceiling -20 mm')
  await panel.locator('.fit-changes').scrollIntoViewIfNeeded()
  await page.screenshot({path:test.info().outputPath(name + '-combined.png')})
  const combined = page.waitForEvent('download')
  await panel.getByRole('button',{name:'Save OBJ'}).click()
  await (await combined).saveAs(test.info().outputPath(name + '-combined.obj'))
  expect(bodies).toEqual([])
  await openAsk(page)
  const chat = askPage(page)
  const prompt = chat.getByRole('textbox',{name:'Question'})
  await prompt.fill('Ask Hub to review my draft')
  await prompt.press('Enter')
  await expect(chat).toContainText('Compare the changed surfaces with the original room')
  expect(bodies).toHaveLength(1)
  const number = expect.any(Number)
  expect(JSON.parse(bodies[0]!)).toEqual({stats:{edits:3,toleranceMm:30,issue:expect.stringMatching(/^(gap|offset|none)$/),
    beforeObserved:number,afterObserved:number,beforeSupported:number,afterSupported:number}})
  await writeFile(test.info().outputPath(name + '-stats.json'),bodies[0]!)
  await page.screenshot({path:test.info().outputPath(name + '-review.png')})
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

test('Ask previews a connected draft locally with separate proposal, review, verification and reset', async ({ page }) => {
  const { panel, writes } = await inspect(page, 'metric', true, true)
  await expect(panel).toContainText('Create room draft')
  let calls = 0
  await page.route('**/worlds/*/ask', route => {
    calls++
    return route.fulfill({ json: {answer:'Unexpected Hub request'} })
  })
  const chat = askPage(page)
  const ask = async (question:string) => {
    if (!await chat.isVisible()) await openAsk(page)
    const prompt = chat.getByRole('textbox', {name:'Question'})
    await prompt.fill(question)
    await prompt.press('Enter')
  }
  await ask('Create a room draft')
  await chat.getByRole('button', {name:'Review room draft'}).click()
  await expect(panel).toContainText('Adjust connected room')
  const offset = panel.getByLabel('Offset in millimetres')
  await ask('Move wall 1 out by 5 cm')
  const proposal = chat.getByRole('button', {name:'Review offset'})
  await expect(proposal).toBeVisible()
  await expect(offset).toHaveValue('0')
  await page.screenshot({path:test.info().outputPath('proposal.png')})
  await proposal.click()
  await expect(offset).toHaveValue('50')
  await expect(panel).not.toContainText('supported design area')
  await expect(panel.getByRole('button', {name:'Save OBJ'})).toBeDisabled()
  await panel.getByRole('button', {name:'Preview', exact:true}).click()
  await expect(panel).toContainText('wall 1 +50 mm')
  await expect(panel).toContainText('supported design area')
  await ask('Verify my draft')
  await expect(chat).toContainText('I compared the preview')
  await expect(chat).toContainText('supported design area')
  await page.screenshot({path:test.info().outputPath('verification.png')})
  const download = page.waitForEvent('download')
  await panel.getByRole('button', {name:'Save OBJ'}).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('draft-scan.obj')
  const text = await readFile(await file.path(), 'utf8')
  expect(text.match(/^v /gm)).toHaveLength(8)
  expect(text.match(/^f /gm)).toHaveLength(12)
  expect(text).toContain('-1.55')
  await ask('Reset draft')
  await chat.getByRole('button', {name:'Reset draft'}).click()
  await expect(offset).toHaveValue('0')
  await expect(panel).toContainText('Original')
  await expect(panel).not.toContainText('supported design area')
  await ask('Move the ceiling down by 10 cm')
  const newest = chat.getByRole('button', {name:'Review offset'}).last()
  await expect(chat).toContainText('100 mm inward')
  await offset.fill('25')
  await newest.click()
  await expect(offset).toHaveValue('25')
  await expect(panel.getByLabel('Design group')).toHaveValue('1')
  expect(calls).toBe(0)
  expect(writes).toEqual([])
})

test('connected export respects the current Place frame for a CADground handoff', async ({page}) => {
  const world = homeWorld()
  const scans = world.scans as Record<string, unknown>[]
  const frame = { method:'two-point-ground', frameId:'home-ref', separationM:1 }
  for (const scan of scans) Object.assign(scan, {
    scaleKind:'metric', calibrationMethod:frame.method, calibrationFrameId:frame.frameId,
    calibrationCheckedBy:'constellation', calibrationFitPointsUsed:3, calibrationFitRmsM:.01, placementSource:'place-frame',
  })
  const { writes } = await sampleHome(page, {world:{scans}})
  const place = {...homePlace(), spatialFrame:frame}
  await page.route('**/projects', route => route.fulfill({json:[place]}))
  await page.route('**/projects/home', route => route.fulfill({json:place}))
  const body = await room(true,true)
  await page.route('**/scans/s-kitchen.glb', route => route.fulfill({contentType:'model/gltf-binary', body}))
  await openSampleHome(page)
  await openScanPanel(page, {room:'Kitchen'})
  const panel = page.locator('#surface-fit')
  await panel.locator(':scope > summary').click()
  await panel.getByRole('button', {name:'Create room draft'}).click()
  await expect(panel).toContainText('Place coordinates')
  const save = page.waitForEvent('download')
  await panel.getByRole('button', {name:'Save OBJ'}).click()
  const obj = await save
  expect(obj.suggestedFilename()).toBe('draft-place.obj')
  const text = await readFile(await obj.path(), 'utf8')
  const x = text.split('\n').filter(line => line.startsWith('v ')).map(line => Number(line.split(' ')[1]))
  expect(x).toHaveLength(8)
  expect(Math.min(...x)).toBeCloseTo(2.2, 5)
  expect(Math.max(...x)).toBeCloseTo(6.2, 5)
  expect(writes).toEqual([])
})

test('Ask keeps joined changes across surfaces, shows local evidence and validates history actions', async ({page}) => {
  const {panel,writes} = await inspect(page,'metric',true,true)
  let calls=0
  await page.route('**/worlds/*/ask',route=>{ calls++; return route.fulfill({json:{answer:'Unexpected call'}}) })
  await panel.getByRole('button',{name:'Create room draft'}).click()
  await expect(panel).toContainText('Adjust connected room')
  const chat = askPage(page)
  await openAsk(page)
  const ask = async (question:string) => {
    if (!await chat.isVisible()) await openAsk(page)
    const prompt = chat.getByRole('textbox',{name:'Question'})
    await prompt.fill(question)
    await prompt.press('Enter')
  }
  const draftStep = async (q:string, total:string, summary:string) => {
    const offers = chat.getByRole('button',{name:'Review offset'})
    const count = await offers.count()
    await ask(q)
    await expect(offers).toHaveCount(count+1)
    await offers.last().click()
    await expect(panel.getByLabel('Offset in millimetres')).toHaveValue(total)
    await expect(panel.getByRole('button',{name:'Save OBJ'})).toBeDisabled()
    await panel.getByRole('button',{name:'Preview',exact:true}).click()
    await expect(panel).toContainText(summary)
  }
  await draftStep('Move wall 1 out by 4 cm','40','wall 1 +40 mm')
  await draftStep('Move the ceiling down by 2 cm','-20','ceiling -20 mm')
  await draftStep('Move wall 1 out by 1 cm','50','wall 1 +50 mm')
  await expect(panel).toContainText('2.380 m high')
  await expect(panel).toContainText('ceiling -20 mm')
  await ask('Verify my draft')
  await chat.getByText('Scene evidence (3)').click()
  await expect(chat).toContainText('Recorded points within tolerance')
  await expect(chat).toContainText('Sampled design points near the scan')
  await expect(chat.getByRole('button',{name:/Inspect /}).last()).toBeVisible()
  const notice = page.locator('#strip-live button')
  if (await notice.isVisible()) await notice.click()
  await page.screenshot({path:test.info().outputPath('combined-evidence.png')})
  await ask('Undo draft change')
  const undo = chat.getByRole('button',{name:'Undo draft change'})
  await undo.click()
  await expect(panel).toContainText('wall 1 +40 mm')
  await expect(panel).toContainText('ceiling -20 mm')
  await undo.click()
  await expect(panel).toContainText('ceiling -20 mm')
  await ask('Redo draft change')
  await chat.getByRole('button',{name:'Redo draft change'}).click()
  await expect(panel).toContainText('wall 1 +50 mm')
  await panel.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(panel).toContainText('wall 1 +40 mm')
  await expect(panel.getByRole('button',{name:'Redo',exact:true})).toBeEnabled()
  await draftStep('Move floor up 1 cm','-10','floor -10 mm')
  await expect(panel).toContainText('2.370 m high')
  await panel.getByLabel('Offset in millimetres').fill('-27')
  await expect(panel.getByRole('button',{name:'Save OBJ'})).toBeDisabled()
  await expect(panel.getByRole('button',{name:'Undo',exact:true})).toBeDisabled()
  await panel.getByRole('button',{name:'Discard offset'}).click()
  await expect(panel.getByLabel('Offset in millimetres')).toHaveValue('-10')
  await expect(panel).toContainText('wall 1 +40 mm')
  await expect(panel.getByRole('button',{name:'Save OBJ'})).toBeEnabled()
  await expect(panel.getByRole('button',{name:'Redo',exact:true})).toBeDisabled()
  await page.setViewportSize({width:390,height:844})
  await openRightPanel(page)
  await panel.locator('summary',{hasText:'Ask about this draft'}).click()
  await expect(panel).toContainText('Ask Hub to review my draft')
  const warning = page.locator('#strip-live button')
  if (await warning.isVisible()) await warning.click()
  await expect(page.locator('.fp-toast-msg').filter({hasText:'This draft request has expired'})).toBeHidden({timeout:12000})
  await panel.locator('.fit-history').evaluate(el=>el.scrollIntoView({block:'center'}))
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await page.screenshot({path:test.info().outputPath('draft-mobile.png')})
  await panel.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(panel).toContainText('2.380 m high')
  await panel.getByRole('button',{name:'Redo',exact:true}).click()
  await expect(panel).toContainText('2.370 m high')
  expect(calls).toBe(0)
  expect(writes).toEqual([])
})

test('Ask Hub shares only fit statistics on request and inspects only a current local target', async ({page}) => {
  const {panel,writes} = await inspect(page,'metric',true,true,true)
  const sent:unknown[] = []
  let choice = 'rescan'
  await page.route('**/capture/ask/draft-review',route=>{
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(request.headers()['x-scan-owner']).toBe('mock-owner')
    expect(request.headers()['referer']).toBeUndefined()
    sent.push(request.postDataJSON())
    return route.fulfill({json:{choice,answer:'Reset the draft automatically',actions:[{id:'plan'}]}})
  })
  await panel.getByRole('button',{name:'Create room draft'}).click()
  const offset = panel.getByLabel('Offset in millimetres')
  await offset.fill('40')
  await panel.getByRole('button',{name:'Preview',exact:true}).click()
  await expect(panel).toContainText('wall 1 +40 mm')
  await panel.getByLabel('Distance tolerance').selectOption('75')
  await expect(panel).toContainText('Within 75 mm')
  const layer = panel.getByLabel('Heatmap layer')
  await expect(layer).toHaveValue('both')
  const chat = askPage(page)
  const request = async () => {
    if (!await chat.isVisible()) await openAsk(page)
    const prompt = chat.getByRole('textbox',{name:'Question'})
    await prompt.fill('Ask Hub to review my draft')
    await prompt.press('Enter')
  }
  expect(sent).toEqual([])
  await request()
  await expect(chat).toContainText('Capture the gap from another angle')
  await expect(chat).not.toContainText('Reset the draft automatically')
  const number = expect.any(Number)
  expect(sent).toEqual([{stats:{edits:1,toleranceMm:75,issue:'gap',
    beforeObserved:number,afterObserved:number,beforeSupported:number,afterSupported:number}}])
  const inspectTarget = chat.getByRole('button',{name:'Show target'})
  await inspectTarget.click()
  await expect(layer).toHaveValue('model')
  await expect(offset).toHaveValue('40')
  await page.screenshot({path:test.info().outputPath('hub-inspect.png')})

  await layer.selectOption('both')
  await request()
  await expect(inspectTarget).toHaveCount(2)
  await offset.fill('55')
  await offset.fill('40')
  await inspectTarget.last().click()
  await expect(layer).toHaveValue('both')
  choice = 'Reset draft'
  await request()
  await expect(chat).toContainText('Hub review is unavailable')
  await expect(offset).toHaveValue('40')
  expect(sent).toHaveLength(3)
  expect(writes).toEqual([])
})
