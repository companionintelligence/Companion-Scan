/** Render the real editor against in-memory GLBs. Only Scan's HTTP boundary is mocked. */
import { test, expect, type Page } from '@playwright/test'
import type { EditPatch, WorldProject } from '../src/world/types'
import { planObjectRevert } from '../src/world/object-revert'
import { homeWorld, openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })

async function editor(page: Page, overrides: Record<string, unknown> = {}) {
  // The test GLBs are authored in metres. Placement alone does not establish scale.
  const scans = homeWorld().scans as Record<string, unknown>[]
  overrides = { scans:scans.map(scan => ({ ...scan, scaleKind:'metric' })), ...overrides }
  const home = await sampleHome(page, { world: overrides })
  const world = { ...homeWorld(), ...overrides } as unknown as WorldProject
  const store = (value: Partial<EditPatch>) => {
    const revision = world.patchRevision = (world.patchRevision ?? 0) + 1
    const patch = { ...value, patchId: 'p-' + revision, revision, createdAt: new Date().toISOString() } as EditPatch
    world.editPatches.push(patch)
    return { json: { ok: true, world, patch } }
  }
  await page.route(/\/worlds\/project-home\/patches$/, route =>
    route.request().method() === 'POST' ? route.fulfill(store(route.request().postDataJSON())) : route.fulfill({ json: world.editPatches }))
  await page.route(/\/worlds\/project-home\/patches\/revert$/, route => {
    const plan = planObjectRevert(world, route.request().postDataJSON())
    return route.fulfill(plan.ok ? store(plan.patch) : { status: plan.status, json: { error: plan.message } })
  })
  await page.route(/\/worlds\/project-home\/ask$/, route => route.fulfill({ json: {
    answer: 'The desk is in the living room.', references:['desk', 'nonexistent', 'editor:1'],
    actions: [{ id: 'find:desk' }, { id: 'editor:1', label: 'Save rename' }],
  } }))
  await openSampleHome(page)
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  const ask = async (text: string) => {
    if (!await chat.isVisible()) await page.locator('#editor-companion').getByRole('button', { name: 'Ask Companion' }).click()
    const question = chat.getByRole('textbox', { name: 'Question' })
    await question.fill(text)
    await question.press('Enter')
  }
  const action = (name: string) => chat.getByRole('button', { name, exact: true })
  return { chat, ask, action, writes: home.writes }
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Rename this object?' })

// Undo starts hidden but enabled. Only the visible control reflects the save queue.
const expectSaved = (page: Page) => expect(page.locator('#edit-undo-btn:visible')).toBeEnabled()
async function expectReverted(page: Page) {
  const undo = page.locator('#edit-undo-btn')
  await expect(undo).toBeDisabled()
  // Undo is also disabled while the revert is in flight. Wait for the stack to empty.
  await expect(undo).toBeHidden()
}

test('Inspect shows calibrated model extents and a detection score on the matching object', async ({ page }) => {
  const { ask, chat, action, writes } = await editor(page)
  await ask('Inspect desk')
  await expect(chat).toContainText('Detection score 93%')
  await expect(chat).toContainText('1.20 × 0.75 × 0.60 m')
  await page.screenshot({ path: test.info().outputPath('evidence.png') })
  await action('Check photos').click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Desk')
  expect(writes).toHaveLength(0)
})

test('a verified placement with no scale cannot supply metric evidence or accept a move in meters', async ({ page }) => {
  const { ask, chat, action, writes } = await editor(page, { scans:homeWorld().scans })
  await ask('Inspect desk')
  await expect(chat).toContainText('No verified metric bounds')
  await ask('Move desk 10 cm up')
  await expect(chat).toContainText('Verify the scan scale')
  await expect(action('Review move')).toHaveCount(0)
  expect(writes).toHaveLength(0)
})

for (const [question, op, fields] of [
  ['Move desk 20 cm up', 'move', { transform: { position: { y: expect.closeTo(0.58, 2) } } }],
  ['Resize desk to 120%', 'resize', { transform: { scale: { x: expect.closeTo(1.44) } } }],
  ['Merge desk into shelf', 'merge', { visible: false, fields: { 'Duplicate of': { type:'string', value:'s-living:shelf:lod' } } }],
  ['Delete desk', 'delete', { visible: false }],
] as const) {
  test('Review, confirm and reverse a spatial edit · ' + op, async ({ page }) => {
    const { ask, action, writes } = await editor(page, { things:[], thingObservations:[] })
    await ask(question)
    await action('Review ' + op).click()
    const verb = op[0]!.toUpperCase() + op.slice(1)
    const dialog = page.getByRole('dialog', { name: verb + (op === 'merge' ? ' these tags?' : ' this tag?') })
    await expect(dialog).toContainText('Desk')
    expect(writes).toHaveLength(0)
    await page.screenshot({ path: test.info().outputPath(op + '.png') })
    await dialog.getByRole('button', { name: verb + (op === 'merge' ? ' tags' : ' tag') }).click()
    await expectSaved(page)
    expect(writes).toHaveLength(1)
    expect(writes[0]?.body).toMatchObject({ scope:'object', targetId:'s-living:desk:lod', baseRevision:0, ...fields })
    await ask(op === 'delete' ? 'Restore desk' : 'Undo ' + op)
    await action(op === 'delete' ? 'Restore tag' : 'Undo ' + op).click()
    await expectReverted(page)
    expect(writes[1]?.body).toMatchObject({patchId:'p-1', ...(['move','resize'].includes(op)
      ? { transform:{ scale:{x:expect.closeTo(1.2)}, position:{y:expect.closeTo(0.38)} } } : {})})
  })
}

test('resizing a calibrated desk does not manufacture new captured measurements', async ({ page }) => {
  const { ask, action, chat } = await editor(page)
  await ask('Resize desk to 200%')
  await action('Review resize').click()
  await page.getByRole('dialog', {name:'Resize this tag?'}).getByRole('button', {name:'Resize tag'}).click()
  await expectSaved(page)
  await ask('Measure desk')
  await expect(chat).toContainText('Edited bounds · No verified capture dimensions')
  await expect(chat).not.toContainText('2.40 × 1.50 × 1.20 m')
})

test('a linked move uses one revision for the observation and the Thing, with one undo', async ({ page }) => {
  const { ask, action, writes } = await editor(page)
  await ask('Move desk 20 cm up')
  await action('Review move').click()
  // Hold the Thing response so the observation alone cannot make Undo available.
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/worlds\/project-home\/patches$/, async route => {
    const request = route.request()
    if (request.method() === 'POST' && request.postDataJSON().scope === 'thing') await pending
    await route.fallback()
  })
  try {
    await page.getByRole('dialog', {name:'Move this tag?'}).getByRole('button', {name:'Move tag'}).click()
    await expect.poll(() => writes.length).toBe(2)
    await expect(page.locator('#edit-undo-btn:visible')).toBeDisabled()
  } finally {
    release()
  }
  await expectSaved(page)
  expect(writes).toHaveLength(2)
  expect(writes[0]?.body).toMatchObject({scope:'object',baseRevision:0,targetId:'s-living:desk:lod'})
  expect(writes[1]?.body).toMatchObject({scope:'thing',baseRevision:0,targetId:'t-desk',originTargetId:'s-living:desk:lod',
    transform:{scanPosition:{y:expect.closeTo(0.58)}}})
  await ask('Undo move')
  await action('Undo move').click()
  await expectReverted(page)
  expect(writes).toHaveLength(3)
  expect(writes[2]?.body).toMatchObject({patchId:'p-1'})
})

