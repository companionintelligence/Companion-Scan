import { expect, test, type TestInfo } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readProposal } from '../src/viewer/proposal/model.ts'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })
async function bundle(info: TestInfo) {
  const b = Uint8Array.from(readFileSync('tests/fixtures/room-proposal.glb'))
  const original = readProposal(b.buffer)
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const reference = info.outputPath('reference.glb')
  writeFileSync(reference, b)
  const files = [reference]
  for (const [i, x] of [0.3, -0.3].entries()) {
    const a = new Uint8Array(
      await original
        .copy([
          [0, 0, 0],
          [x, 0, 0],
        ])
        .arrayBuffer(),
    )
    const model = info.outputPath('local-' + i + '.glb'),
      report = info.outputPath('report-' + i + '.json')
    writeFileSync(model, a)
    writeFileSync(
      report,
      JSON.stringify({
        schema: 'companion.visit-alignment.v1',
        accepted: true,
        measured: false,
        reason: 'review-required',
        movingSHA256: hash(a),
        referenceSHA256: hash(b),
        scale: 1,
        movingToReference: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0, 0, 1, 0],
          [0, 0, 0, 1],
        ],
        inliers: 28,
        matches: 40,
        heldOutInliers: i ? 4 : 7,
        heldOutMatches: 10,
        regions: 5,
        medianErrorFraction: 0.004,
        p90ErrorFraction: 0.007,
        regionDriftFraction: 0.009,
        extra: 'discard-me-555',
      }),
    )
    files.push(model, report)
  }
  return files
}

test('open and close local comparisons, reject mismatched files, switch sections on touch layouts', async ({
  page,
}, info) => {
  const files = await bundle(info)
  await page.goto('/room-proposal.html')
  await page.getByRole('link', { name: 'Compare aligned visits' }).click()
  await expect(page).toHaveURL(/\/room-compare\.html$/)
  expect(await page.evaluate(() => document.referrer)).toBe('')
  await expect(page.locator('#open')).toBeEnabled()
  const open = page.locator('#files')
  await open.setInputFiles([files[0], files[1], files[4]])
  await expect(page.locator('#error')).toContainText('Unable to compare')
  await expect(page.locator('canvas')).toHaveCount(0)
  await open.setInputFiles(files)
  await expect(page.locator('#viewport canvas')).toBeVisible()
  await expect(page.locator('#furniture')).toBeDisabled()
  await expect(page.locator('#weak')).toBeHidden()
  await page.locator('#area').selectOption('1')
  await expect(page.locator('#weak')).toBeVisible()
  await expect(page.locator('#details')).toContainText('4 of 10')
  for (const [width, height] of [
    [320, 640],
    [844, 390],
    [1366, 768],
  ]) {
    await page.setViewportSize({ width, height })
    for (const button of ['one', 'two', 'combined', 'split', 'fit', 'ref', 'reset']) {
      await expect(page.locator('#' + button)).toBeInViewport({ ratio: 0.98 })
      await page.locator('#' + button).click()
      if (button === 'combined') await expect(page.locator('#mix')).toBeVisible()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  }
  await page.locator('#divider').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('#divider')).toHaveValue('49')
  await page.locator('#clear').click()
  await expect(page.locator('canvas')).toHaveCount(0)
  await expect(page.locator('#area option')).toHaveCount(0)
  await open.setInputFiles(files.slice(0, 3))
  await expect(page.locator('#divider')).toHaveValue('50')
  await expect(page.locator('#area')).toBeHidden()
})

test('standalone comparison validates, strips extra report fields and opens without a network', async ({
  page,
  context,
}, info) => {
  const files = await bundle(info)
  const out = info.outputPath('local-compare.html')
  const create = (paths: string[]) =>
    spawnSync(process.execPath, ['scripts/room-editor.mjs', '--compare', out, ...paths], { encoding: 'utf8' })
  expect(create([files[0], files[1], files[4]]).status).toBe(1)
  const result = create(files)
  expect(result.status, result.stderr).toBe(0)
  expect(create(files).status).toBe(1)
  const html = readFileSync(out, 'utf8')
  expect(html).toContain("connect-src 'none'")
  expect(html).not.toContain('local-0.glb')
  const parts = Array.from(html.matchAll(/data-part>([^<]*)</g), (m) =>
    Buffer.from(m[1], 'base64').toString(),
  )
  expect(parts).toHaveLength(5)
  for (const p of parts) expect(p).not.toContain('discard-me-555')
  const requests: string[] = []
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) requests.push(r.url())
  })
  await context.setOffline(true)
  await page.goto(pathToFileURL(out).href)
  await expect(page.locator('canvas')).toBeVisible()
  await expect(page.locator('#area option')).toHaveCount(2)
  await expect(page.locator('a,script[data-part]')).toHaveCount(0)
  await page.locator('#combined').click()
  await expect(page.locator('#mix')).toBeVisible()
  expect(requests).toEqual([])
})

