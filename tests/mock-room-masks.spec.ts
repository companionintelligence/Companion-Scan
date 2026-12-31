import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const local = resolve('scripts/room-masks.html')
test.use({ permissions: [], serviceWorkers: 'block' })

test('review one item in two local views, correct an outline and export only the masks', async ({ page, context }) => {
  const photos = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 220
    const ctx = canvas.getContext('2d')!
    return ['red', 'blue'].map((color) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 320, 220)
      return canvas.toDataURL().split(',')[1]
    })
  })
  const blocked: string[] = []
  page.on('request', (r) => {
    if (!['file:', 'blob:'].includes(new URL(r.url()).protocol)) blocked.push(r.url())
  })
  await context.setOffline(true)
  await page.goto(pathToFileURL(local).href)
  await expect(page.locator('#choose')).toBeEnabled()
  const files = photos.map((data, i) => ({
    name: 'private-' + (i ? '2' : '10') + '.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  }))
  await page.locator('#files').setInputFiles(files)
  await expect(page.locator('#stage')).toBeVisible()
  await expect(page.locator('#free')).toBeDisabled()
  await page.locator('#label').selectOption('Chair')
  await page.locator('#free').check()
  const draw = async () => {
    for (const [x, y] of [[24, 18], [104, 18], [104, 90], [24, 90]]) {
      await page.locator('#draw').click({ position: { x, y } })
    }
    await page.locator('#close').click()
    await expect(page.locator('polygon')).toHaveCount(1)
  }
  await draw()
  await expect(page.locator('#save')).toBeDisabled()
  await page.locator('polygon').click()
  await page.locator('#remove').click()
  await expect(page.locator('polygon')).toHaveCount(0)
  await page.locator('#undo').click()
  await expect(page.locator('polygon')).toHaveCount(1)
  await page.locator('#next').click()
  await expect(page.locator('#stage')).toBeVisible()
  await draw()
  const download = page.waitForEvent('download')
  await page.locator('#save').click()
  const output = await download
  expect(output.suggestedFilename()).toBe('outlines.json')
  const data = readFileSync(await output.path(), 'utf8')
  expect(data).not.toContain('private-')
  expect(data).not.toContain('data:image')
  const item = JSON.parse(data).parts[0]
  expect(item.label).toBe('Chair')
  expect(item.editable).toBe(true)
  expect(item.masks).toHaveLength(2)
  expect(item.masks[0].sha256).toBe(createHash('sha256').update(files[1].buffer).digest('hex'))
  expect(item.masks[0].outlines[0][0]).toEqual([0.075, 0.08182])
  expect(blocked).toEqual([])
  await page.setViewportSize({ width: 360, height: 790 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('the mask collector refuses a hosted copy', async ({ page }) => {
  await page.route('https://example.invalid/room-masks', (r) => r.fulfill({ path: local, contentType: 'text/html' }))
  await page.goto('https://example.invalid/room-masks')
  await expect(page.locator('#choose')).toBeDisabled()
  await expect(page.locator('#status')).toContainText('local file')
})
