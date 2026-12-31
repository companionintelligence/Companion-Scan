/** Synthetic mapped room. Real Scan AR loop, IWER hit tests, persistent anchors and floor geometry. */
import { test, expect, type Page } from '@playwright/test'

type State = {
  frames: number
  error: string
  ended: boolean
  guides: number[]
  writes: number[][]
  handles: number
  restores: number
  captures: number
  meshes: number
  lost: number
  features: string[]
  visible: boolean
  tracked: boolean
  stop(): void
  move(x: number, z: number): void
  trigger(n: number): void
  aimDeviceButton(): void
  shift(): void
}
declare global {
  interface Window {
    guideAnchorTest: State
  }
}
type Mode = 'register' | 'restore' | 'other' | 'capture'

async function enter(page: Page, mode: Mode) {
  await page.goto('/test-room?mockscene=room')
  await page.evaluate(async (mode) => {
    const load = (path: string) => import(/* @vite-ignore */ '/src/' + path + '.ts')
    const { installWebXREmulation } = (await load(
      'test/webxr-emulation',
    )) as typeof import('../src/test/webxr-emulation.ts')
    await installWebXREmulation()
    // IWER flags all reference spaces as emulated, including the known test floor.
    // Report it as position-tracked, without changing any emulated pose or hit.
    const getPose = XRFrame.prototype.getPose
    XRFrame.prototype.getPose = function (space, base) {
      const pose = getPose.call(this, space, base)
      if (pose) Object.defineProperty(pose, 'emulatedPosition', { value: space === floor && !state.tracked })
      return pose
    }
    const { startGuideAR } = (await load('viewer/guide-ar')) as typeof import('../src/viewer/guide-ar.ts')
    const { createGuideActor } = (await load(
      'viewer/guide-actor',
    )) as typeof import('../src/viewer/guide-actor.ts')
    const { createPersistentAnchorStore } = (await load('ar/anchors')) as typeof import('../src/ar/anchors.ts')
    const { anchorKeys, guidePanelPlacement } = (await load(
      'viewer/guide-ar-panel',
    )) as typeof import('../src/viewer/guide-ar-panel.ts')
    const { panelPointToWorld } = (await load(
      'ar/xr-panel-layout',
    )) as typeof import('../src/ar/xr-panel-layout.ts')
    const anchorStore = createPersistentAnchorStore()
    const device = window.__iwerDevice!
    const controller = device.controllers.right!
    const actor = await createGuideActor(mode === 'register' ? 'oscar' : mode === 'other' ? 'june' : 'iris')
    device.position.set(0, 1.6, 0)
    controller.position.set(-0.44, 1.35, -0.1)
    controller.quaternion.set(0, 0, 0, 1)
    let session: XRSession
    let floor: XRReferenceSpace | undefined
    const state: State = (window.guideAnchorTest = {
      frames: 0,
      error: '',
      ended: false,
      visible: false,
      tracked: true,
      guides: [],
      writes: [],
      handles: 0,
      restores: 0,
      captures: 0,
      meshes: 0,
      lost: 0,
      features: [],
      stop() {
        void session.end()
      },
      shift() {
        floor!.dispatchEvent(new Event('reset'))
      },
      move(x, z) {
        // Aim down with the viewer. A fixed controller at world origin can
        // hit the recentered card instead of confirming a floor tap.
        controller.position.set(x - 0.22, 1.1, -0.1)
        device.position.set(x, 1.6, 0)
        const pitch = -Math.atan2(1.6, -z)
        device.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2))
        controller.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2))
      },
      aimDeviceButton() {
        const card = guidePanelPlacement(new XRRigidTransform({ x: 0, y: 1.6, z: 0 }))
        const key = anchorKeys.find((k) => k.action === 'forget')!
        const pt = panelPointToWorld(key.x + key.w / 2, key.y + key.h / 2, card)
        controller.position.set(pt.x, pt.y, -0.1)
        controller.quaternion.set(0, 0, 0, 1)
        device.position.set(0, 1.6, 0)
        device.quaternion.set(0, 0, 0, 1)
      },
      trigger(n) {
        controller.updateButtonValue('trigger', n)
      },
    })
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (mode, options) => {
      state.features = options?.optionalFeatures?.map(String) ?? []
      session = await request(mode, options)
      const get = session.requestReferenceSpace.bind(session)
      session.requestReferenceSpace = async (kind) => {
        const space = await get(kind)
        if (kind === 'local-floor') floor = space
        return space
      }
      const restore = session.restorePersistentAnchor!.bind(session)
      session.restorePersistentAnchor = async (id) => {
        state.restores++
        return restore(id)
      }
      return session
    }
    document.querySelector('button')!.onclick = () => {
      void startGuideAR({
        actor: actor.root,
        overlay: document.querySelector('#overlay')!,
        current: () => true,
        onReady() {},
        onEnd() {
          state.ended = true
          actor.dispose()
        },
        onTalk() {},
        onStop() {},
        status() {
          state.frames++
          state.handles = anchorStore.list().length
          state.visible = actor.root.visible
          state.guides = actor.root.position.toArray()
          return 'QA'
        },
        update(time, dt) {
          actor.update(time, dt, { listening: false, thinking: false })
        },
        room:
          mode === 'capture'
            ? undefined
            : {
                scope: 'https://memory.example/' + (mode === 'other' ? 'other' : 'owner'),
                marks: [
                  [0, 0],
                  [2, 0],
                  [0.5, 1.5],
                ],
                labels: ['Left', 'Right', 'Near'],
                position: mode === 'register' ? null : [0.8, 0.9],
                current: () => true,
                contains: ([x, z]) => x >= 0 && x <= 2 && z >= 0 && z <= 1.5,
                async save(p) {
                  state.writes.push(p)
                  return true
                },
              },
        capture:
          mode === 'capture'
            ? (frame, ref) => {
                if (ref !== floor) throw Error('Wrong space')
                state.captures++
                state.meshes = frame.detectedMeshes?.size ?? 0
                return 'Mapped surfaces'
              }
            : undefined,
        captureLost() {
          state.lost++
        },
      }).catch((e) => {
        state.error = String(e)
      })
    }
  }, mode)
  await page.getByRole('button', { name: 'Test room' }).click()
  await page.waitForFunction(() => window.guideAnchorTest.frames > 4 || window.guideAnchorTest.error)
  expect(await page.evaluate(() => window.guideAnchorTest.error)).toBe('')
}

