import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import sharp from 'sharp'
import type { Scene } from '../src/viewer/twin/types.ts'

const kitchen: Scene = {
  floorY: 0,
  positionsM: { table: [2, .375, 2], book: [2.11, .77, 1.97], chair: [1.84, .45, 3.02] },
  sizesM: { table: [1.2, .75, .8], book: [.24, .04, .17], chair: [.46, .9, .48] },
}

test.use({ viewport: { width: 1000, height: 500 }, hasTouch: true, serviceWorkers: 'block' })

test('local twin fits desktop and phone, picks a real surface and keeps bounded drags separate from orbit', async ({ page }, info) => {
  // Serve only the view and its local dependencies. No Vite server, account or uploaded scan.
  const files = new Map([
    ['/view.ts', 'src/viewer/twin/view.ts'],
    ['/pieces.ts', 'src/viewer/twin/pieces.ts'],
    ['/three.module.js', 'node_modules/three/build/three.module.js'],
    ['/three.core.js', 'node_modules/three/build/three.core.js'],
    ['/controls/OrbitControls.js', 'node_modules/three/examples/jsm/controls/OrbitControls.js'],
    ['/geometries/RoundedBoxGeometry.js', 'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js'],
  ])
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `
      <style>body{width:100vw;height:100vh;margin:0}</style>
      <script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/"}}</script>
      <body><script type="module">
        import { createTwinView } from './view.ts'
        const scene = ${JSON.stringify(kitchen)}
        const host = document.body
        const view = createTwinView(host, kind => {
          host.dataset.selected = kind
          view.update(scene, kind)
        }, (kind,x,z) => { host.dataset.moved = JSON.stringify({kind,x,z}) })
        view.update(scene, 'book')
        host.addEventListener('place', () => {
          scene.positionsM.book = [3.8, .02, 2.4]
          view.update(scene, 'book')
        })
        host.addEventListener('close', () => view.dispose())
      </script>` })
    const file = files.get(path)
    if (!file) return route.abort()
    const text = await readFile(file, 'utf8')
    return route.fulfill({ contentType: 'text/javascript', body: file.endsWith('.ts') ? stripTypeScriptTypes(text) : text })
  })
  await page.goto('https://twin.invalid/')
  const canvas = page.locator('canvas')
  const host = page.locator('body')
  const inspect = async (file: string) => {
    const png = await canvas.screenshot({ path: info.outputPath(file) })
    const { data, info: size } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let book = 0, chair = 0, timber = 0, sx = 0, sy = 0
    for (let i = 0; i < data.length; i += 3) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
      if (r > 181 && g < 108 && b < 78) {
        book++
        sx += i / 3 % size.width
        sy += Math.floor(i / 3 / size.width)
      }
      if (r < 65 && g > 66 && b > 72) chair++
      if (r > 168 && g > 110 && r - b > 56) timber++
    }
    expect(book).toBeGreaterThan(50)
    expect(chair).toBeGreaterThan(350)
    expect(timber).toBeGreaterThan(1200)
    return { x: sx / book, y: sy / book }
  }
  await expect(canvas).toBeVisible()
  await inspect('desktop.png')
  await page.setViewportSize({ width: 320, height: 250 })
  await expect.poll(() => canvas.evaluate(c => (c as HTMLCanvasElement).width)).toBe(320)
  const point = await inspect('phone.png')
  await page.touchscreen.tap(point.x, point.y)
  await expect(host).toHaveAttribute('data-selected', 'book')
  await expect(host).not.toHaveAttribute('data-moved')
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(1800, 300, { steps: 3 })
  await page.mouse.up()
  const move = JSON.parse((await host.getAttribute('data-moved'))!)
  expect(move.kind).toBe('book')
  expect(move.x).toBeCloseTo(4.8 - kitchen.sizesM.book[0] / 2)
  expect(move.z).toBeCloseTo(-.8 + kitchen.sizesM.book[2] / 2)
  // Render the accepted proposal, away from the original tabletop. It must
  // stay visible after Chrome restores the GPU without a layout change.
  await host.dispatchEvent('place')
  await canvas.evaluate(async c => {
    const extension = (c as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!
    await new Promise<void>(resolve => {
      c.addEventListener('webglcontextrestored', () => requestAnimationFrame(() => resolve()), { once: true })
      c.addEventListener('webglcontextlost', () => setTimeout(() => extension.restoreContext(), 100), { once: true })
      extension.loseContext()
    })
  })
  const floor = await inspect('on-floor.png')
  expect(floor.y).toBeGreaterThan(point.y + 60)
  const before = await canvas.screenshot()
  const client = await page.context().newCDPSession(page)
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 10, y: 12 }] })
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 121, y: 20 }] })
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await client.detach()
  expect((await canvas.screenshot()).equals(before)).toBe(false)
  expect(JSON.parse((await host.getAttribute('data-moved'))!)).toEqual(move)
  await host.dispatchEvent('close')
  await expect(canvas).toHaveCount(0)
  expect(errors).toEqual([])
})
