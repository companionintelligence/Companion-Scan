/** A synthetic Memory design, the real editor and a persistent IWER headset.
 * Inspect rendered world coordinates independently of the fitting functions. */
import { expect, test, type Page } from '@playwright/test'
import type { Mesh, MeshStandardMaterial, Scene } from 'three'
import { memoryFixture } from './support/guide-design.ts'

test.use({ serviceWorkers: 'block', permissions: [] })

declare global {
  interface Window {
    furnitureXR: {
      frame: XRSession
      floor?: XRReferenceSpace
      scene?: Scene
      visible(): boolean
      restored: number
      ended: boolean
      select(x: number, z: number): Promise<void>
    }
  }
}

async function enter(memory: Page, furnished = false) {
  const popup = memory.waitForEvent('popup')
  await memory.getByRole('button', { name: 'Open kitchen' }).click()
  const page = await popup
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Open in Scan').waitFor()
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    await (await load('/src/test/webxr-emulation.ts')).installWebXREmulation()
    const device = window.__iwerDevice!
    const controller = device.controllers.right!
    device.position.set(0, 1.6, 0)
    controller.position.set(-0.44, 1.35, -0.1)
    controller.quaternion.set(0, 0, 0, 1)
    const observer = new EventTarget()
    Object.assign(window, { __THREE_DEVTOOLS__: observer })
    observer.addEventListener('observe', (event) => {
      const o = (event as CustomEvent<Scene>).detail
      if (o.isScene && window.furnitureXR) window.furnitureXR.scene = o
    })
    // IWER flags even its known simulated floor as emulated. Preserve all poses.
    const getPose = XRFrame.prototype.getPose
    XRFrame.prototype.getPose = function (space, base) {
      const pose = getPose.call(this, space, base)
      if (pose) Object.defineProperty(pose, 'emulatedPosition', { value: false })
      return pose
    }
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (mode, opts) => {
      const frame = await request(mode, opts)
      const tick = () => new Promise<void>((resolve) => frame.requestAnimationFrame(() => resolve()))
      const ctl: Window['furnitureXR'] = {
        frame,
        restored: 0,
        ended: false,
        visible: () => !!ctl.scene?.getObjectByName('What if · proposed layout')?.visible,
        async select(x, z) {
          device.position.set(x, 1.6, 0)
          const pitch = -Math.atan2(1.6, -z)
          device.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2))
          for (const level of [0, 1, 0]) {
            controller.updateButtonValue('trigger', level)
            for (let i = 0; i < 4; i++) await tick()
          }
        },
      }
      window.furnitureXR = ctl
      const getSpace = frame.requestReferenceSpace.bind(frame)
      frame.requestReferenceSpace = async (kind) => {
        const space = await getSpace(kind)
        if (kind === 'local-floor') ctl.floor = space
        return space
      }
      const restore = frame.restorePersistentAnchor!.bind(frame)
      frame.restorePersistentAnchor = async (id) => {
        ctl.restored++
        return restore(id)
      }
      frame.addEventListener('end', () => {
        ctl.ended = true
      })
      return frame
    }
  })
  await button('Open in Scan').click()
  await button('What if').click()
  await expect(page.locator('.sg-design')).toContainText('Saved in Memory · v1')
  if (furnished) {
    const toggle = button('Furnished view')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  }
  await expect(button('Place in my room')).toBeEnabled()
  await button('Place in my room').click()
  await page.waitForFunction(() => window.furnitureXR?.scene?.getObjectByName('Bip01_Head'))
  expect(await page.evaluate(() => window.furnitureXR.visible())).toBe(false)
  return page
}

const select = (p: Page, x: number, z: number) =>
  p.evaluate(([x, z]) => window.furnitureXR.select(x, z), [x, z])

async function verifyLayout(page: Page) {
  await page.waitForFunction(() => window.furnitureXR.visible())
  const result = await page.evaluate(() => {
    const root = window.furnitureXR.scene!.getObjectByName('What if · proposed layout')!
    const [item] = root.children
    const world = (i: number) => item.children[i].getWorldPosition(item.position.clone()).toArray()
    return { count: root.children.length, body: world(0), panel: world(2) }
  })
  expect(result.count).toBe(1)
  // Viewer is 1.6 m above the floor at local origin. The plan starts at (-1,-1.6,-3). The open front points along +X.
  expect(result.body).toEqual([
    expect.closeTo(0.15, 2),
    expect.closeTo(-1.6 + 0.425, 2),
    expect.closeTo(-1.92, 2),
  ])
  expect(result.panel[0]).toBeCloseTo(0.75, 2)
  expect(result.panel[2]).toBeCloseTo(-1.92, 2)
}

