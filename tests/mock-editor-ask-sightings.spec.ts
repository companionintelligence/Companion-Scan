/** Real editor, generated GLB and frame set. No requests to a live Place or an LLM. */
import { test, expect } from '@playwright/test'
import { askPage, openAsk } from './support/editor-page'
import { homeWorld, openSampleHome, ROOMS, sampleHome } from './support/sample-home'
import { roomGlb } from './support/room-glb'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })

test('Ask leads from a saved measurement to its object and recorded frame, then refuses a stale card', async ({ page }) => {
  const scans = homeWorld().scans as Record<string, unknown>[]
  for (const scan of scans) scan.scaleKind = 'metric'
  const home = await sampleHome(page, { photos: true, world: { scans } })
  const living = ROOMS.find(room => room.scanId === 's-living')!
  const model = roomGlb(living.things.map(t => t.id === 'sofa' ? { ...t, frameIndex: 1 } : t))
  await page.route('**/scans/s-living.glb', route => route.fulfill({ contentType: 'model/gltf-binary', body: model }))
  const sofa = { reference: 'a'.repeat(32), kind: 'sofa', area: 'Living room', capturedAt: '2026-11-10T18:00:00.000Z',
    device: 'Quest', confidence: 'high', measured: true, needsReview: false }
  const lamp = { ...sofa, reference: 'b'.repeat(32), kind: 'lamp', from: 'sofa', fromReference: sofa.reference, distanceM: 1.62 }
  await page.route('**/worlds/project-home/ask', route => route.fulfill({ json: {
    answer: 'The nearest measured point to the sofa was a lamp, 1.62 m away. Check the recorded view.',
    mode: 'evidence', citations: [sofa, lamp, { ...lamp, reference: 'editor:1' }, { ...lamp, kind: 'Untrusted' }],
  } }))
  const path = '/worlds/project-home/ask-evidence'
  const queries: unknown[] = []
  await page.route('**' + path, route => {
    const query = route.request().postDataJSON()
    queries.push(query)
    if (query.fromReference) return route.fulfill({ json: { reference: query.reference, scanId: 's-living',
      targetId: 's-living:lamp:lod', from: {reference: sofa.reference, scanId: 's-living', targetId: 's-living:sofa:lod'} } })
    return route.fulfill({ json: { reference: query.reference, scanId: 's-living', targetId: 's-living:sofa:lod' } })
  })
  await openSampleHome(page)
  await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
  const chat = askPage(page)
  await openAsk(page)
  const input = chat.getByRole('textbox', { name: 'Question' })
  await input.fill('What was near my sofa?')
  await input.press('Enter')
  await expect(chat.locator('.sc-sighting')).toHaveCount(2)
  await expect(chat).toContainText('sofa · Living room · Quest')
  await expect(chat).toContainText('1.62 m from sofa · high confidence')
  await expect(chat.locator('time').first()).toHaveAttribute('datetime', sofa.capturedAt)
  await expect(page.locator('#scale-label')).not.toContainText('unit not checked')
  await page.screenshot({ path: test.info().outputPath('Ask-sources.png') })
  expect(queries).toEqual([])
  await chat.getByRole('button', { name: /^Show in 3D · sofa/ }).click()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Sofa')
  expect(queries).toEqual([{ reference: sofa.reference, scanIds: ['s-living'] }])
  await expect(chat, 'the conversation stays beside what it shows').toBeVisible()
  await openAsk(page)
  await page.route('**' + path, route => route.fulfill({ status: 409, json: {} }), { times: 1 })
  await chat.getByRole('button', { name: /^Show in 3D · lamp/ }).click()
  await expect(chat).toContainText('Sighting unavailable')
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText('Sofa')
  const both = chat.getByRole('button', { name: /^Show both · lamp/ })
  await page.route('**' + path, route => route.fulfill({json:{reference:lamp.reference, scanId:'s-living',targetId:'s-living:lamp:lod',
    from:{reference:sofa.reference,scanId:'foreign',targetId:'s-living:sofa:lod'}}}), {times:1})
  await both.click()
  await expect(both).toBeEnabled()
  await expect(chat).toContainText('Sighting unavailable')
  await expect(page.locator('.label3d.is-evidence-source:visible')).toHaveCount(0)
  await both.click()
  await expect(chat, 'the conversation stays beside what it shows').toBeVisible()
  await expect(page.locator('.label3d.is-picked:visible')).toHaveText(/lamp/i)
  await expect(page.locator('.label3d.is-evidence-source:visible')).toHaveText('Sofa')
  expect(queries.at(-1)).toEqual({reference: lamp.reference, fromReference:sofa.reference, scanIds:['s-living']})
  await page.screenshot({path: test.info().outputPath('Ask-pair.png')})
  await openAsk(page)
  await chat.getByRole('button', { name: /^Check photos · sofa/ }).click()
  await expect(page.locator('.label3d.is-evidence-source:visible')).toHaveCount(0)
  await expect(page.locator('#photos-summary')).toContainText('Recorded photo for sofa')
  await expect(page.locator('#photo-viewer')).toBeVisible()
  await expect(page.locator('.photo-card.active')).toHaveAttribute('data-frame-id', 'sess-living-00001')
  expect(home.writes.every(w => w.path === path || w.path.endsWith('/ask'))).toBe(true)
})
