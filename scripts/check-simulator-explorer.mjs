// Live browser check. Only connect to the explicit local replay server.
import { chromium, webkit } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const [port, out, engine = 'webkit', preset = 'geometry', ...only] = process.argv.slice(2)
assert(
  out &&
    /^[1-9]\d{0,4}$/.test(port) &&
    +port <= 65535 &&
    ['webkit', 'chromium'].includes(engine) &&
    ['geometry', 'detail', 'joint'].includes(preset),
  'Specify port, output directory, webkit or chromium, geometry or detail, and optional room keys',
)
await mkdir(out, { recursive: true })
const origin = 'http://127.0.0.1:' + port
const { rooms } = await (await fetch(origin + '/atlas/manifest.json', { redirect: 'error' })).json()
const target = rooms.filter((r) => !only.length || only.includes(r.key))
assert.equal(target.length, only.length || rooms.length)
assert.ok(target.length)
const browser = await (engine === 'webkit' ? webkit : chromium).launch({
  headless: true,
  ...(engine === 'chromium' ? { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } : {}),
})
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(70000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url())
  })
  for (const s of target) {
    assert.match(s.key, /^[\w-]+$/)
    const detail = preset === 'detail'
    if (detail) assert(s.detail)
    if (preset === 'joint') assert(s.joint)
    const prefix = join(out, [engine, s.key, preset].join('-'))
    const t = Date.now()
    await page.goto(origin + '/explore.html?room=' + s.key + '&view=live&field=' + preset)
    const picture = async () => {
      await page.waitForFunction(() => document.querySelector('#media canvas')?.width === 336)
      return Buffer.from(
        await page.locator('#media canvas').evaluate((c) => c.toDataURL('image/png').split(',')[1]),
        'base64',
      )
    }
    const first = await picture()
    await writeFile(prefix + '.png', first)
    const ms = Date.now() - t
    assert.equal(await page.locator('#inventory button').count(), s.objects)
    await page.getByRole('button', { name: 'Right', exact: true }).click()
    await page.waitForFunction(
      (encoded) =>
        document.querySelector('#media canvas')?.width === 336 &&
        document.querySelector('#media canvas').toDataURL('image/png').split(',')[1] !== encoded,
      first.toString('base64'),
    )
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await page.waitForFunction(
      (encoded) =>
        document.querySelector('#media canvas')?.width === 336 &&
        document.querySelector('#media canvas').toDataURL('image/png').split(',')[1] === encoded,
      first.toString('base64'),
    )
    await page.locator('#layers').getByRole('button', { name: 'Point cloud' }).click()
    await page.waitForFunction(
      (n) => document.querySelector('#hint').textContent.includes(n.toLocaleString() + ' learned points'),
      detail ? s.detail.points : s.after.points,
    )
    const href = await page.locator('#download').getAttribute('href')
    assert.equal(href, '/atlas/rooms/' + s.key + '/' + (detail ? 'detail-' : '') + 'atlas.glb')
    assert.deepEqual(errors, [])
    const result = {
      room: s.key,
      engine,
      preset,
      ms,
      points: detail ? s.detail.points : s.after.points,
      reset: true,
      turn: true,
      objects: s.objects,
    }
    await writeFile(prefix + '.json', JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
  }
} finally {
  await browser.close()
}