async function verifyFurniture(editor: Page) {
  await editor.waitForFunction(() => window.furnitureXR.visible())
  const result = await editor.evaluate(async () => {
    const xr = window.furnitureXR
    const root = xr.scene!.getObjectByName('What if · proposed layout')!
    const meshes: Mesh[] = []
    root.traverseVisible((node) => {
      if ((node as Mesh).isMesh) meshes.push(node as Mesh)
    })
    // Check the actual rendered geometry independently of the plan and placement helpers.
    root.updateWorldMatrix(true, true)
    const boxes = meshes.map(({ geometry, matrixWorld }) => {
      geometry.computeBoundingBox()
      return geometry.boundingBox!.clone().applyMatrix4(matrixWorld)
    })
    const materials = meshes.map((mesh) => mesh.material as MeshStandardMaterial)
    const panel = boxes[materials.findIndex((material) => material.name === 'Clearance')]
    const body = boxes[0].clone().makeEmpty()
    for (const box of boxes) if (box !== panel) body.union(box)
    const tick = () => new Promise<void>((resolve) => xr.frame.requestAnimationFrame(() => resolve()))
    const geometry = meshes.map((mesh) => mesh.geometry)
    for (let i = 0; i < 4; i++) await tick()
    return {
      count: root.children.length,
      finishes: materials.map((material) => material.name),
      translucent: materials.every((m) => m.transparent && m.opacity > 0 && m.opacity <= 0.35 && !m.depthWrite),
      noStagingShadows: meshes.every((mesh) => !mesh.castShadow && !mesh.receiveShadow),
      stable: meshes.every((mesh, i) => root.getObjectById(mesh.id) === mesh && mesh.geometry === geometry[i]),
      min: body.min.toArray(),
      max: body.max.toArray(),
      panelMin: panel?.min.toArray(),
      panelMax: panel?.max.toArray(),
    }
  })
  expect(result.count).toBe(1)
  expect(result.finishes).toEqual(expect.arrayContaining(['Steel', 'Porcelain', 'Graphite', 'Clearance']))
  expect(new Set(result.finishes).size).toBe(result.finishes.length)
  expect(result.translucent).toBe(true)
  expect(result.noStagingShadows).toBe(true)
  expect(result.stable).toBe(true)
  // 60 cm appliance facing +X, sitting on the tracked floor. Its open reach extends a further 60 cm.
  const xyz = (...values: number[]) => values.map((v) => expect.closeTo(v, 2))
  expect(result.min).toEqual(xyz(-0.15, -1.6, -2.22))
  expect(result.max).toEqual(xyz(0.45, -0.75, -1.62))
  expect(result.panelMin).toEqual(xyz(0.45, -1.415, -2.22))
  expect(result.panelMax).toEqual(xyz(1.05, -1.365, -1.62))
}

for (const { name, furnished, check } of [
  {
    name: 'What if checks real floor points before showing a saved layout to Oscar and returning Iris',
    furnished: false,
    check: verifyLayout,
  },
  {
    name: 'Furnished view preserves the open panel, floor and passthrough after restoring a rotated design',
    furnished: true,
    check: verifyFurniture,
  },
]) {
  test(name, async ({ page, baseURL, browserName }) => {
    test.skip(browserName !== 'chromium', 'WebXR emulation uses Chromium')
    test.setTimeout(90000)
    await memoryFixture(page, new URL(baseURL!).origin)
    const first = await enter(page, furnished)
    await select(first, -1, -3)
    await select(first, 1, -3)
    expect(await first.evaluate(() => window.furnitureXR.visible())).toBe(false)
    await select(first, -0.5, -1.5)
    await check(first)
    await first.waitForFunction(async () => {
      const load = (path: string) => import(/* @vite-ignore */ path)
      return (await load('/src/ar/anchors.ts')).createPersistentAnchorStore().list().length === 1
    })
    await first.evaluate(() => window.furnitureXR.floor!.dispatchEvent(new Event('reset')))
    await first.waitForFunction(() => !window.furnitureXR.visible())
    await select(first, -1, -3)
    expect(await first.evaluate(() => window.furnitureXR.visible())).toBe(false)
    await select(first, 1, -3)
    await check(first)
    await first.evaluate(() => window.furnitureXR.frame.end())
    await first.close()
    const second = await enter(page, furnished)
    await second.waitForFunction(() => window.furnitureXR.restored === 1)
    await select(second, -1, -3)
    expect(await second.evaluate(() => window.furnitureXR.visible())).toBe(false)
    await select(second, 1, -3)
    await check(second)
    await page.evaluate(() => window.anchorReview.revoke())
    await expect(second.getByText('This review has ended.')).toBeVisible()
    await second.waitForFunction(() => window.furnitureXR.ended && !window.furnitureXR.visible())
    const calls = await page.evaluate(() => window.anchorReview.calls)
    expect(calls.filter((x) => x === 'design-read').length).toBeGreaterThanOrEqual(4)
    expect(calls.every((x) => ['read', 'design-read', 'room-read'].includes(x))).toBe(true)
  })
}

test('floor points and guide spot survive a Memory reload after editing in the plan', async ({
  page,
  baseURL,
}) => {
  await memoryFixture(page, new URL(baseURL!).origin)
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Open kitchen' }).click()
  const editor = await popup
  const button = (name: string) => editor.getByRole('button', { name, exact: true })
  await button('Open in Scan').click()
  await button('What if').click()
  const panel = editor.locator('.sg-placement')
  await button('Clear placement').click()
  await button('Set floor points').click()
  const canvas = editor.locator('#viewer-canvas')
  const r = await canvas.boundingBox()
  if (!r) throw Error('Missing floor')
  const tap = async (x: number, z: number) => {
    const side = Math.min(r.width, r.height)
    await editor.mouse.click(r.x + r.width / 2 + x * side, r.y + r.height / 2 + z * side)
  }
  await tap(-0.19, -0.2)
  await tap(-0.19, -0.2)
  await expect(panel).toContainText('75 cm')
  await tap(0.19, -0.2)
  await tap(-0.04, 0.168)
  await panel.getByRole('button', { name: 'Set guide spot' }).click()
  await tap(0.19, 0.17)
  await expect(panel).toContainText('Move guide spot')
  await button('Save design').click()
  await expect(editor.locator('.sg-design')).toContainText('Saved in Memory · v2')
  await button('Clear placement').click()
  await expect(panel).toContainText('Set floor points')
  editor.once('dialog', (d) => d.accept())
  await button('Reload').click()
  await expect(panel).toContainText('Move guide spot')
  await expect(panel).toContainText('Replace floor points')
  expect(await page.evaluate(() => window.anchorReview.calls.filter((x) => x.endsWith('-save')))).toEqual([
    'design-save',
  ])
})