test('Companion focus selects a 3D node from evidence and ignores model write actions', async ({ page }) => {
  const { ask, action, writes } = await editor(page)
  await ask('Where is my desk?')
  await expect(action('Highlight Desk')).toBeVisible()
  await expect(action('Save rename')).toHaveCount(0)
  await page.locator('.scene-companion details summary').last().click()
  const source = page.locator('.sc-proof')
  await expect(source).toHaveCount(1)
  await expect(source).toContainText('Desk · Living room · Detection score 93%')
  await expect(source).toContainText('1.20 × 0.75 × 0.60 m')
  await page.screenshot({ path: test.info().outputPath('proof.png') })
  await action('Highlight Desk').click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Desk')
  await page.screenshot({ path: test.info().outputPath('highlight.png') })
  expect(writes).toHaveLength(1)
  expect(writes[0]?.path).toMatch(/\/ask$/)
})

test('A selected object can be renamed after preview and undone through the saved patch', async ({ page }) => {
  const { ask, action, writes, chat } = await editor(page)
  await ask('Highlight the desk.')
  await action('Highlight Desk').click()
  await ask('Rename this to Workbench')
  await action('Review rename').click()
  await expect(sheet(page)).toContainText('Living room · “Desk” → “Workbench”')
  await expect(sheet(page)).toContainText('every linked scan')
  expect(writes).toEqual([])
  await page.screenshot({ path: test.info().outputPath('review.png') })
  await sheet(page).getByRole('button', { name: 'Save rename' }).click()
  await expectSaved(page)
  expect(writes).toEqual([{ method: 'POST', path: '/worlds/project-home/patches', body: {
    scope: 'thing', targetId: 't-desk', originTargetId: 's-living:desk:lod', scanId: 's-living', label: 'Workbench', baseRevision: 0,
  } }])
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Workbench')
  await ask('Inspect Workbench')
  await expect(chat).toContainText('Original detection score before rename 93%')
  await ask('Undo rename')
  await action('Undo rename').click()
  await expectReverted(page)
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Desk')
  expect(writes[1]).toEqual({ method: 'POST', path: '/worlds/project-home/patches/revert', body: { patchId: 'p-1' } })
})