async function select(page: Page, x: number | 'forget' | 'save', z = 0) {
  const wait = async () => {
    const frame = await page.evaluate(() => window.guideAnchorTest.frames)
    await page.waitForFunction((then) => window.guideAnchorTest.frames > then + 2, frame)
  }
  if (typeof x === 'string') await page.evaluate(() => window.guideAnchorTest.aimDeviceButton())
  else await page.evaluate(([x, z]) => window.guideAnchorTest.move(x, z), [x, z])
  await wait()
  await page.evaluate(() => window.guideAnchorTest.trigger(1))
  await wait()
  await page.evaluate(() => window.guideAnchorTest.trigger(0))
  await wait()
}
async function exit(page: Page) {
  await page.evaluate(() => window.guideAnchorTest.stop())
  await page.waitForFunction(() => window.guideAnchorTest.ended)
}
test.beforeEach(async ({ page }) => {
  await page.route('**/test-room?mockscene=room', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><button>Test room</button><div id="overlay"></div>',
    }),
  )
})
test('a new headset session checks its anchor and reuses Oscar’s Memory spot for Iris', async ({ page }) => {
  await enter(page, 'register')
  const features = await page.evaluate(() => window.guideAnchorTest.features)
  expect(features).toContain('anchors')
  expect(features).not.toContain('mesh-detection')
  await select(page, -1, -3)
  await select(page, 1, -3)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await select(page, -0.5, -1.5)
  await select(page, -0.2, -2.1)
  const first = await page.evaluate(() => window.guideAnchorTest)
  expect(first.visible).toBe(true)
  expect(first.handles).toBe(1)
  expect(first.writes).toHaveLength(1)
  expect(first.writes[0][0]).toBeCloseTo(0.8, 2)
  expect(first.writes[0][1]).toBeCloseTo(0.9, 2)
  await exit(page)

  await enter(page, 'restore')
  await page.waitForFunction(() => window.guideAnchorTest.restores === 1)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await select(page, -1, -3)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await select(page, 1, -3)
  const returned = await page.evaluate(() => window.guideAnchorTest)
  expect(returned.visible).toBe(true)
  expect(returned.writes).toHaveLength(0)
  expect(returned.guides[0]).toBeCloseTo(-0.2, 2)
  expect(returned.guides[2]).toBeCloseTo(-2.1, 2)
  await page.evaluate(() => window.guideAnchorTest.shift())
  await page.waitForFunction(() => !window.guideAnchorTest.visible)
  await select(page, -1, -3)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await select(page, 1, -3)
  await page.waitForFunction(() => window.guideAnchorTest.visible)
  expect(await page.evaluate(() => window.guideAnchorTest.writes)).toHaveLength(0)
  await exit(page)

  await enter(page, 'other')
  await select(page, -1, -3)
  await select(page, 1, -3)
  const other = await page.evaluate(() => window.guideAnchorTest)
  expect(other.visible).toBe(false)
  expect(other.restores).toBe(0)
  await select(page, -0.5, -1.5)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(true)
  await page.evaluate(() => {
    window.guideAnchorTest.tracked = false
  })
  await page.waitForFunction(() => !window.guideAnchorTest.visible)
  await select(page, -0.2, -2.1)
  expect(await page.evaluate(() => window.guideAnchorTest.writes)).toHaveLength(0)
  await exit(page)
})
test('only a separate capture requests scene geometry, uses local-floor and aborts on reset', async ({
  page,
}) => {
  await enter(page, 'capture')
  const capture = await page.evaluate(() => window.guideAnchorTest)
  expect(capture.features).toEqual(expect.arrayContaining(['mesh-detection', 'plane-detection']))
  expect(capture.features).not.toContain('anchors')
  expect(capture.captures).toBeGreaterThan(0)
  expect(capture.meshes).toBe(2)
  await select(page, -0.2, -2.1)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await page.evaluate(() => window.guideAnchorTest.shift())
  await page.waitForFunction(() => window.guideAnchorTest.ended)
  expect(await page.evaluate(() => window.guideAnchorTest.lost)).toBe(1)
})

