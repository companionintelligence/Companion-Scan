/** A synthetic Memory design, the real editor and a persistent IWER headset.
 * Inspect rendered world coordinates independently of the fitting functions. */
import { expect, test, type Page } from '@playwright/test'
import type { Scene } from 'three'
import { newDesign, newItem, type DesignState } from '../src/viewer/guide/design.ts'

test.use({ serviceWorkers: 'block', permissions: [] })

declare global {
  interface Window {
    anchorReview: { calls: string[]; revoke(): void }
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

async function memoryFixture(page: Page, scan: string) {
  const memory = 'http://127.0.0.1:52681'
  await page.route(memory + '/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<button>Open kitchen</button>' }),
  )
  await page.goto(memory)
  const design = newDesign()
  design.layouts[0].items.push({ ...newItem('dishwasher', [1.15, 1.08]), rotation: 90, open: true })
  const saved: DesignState = {
    scope: crypto.randomUUID(),
    version: 1,
    design: {
      ...design,
      registration: {
        marks: [
          [0, 0],
          [2, 0],
          [0.5, 1.5],
        ],
        position: [0.25, 0.6],
      },
    },
    history: [{ name: design.layouts[0].name, decision: 'draft', note: '', version: 1 }],
  }
  await page.evaluate(
    ({ scan, saved }) => {
      const id = (n: number) => String(n).repeat(32)
      const pair = {
        schema: 'companion.visits.v1',
        visits: [1, 2].map((n) => ({
          visitId: id(n),
          placeId: id(3),
          roomId: id(4),
          frameId: id(5),
          revision: 1,
          aligned: true,
          placeName: 'Test',
          roomName: 'Kitchen',
          observedAt: '2026-02-0' + n + 'T12:00:00.000Z',
          objects: [
            {
              objectId: id(6),
              label: 'Shelf',
              confirmed: true,
              positionM: [n, 1, 0],
              accuracyM: 0.05,
              earth: null,
              evidenceId: null,
            },
          ],
        })),
      }
      const plan = {
        outlines: [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
          ],
        ],
        walls: [[0, 0, 4, 0]],
        openings: [],
      }
      const room = { version: 0, room: null, scope: crypto.randomUUID() }
      let editor: Window | null
      let port: MessagePort
      let count = 0
      window.anchorReview = { calls: [], revoke: () => port.postMessage('companion.review.close.v1') }
      document.querySelector('button')!.onclick = () => {
        editor = window.open(
          scan +
            '/editor?voiceReview=1&roomReview=1&designReview=1&mockscene=room#spatial-review?from=' +
            encodeURIComponent(location.origin),
        )
      }
      window.onmessage = (e) => {
        if (e.origin !== scan || e.source !== editor || e.data !== 'companion.review.ready.v1') return
        port = e.ports[0]
        port.onmessage = ({ data }) => {
          if (data.type !== 'companion.dialogue.request.v1') return
          window.anchorReview.calls.push(data.action)
          if (
            data.action === 'design-save' &&
            data.record === 'a' &&
            data.scope === saved.scope &&
            data.version === saved.version
          ) {
            saved.design = data.design
            saved.version++
            saved.history.push({ ...saved.history[0], version: saved.version })
          }
          const state =
            data.action === 'read'
              ? { version: 0, plans: [plan, plan], turns: [] }
              : data.action === 'room-read'
                ? room
                : ['design-read', 'design-save'].includes(data.action) && data.record === 'a'
                  ? saved
                  : null
          port.postMessage({ type: 'companion.dialogue.response.v1', id: data.id, state })
        }
        port.postMessage({
          type: 'companion.review.open.v1',
          pair,
          dialogue: { guide: count++ ? 'iris' : 'oscar', room: true, design: true },
        })
      }
      setInterval(() => port?.postMessage('companion.review.renew.v1'), 5000)
    },
    { scan, saved },
  )
}

async function enter(memory: Page) {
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

test('What if checks real floor points before showing a saved layout to Oscar and returning Iris', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'WebXR emulation uses Chromium')
  test.setTimeout(90000)
  await memoryFixture(page, new URL(baseURL!).origin)
  const first = await enter(page)
  await select(first, -1, -3)
  await select(first, 1, -3)
  expect(await first.evaluate(() => window.furnitureXR.visible())).toBe(false)
  await select(first, -0.5, -1.5)
  await verifyLayout(first)
  await first.waitForFunction(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    return (await load('/src/ar/anchors.ts')).createPersistentAnchorStore().list().length === 1
  })
  await first.evaluate(() => window.furnitureXR.floor!.dispatchEvent(new Event('reset')))
  await first.waitForFunction(() => !window.furnitureXR.visible())
  await first.evaluate(() => window.furnitureXR.frame.end())
  await first.close()
  const second = await enter(page)
  await second.waitForFunction(() => window.furnitureXR.restored === 1)
  await select(second, -1, -3)
  expect(await second.evaluate(() => window.furnitureXR.visible())).toBe(false)
  await select(second, 1, -3)
  await verifyLayout(second)
  await page.evaluate(() => window.anchorReview.revoke())
  await expect(second.getByText('This review has ended.')).toBeVisible()
  await second.waitForFunction(() => window.furnitureXR.ended && !window.furnitureXR.visible())
  const calls = await page.evaluate(() => window.anchorReview.calls)
  expect(calls.filter((x) => x === 'design-read').length).toBeGreaterThanOrEqual(4)
  expect(calls.every((x) => ['read', 'design-read', 'room-read'].includes(x))).toBe(true)
})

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