test('Cancel and no-match prompts keep names private, including the next Hub turn', async ({ page }) => {
  const { ask, action, writes, chat } = await editor(page)
  await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
  await ask('Rename fridge to freezer')
  await expect(chat).toContainText('couldn’t match')
  await ask('Rename desk to Private name')
  await action('Review rename').click()
  await sheet(page).getByRole('button', { name: 'Cancel' }).click()
  expect(writes).toEqual([])
  await ask('What is in view?')
  await expect(chat).toContainText('The desk is in the living room.')
  expect(writes).toEqual([{ method: 'POST', path: '/worlds/project-home/ask', body: {
    question: 'What is in view?', history: [], scanId: 's-living',
  } }])
})

const renamed = {
  worldId: 'w', patchId: 'external', revision: 1, scope: 'thing',
  scanId: 's-kitchen', targetId: 't-table', originTargetId: 's-kitchen:table:lod',
  label: 'Desk', createdAt: new Date().toISOString(),
}

test('Same name in two rooms requires choosing one object before review', async ({ page }) => {
  const { ask, chat, writes } = await editor(page, { patchRevision: 1, editPatches: [renamed] })
  await ask('Rename desk to Worktop')
  await expect(chat).toContainText('Which object do you mean?')
  await expect(chat.getByRole('button', { name: /Desk · (Kitchen|Living room)/ })).toHaveCount(2)
  await chat.getByRole('button', { name: /Desk · Kitchen/ }).click()
  await expect(sheet(page)).toContainText('Kitchen · “Desk” → “Worktop”')
  expect(writes).toEqual([])
  await sheet(page).getByRole('button', { name: 'Save rename' }).click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Worktop')
  expect(writes).toHaveLength(1)
  expect(writes[0]?.body).toMatchObject({ scanId: 's-kitchen', targetId: 't-table', baseRevision: 1 })
})

test('Conflict draws the winning name and invalidates the old preview and undo', async ({ page }) => {
  const { ask, chat, action, writes } = await editor(page)
  const conflict = { ...renamed, scanId: 's-living', targetId: 't-desk', originTargetId: 's-living:desk:lod', label: 'Writing desk' }
  await page.route(/\/worlds\/project-home\/patches$/, route => route.fulfill({
    status: 409, json: { error: 'Name changed.', conflicts: [conflict], revision: 1, world: { ...homeWorld(), patchRevision: 1, editPatches: [conflict] } },
  }))
  await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
  await ask('Rename desk to Workbench')
  await action('Review rename').click()
  await sheet(page).getByRole('button', { name: 'Save rename' }).click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Writing desk')
  await ask('Undo rename')
  await expect(chat).toContainText('no recent Companion rename')
  await action('Review rename').click()
  await expect(page.getByText('The selection or scene changed.', { exact: false })).toBeVisible()
  await expect(sheet(page)).toHaveCount(0)
  expect(writes).toHaveLength(1)
})

test('An unlinked detection uses only its scan, including the existing toolbar undo', async ({ page }) => {
  const { ask, action, writes } = await editor(page, { things: [], thingObservations: [] })
  await ask('Could you please rename the desk to “Workshop   table”?')
  await action('Review rename').click()
  await expect(sheet(page)).toContainText('This changes the name in this scan.')
  await sheet(page).getByRole('button', { name: 'Save rename' }).click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Workshop table')
  expect(writes[0]?.body).toEqual({ scope: 'object', targetId: 's-living:desk:lod', scanId: 's-living', label: 'Workshop table', baseRevision: 0 })
  await page.locator('#edit-undo-btn').click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Desk')
  expect(writes[1]?.body).toEqual({ patchId: 'p-1' })
})
