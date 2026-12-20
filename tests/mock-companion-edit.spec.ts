/** Render the real editor against in-memory GLBs. Only Scan's HTTP boundary is mocked. */
import { test, expect, type Page } from '@playwright/test'
import type { EditPatch, WorldProject } from '../src/world/types'
import { planObjectRevert } from '../src/world/object-revert'
import { homeWorld, openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })

async function editor(page: Page, overrides: Record<string, unknown> = {}) {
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
    answer: 'The desk is in the living room.',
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

test('Companion focus selects a 3D node from evidence and ignores model write actions', async ({ page }) => {
  const { ask, action, writes } = await editor(page)
  await ask('Where is my desk?')
  await expect(action('Highlight Desk')).toBeVisible()
  await expect(action('Save rename')).toHaveCount(0)
  await action('Highlight Desk').click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Desk')
  await page.screenshot({ path: test.info().outputPath('highlight.png') })
  expect(writes).toHaveLength(1)
  expect(writes[0]?.path).toMatch(/\/ask$/)
})

test('A selected object can be renamed after preview and undone through the saved patch', async ({ page }) => {
  const { ask, action, writes } = await editor(page)
  await ask('Highlight the desk.')
  await action('Highlight Desk').click()
  await ask('Rename this to Workbench')
  await action('Review rename').click()
  await expect(sheet(page)).toContainText('Living room · “Desk” → “Workbench”')
  await expect(sheet(page)).toContainText('every linked scan')
  expect(writes).toEqual([])
  await page.screenshot({ path: test.info().outputPath('review.png') })
  await sheet(page).getByRole('button', { name: 'Save rename' }).click()
  await expect(page.locator('#edit-undo-btn')).toBeEnabled()
  expect(writes).toEqual([{ method: 'POST', path: '/worlds/project-home/patches', body: {
    scope: 'thing', targetId: 't-desk', originTargetId: 's-living:desk:lod', scanId: 's-living', label: 'Workbench', baseRevision: 0,
  } }])
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Workbench')
  await ask('Undo rename')
  await action('Undo rename').click()
  await expect(page.locator('#edit-undo-btn')).toBeDisabled()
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
