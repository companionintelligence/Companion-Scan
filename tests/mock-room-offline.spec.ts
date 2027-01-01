/** The private file bundle must work with the network disabled and no web origin. */
import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readProposal } from '../src/viewer/proposal/model.ts'

test.use({ permissions: [], serviceWorkers: 'block', reducedMotion: 'reduce' })

test('a standalone local room opens, edits and exports offline without contacting Scan', async ({
  page,
  context,
}, info) => {
  const input = info.outputPath('private-address-01234.glb')
  const output = info.outputPath('private-address-01234.html')
  const run = () => spawnSync(process.execPath, ['scripts/room-editor.mjs', input, output], { encoding: 'utf8' })
  writeFileSync(input, readFileSync('tests/fixtures/room-proposal.glb'))
  const packed = run()
  expect(packed.status, packed.stderr).toBe(0)
  const html = readFileSync(output, 'utf8')
  expect(html).toContain("connect-src 'none'")
  expect(html).toContain('SIL OPEN FONT LICENSE')
  expect(html).toContain('three.js authors')
  expect(html).not.toContain('private-address-01234')
  expect(html).not.toContain(process.cwd())
  expect(html).not.toContain('/api/')
  expect(html).not.toContain('/sw.js')
  expect(html).not.toContain('Private pairing code')
  expect(html).not.toContain('Open from my GPU')
  expect(html).not.toContain('/v1/room')
  expect(run().status).not.toBe(0)
  expect(readFileSync(output, 'utf8') === html).toBe(true)

  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const protocol = new URL(request.url()).protocol
    if (protocol !== 'file:' && protocol !== 'blob:') errors.push(protocol)
  })
  await context.setOffline(true)
  await page.goto(pathToFileURL(output).href)
  await expect(page.locator('#counts')).toHaveText('1 movable · 1 fixed')
  await expect(page.locator('canvas')).toBeVisible()
  await expect(page.locator('#another')).toBeHidden()
  await page.locator('#ref-start').click()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.locator('#length').fill('1.2')
  await page.locator('#ref-apply').click()
  await expect(page.locator('#dx')).toHaveText('≈ 0 m')
  await page.locator('#ref-clear').click()
  await expect(page.locator('#dx')).toHaveText('0')
  await page.getByRole('button', { name: 'Top view' }).click()
  await page.locator('#x').press('ArrowRight')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export copy' }).click()
  const copy = await download
  expect(copy.suggestedFilename()).toBe('room-design.glb')
  const read = (path: string) => readProposal(Uint8Array.from(readFileSync(path)).buffer).parts
  const original = read(input)
  const edited = read(await copy.path())
  expect(edited[0]).toEqual(original[0])
  expect(edited[1].position[0]).toBeGreaterThan(original[1].position[0])
  expect(errors).toEqual([])

  // Even if someone serves the file, a web origin must not use the local entry point.
  const hosted = await context.newPage()
  await hosted.route('https://local.invalid/test', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await hosted.goto('https://local.invalid/test')
  await expect(hosted.locator('#intro')).toContainText('open it locally')
  await expect(hosted.locator('canvas')).toHaveCount(0)
})

test('invalid bytes are rejected before writing the HTML', async ({}, info) => {
  const input = info.outputPath('bad-room.glb')
  const output = info.outputPath('bad-room.html')
  writeFileSync(input, 'not a room')
  const result = spawnSync(process.execPath, ['scripts/room-editor.mjs', input, output], { encoding: 'utf8' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).not.toContain(input)
  expect(() => readFileSync(output)).toThrow(/ENOENT/)
})
