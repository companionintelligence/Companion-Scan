import { expect, test } from '@playwright/test'
import { sceneryFixture } from './support/trained-room.ts'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })

// One opaque blue foreground splat. The camera and the atlas roll in opposite
// directions, so the red/green gradient should be reversed along both axes.
function colors() {
  const { ply, start, report, pair, scenery, bind } = sceneryFixture()
  const stride = (ply.length - start) / report.quality.count
  for (let i = 0; i < report.quality.count; i++) {
    const pos = start + i * stride
    ply.writeFloatLE(i === 0 ? 12 : -32, pos + stride - 44)
    for (let j = 0; j < 3; j++) {
      ply.writeFloatLE(j === 2 ? 1.77 : -1.77, pos + j * 4)
      ply.writeFloatLE(Math.log(0.08), pos + stride - 24 + j * 4)
      ply.writeFloatLE(j === 2 ? -2 : 0, pos + stride - 12 + j * 4)
    }
  }
  report.camera = { transform: [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0.2], [0, 0, 0, 1]], fovY: 90 }
  const pixels = Buffer.alloc(4 * 4 * 4)
  for (let i = 1; i < 16; i++) pixels.set([20 + 60 * (i % 4), 20 + 60 * Math.floor(i / 4), 0, 255], 4 * i)
  Object.assign(scenery, { width: 4, height: 4, fx: 4, fy: 4, cx: 2, cy: 2,
    axes: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], rgba: pixels.toString('base64') })
  bind()
  return pair()
}

test('directional scenery clamps inside its support, stays black outside and never covers the splats', async ({ page }) => {
  await page.goto('/room-proposal.html')
  await page.addStyleTag({ content: `
    #trained-stage { position:fixed; top:0; left:0; width:256px; height:256px; z-index:5 }
    #trained-stage nav { display:none }
  ` })
  await page.locator('#trained-files').setInputFiles(colors())
  await page.locator('#trained-reset:enabled').waitFor({ state: 'attached', timeout: 45_000 })
  await expect(page.locator('#trained-stats')).toContainText('no measured depth')
  const image = await page.locator('#trained-canvas canvas').screenshot()
  const samples = await page.evaluate(async png => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + png
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0, 256, 256)
    return [[80, 80], [176, 80], [67, 80], [48, 80], [176, 176], [160, 176], [128, 128]]
      .map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)))
  }, image.toString('base64'))
  const expected = [[200, 200, 0], [20, 200, 0], [200, 200, 0], [0, 0, 0], [0, 0, 0], [40, 10, 0], [0, 0, 255]]
  for (const [i, channels] of samples.entries()) {
    for (const [c, value] of channels.entries()) expect(Math.abs(value - expected[i][c]), 'pixel ' + i).toBeLessThan(8)
  }
  await page.locator('#trained-close').evaluate(el => (el as HTMLButtonElement).click())
  await expect(page.locator('#trained-stats')).toBeEmpty()
  await expect(page.locator('canvas')).toHaveCount(0)
})

test('both eyes rotate with the view and ignore translation for distant scenery', async ({ page }) => {
  type Probe = Window & { session?: XRSession, eyes: number[][] }
  await page.setViewportSize({ width: 960, height: 540 })
  await page.goto('/room-proposal.html')
  await page.evaluate(async () => {
    const path = '/src/test/webxr-emulation.ts'
    const { installWebXREmulation } = await import(/* @vite-ignore */ path)
    await installWebXREmulation()
    window.__iwerDevice!.stereoEnabled = true
    window.__iwerDevice!.ipd = 0.063
    // IWER normally supplies identical projections. Offset each optical
    // center so reusing one eye's matrix for the other would be observable.
    const projection = Object.getOwnPropertyDescriptor(XRView.prototype, 'projectionMatrix')!.get!
    Object.defineProperty(XRView.prototype, 'projectionMatrix', {
      get(this: XRView) {
        const matrix = new Float32Array(projection.call(this))
        matrix[8] = matrix[0] * (this.eye === 'left' ? -0.05 : 0.05)
        return matrix
      },
    })
    const state = window as unknown as Probe
    state.eyes = [[], []]
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (...args) => state.session = await request(...args)
    // Sample the scenery pass at each eye center before the foreground draw.
    const draw = WebGL2RenderingContext.prototype.drawArrays
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      draw.apply(this, args)
      const layer = state.session?.renderState.baseLayer
      if (!layer || args[2] !== 3 || this.getParameter(this.DRAW_FRAMEBUFFER_BINDING) !== layer.framebuffer) return
      // Spark sorts with asynchronous GPU readback. Reading to a typed array
      // while Three has a pixel pack buffer bound is INVALID_OPERATION.
      if (this.getParameter(this.PIXEL_PACK_BUFFER_BINDING) ||
          this.getParameter(this.READ_FRAMEBUFFER_BINDING) !== layer.framebuffer) return
      const program = this.getParameter(this.CURRENT_PROGRAM) as WebGLProgram
      if (!this.getUniformLocation(program, 'atlas')) return
      const [x, y, w, h] = this.getParameter(this.VIEWPORT)
      if (w > this.drawingBufferWidth * 0.55) return
      const samples = state.eyes[x ? 1 : 0]
      if (samples.length >= 4) return
      const pixel = new Uint8Array(4)
      this.readPixels(x + w / 2, y + h / 2, 1, 1, this.RGBA, this.UNSIGNED_BYTE, pixel)
      samples.push(pixel[0])
    }
  })
  await page.locator('#trained-files').setInputFiles(colors())
  await page.locator('#trained-vr').click({ timeout: 45_000 })
  for (const [offset, yaw] of [[0, 0], [0.6, 0], [0.6, 0.2], [0.6, Math.PI]]) {
    await page.evaluate(([x, angle]) => {
      const device = window.__iwerDevice!
      device.position.set(x, 1.6, 0)
      device.quaternion.set(0, Math.sin(angle / 2), 0, Math.cos(angle / 2))
      const state = window as unknown as Probe
      state.eyes = [[], []]
    }, [offset, yaw])
    await page.waitForFunction(() => (window as unknown as Probe).eyes.every(samples => samples.length >= 4))
    const eyes = await page.evaluate(() => (window as unknown as Probe).eyes.map(eye => eye.at(-1)!))
    for (const [eye, red] of eyes.entries()) {
      const center = eye === 0 ? -0.05 : 0.05
      const expected = yaw === Math.PI ? 0 : 110 + 240 * Math.tan(yaw - Math.atan(center))
      expect(Math.abs(red - expected), 'eye ' + eye + ' at yaw ' + yaw + ' offset ' + offset + ' eyes ' + eyes).toBeLessThan(5)
    }
  }
  await page.evaluate(() => (window as unknown as Probe).session!.end())
  await page.locator('#trained-close').click()
  await expect(page.locator('canvas')).toHaveCount(0)
})