test('tabletop pin is opt-in, survives reopening this comparison and can be forgotten', async ({
  page,
}, info) => {
  test.setTimeout(65000)
  const files = await bundle(info)
  const open = async () => {
    await page.goto('/room-compare.html')
    await page.evaluate(async () => {
      const path = '/src/test/webxr-emulation.ts'
      const { installWebXREmulation } = await import(path)
      await installWebXREmulation()
      const xr = navigator.xr!
      const request = xr.requestSession.bind(xr)
      xr.requestSession = async (...args) => {
        const session = await request(...args)
        Object.assign(window, { testPinSession: session })
        return session
      }
    })
    await page.locator('#files').setInputFiles(files)
    await expect(page.locator('#pin')).toBeVisible()
  }
  const select = () =>
    page.evaluate(() =>
      (window as unknown as Window & { testPinSession: XRSession }).testPinSession.dispatchEvent(
        new Event('select'),
      ),
    )
  const exit = async () => {
    await page.evaluate(() =>
      (window as unknown as Window & { testPinSession: XRSession }).testPinSession.end(),
    )
    await expect(page.locator('#split')).toHaveAttribute('aria-pressed', 'true')
  }
  await open()
  const shaderErrors: string[] = []
  page.on('console', m => { if (m.type() === 'error' && /shader|webgl/i.test(m.text())) shaderErrors.push(m.text()) })
  await page.locator('#appearance').selectOption('hybrid')
  await expect(page.locator('#detail-count')).toContainText('surface splats')
  await page.locator('#appearance').selectOption('light')
  await expect(page.locator('#detail-count')).toContainText('surface splats')
  await expect(page.locator('#remember')).not.toBeChecked()
  await page.locator('#remember').check()
  await page.locator('#pin').click()
  await expect(page.locator('#pin-info')).toContainText('select to pin')
  await select()
  await expect(page.locator('#pin-info')).toContainText('Saved pin')
  await exit()
  expect(shaderErrors).toEqual([])
  await open()
  await expect(page.locator('#appearance')).toHaveValue('mesh')
  await expect(page.locator('#pin')).toHaveText('Restore in AR')
  await page.locator('#pin').click()
  await expect(page.locator('#pin-info')).toContainText('Saved pin')
  await select()
  await expect(page.locator('#two')).toHaveAttribute('aria-pressed', 'true')
  await exit()
  await page.locator('#forget').click()
  await expect(page.locator('#forget')).toHaveText('Confirm removal')
  // Another tab replaces the record between confirmation taps.
  const before = await page.evaluate(() => {
    const key = 'companion-scan-runtime-anchors'
    const original = localStorage.getItem(key)!
    const copy = JSON.parse(original)
    copy.anchors[0].uuid = crypto.randomUUID()
    localStorage.setItem(key, JSON.stringify(copy))
    return { original, replacement: localStorage.getItem(key) }
  })
  await page.locator('#forget').click()
  await expect(page.locator('#pin-info')).toContainText('incomplete')
  expect(await page.evaluate(() => localStorage.getItem('companion-scan-runtime-anchors'))).toBe(before.replacement)
  await page.evaluate((value) => localStorage.setItem('companion-scan-runtime-anchors', value), before.original)
  await page.locator('#forget').click()
  await page.locator('#forget').click()
  await expect(page.locator('#pin-info')).toContainText('removed')
  await open()
  await expect(page.locator('#pin')).toHaveText('Place in AR')
})

test('a review waiting for XR permission cannot cross a change of account', async ({ page }, info) => {
  const files = await bundle(info)
  await page.goto('/room-compare.html')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'xr', {
      configurable: true,
      value: {
        isSessionSupported: (kind: string) => kind === 'immersive-ar'
          ? new Promise<boolean>((resolve) => Object.assign(window, { resumeCheck: () => resolve(true) }))
          : Promise.resolve(false),
      },
    })
  })
  await page.locator('#files').setInputFiles(files)
  await page.waitForFunction(() => 'resumeCheck' in window)
  await page.evaluate(() => {
    // Same-document update has no storage event. The resumed operation still has to check.
    localStorage.setItem('companion-scan-walk-account-boundary', 'hub:' + crypto.randomUUID())
    ;(window as Window & { resumeCheck?: () => void }).resumeCheck!()
  })
  await expect(page.locator('#review')).toBeHidden()
  await expect(page.locator('#open')).toBeEnabled()
  await expect(page.locator('#ar-tools')).toBeHidden()
  await expect(page.locator('#viewport canvas')).toHaveCount(0)
})

test('an opaque AR session ends before a placement can begin', async ({ page }, info) => {
  const files = await bundle(info)
  await page.goto('/room-compare.html')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'xr', {
      configurable: true,
      value: {
        isSessionSupported: async (kind: string) => kind === 'immersive-ar',
        requestSession: async () => ({
          environmentBlendMode: 'opaque',
          end: async () => { document.body.dataset.opaqueEnded = 'yes' },
        }),
      },
    })
  })
  await page.locator('#files').setInputFiles(files)
  await page.locator('#pin').click()
  await expect(page.locator('body')).toHaveAttribute('data-opaque-ended', 'yes')
  await expect(page.locator('#pin-info')).toContainText('unavailable')
  await expect(page.locator('#split')).toHaveAttribute('aria-pressed', 'true')
})