test('forgetting headset anchors requires confirmation and retains the Memory spot', async ({ page }) => {
  await enter(page, 'register')
  await select(page, -1, -3)
  await select(page, 1, -3)
  await select(page, -0.5, -1.5)
  await select(page, -0.2, -2.1)
  await page.waitForFunction(() => window.guideAnchorTest.handles === 1)
  await exit(page)
  await enter(page, 'restore')
  await page.waitForFunction(() => window.guideAnchorTest.restores === 1)
  await select(page, 'forget')
  expect(await page.evaluate(() => window.guideAnchorTest.handles)).toBe(1)
  await select(page, 'forget')
  expect(await page.evaluate(() => window.guideAnchorTest.handles)).toBe(0)
  await select(page, -1, -3)
  await select(page, 1, -3)
  expect(await page.evaluate(() => window.guideAnchorTest.visible)).toBe(false)
  await select(page, -0.5, -1.5)
  await page.waitForFunction(() => window.guideAnchorTest.visible)
  // The same button now offers Save anchor. A new fit alone cannot undo Forget.
  expect(await page.evaluate(() => window.guideAnchorTest.handles)).toBe(0)
  await select(page, 'save')
  await page.waitForFunction(() => window.guideAnchorTest.handles === 1)
  const sibling = await page.context().newPage()
  await sibling.route('**/other-tab', (route) => route.fulfill({ contentType: 'text/html', body: '<p>Other tab</p>' }))
  await sibling.goto('/other-tab')
  await sibling.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const { createPersistentAnchorStore } = await load('/src/ar/anchors.ts')
    const store = createPersistentAnchorStore()
    if (!store.remove(store.list()[0].uuid)) throw Error('Failed to clear the test record')
  })
  await page.waitForFunction(() => !window.guideAnchorTest.visible && !window.guideAnchorTest.handles)
  await sibling.close()
  expect(await page.evaluate(() => window.guideAnchorTest.writes)).toHaveLength(0)
  await exit(page)
})
