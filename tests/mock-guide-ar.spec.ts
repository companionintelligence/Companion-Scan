/** Quest 3 IWER with Scan's floor-only synthetic environment, real GLBs and synthetic speech timing. */
import { expect, test, type Page } from '@playwright/test'

interface ARTest {
  frames: number
  updates: number
  talks: number
  stops: number
  ended: number
  blend: string
  restored: boolean
  mouth: number
  failure: string
  position: number[]
  aim(key: string): void
  look(radians: number, x: number): void
  trigger(level: number): void
  revoke(): void
  dispose(): void
}

declare global {
  interface Window { guideARTest: ARTest }
}

async function step(page: Page) {
  const n = await page.evaluate(() => window.guideARTest.frames)
  await page.waitForFunction(at => window.guideARTest.ended || window.guideARTest.frames >= at + 3, n)
}

async function select(page: Page, key: string) {
  await page.evaluate(k => window.guideARTest.aim(k), key)
  await step(page)
  await page.evaluate(() => window.guideARTest.trigger(1))
  await step(page)
  await page.evaluate(() => window.guideARTest.trigger(0))
  await step(page)
}

for (const guide of ['oscar', 'june', 'iris'] as const) {
  test(guide + ' places in passthrough, speaks, moves and returns to the editor', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/test-guide-ar?mockscene=room', route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><button>Enter AR</button><div id="overlay"></div>',
    }))
    await page.goto('/test-guide-ar?mockscene=room')
    await page.evaluate(async name => {
      const load = (path: string) => import(/* @vite-ignore */ '/src/' + path + '.ts')
      const { installWebXREmulation } = await load('test/webxr-emulation') as typeof import('../src/test/webxr-emulation.ts')
      await installWebXREmulation()
      const { createGuideActor } = await load('viewer/guide-actor') as typeof import('../src/viewer/guide-actor.ts')
      const { startGuideAR } = await load('viewer/guide-ar') as typeof import('../src/viewer/guide-ar.ts')
      const { arKeys, guidePanelPlacement } = await load('viewer/guide-ar-panel') as typeof import('../src/viewer/guide-ar-panel.ts')
      const { panelPointToWorld } = await load('ar/xr-panel-layout') as typeof import('../src/ar/xr-panel-layout.ts')
      const device = window.__iwerDevice!
      const controller = device.controllers.right!
      device.position.set(0, 1.6, 0)
      const actor = await createGuideActor(name)
      const initial = actor.root.position.clone()
      let current = true
      let speaking = false
      const audio = { speech: 'A paper plate', rate: 1, duration: 1.5, energy: () => 1, position: () => 0.1 }
      const viewer = new XRRigidTransform({ x: 0, y: 1.6, z: 0 })
      const placement = guidePanelPlacement(viewer)
      const state: ARTest = {
        frames: 0, updates: 0, talks: 0, stops: 0, ended: 0, restored: false,
        blend: '', mouth: 0, failure: '', position: [],
        aim(action) {
          const key = arKeys.find(k => k.action === action)
          const point = key ? panelPointToWorld(key.x + key.w / 2, key.y + key.h / 2, placement) : { x: -0.44, y: 1.4 }
          controller.position.set(point.x, point.y, -0.1)
          controller.quaternion.set(0, 0, 0, 1)
        },
        look(angle, x) {
          device.position.set(x, 1.6, 0)
          device.quaternion.set(Math.sin(angle / 2), 0, 0, Math.cos(angle / 2))
        },
        trigger(level) { controller.updateButtonValue('trigger', level) },
        revoke() { current = false },
        dispose() { actor.dispose() },
      }
      window.guideARTest = state
      document.querySelector('button')!.onclick = () => {
        void startGuideAR({
          actor: actor.root, overlay: document.querySelector('#overlay')!, current: () => current,
          onReady(session) { state.blend = session.environmentBlendMode },
          status() { state.frames++; return speaking ? 'Speaking…' : 'Ready' },
          onTalk() { state.talks++; speaking = true },
          onStop() { state.stops++; speaking = false },
          onEnd() {
            state.ended++
            state.restored = !actor.root.parent && initial.equals(actor.root.position)
          },
          update(time, dt) {
            state.updates++
            actor.update(time, dt, { listening: false, thinking: false, audio: speaking ? audio : undefined })
            state.position = actor.root.position.toArray()
            actor.root.traverse(node => {
              const mesh = node as import('three').Mesh
              const index = mesh.morphTargetDictionary?.AA_VI_10_aa
              if (index !== undefined) state.mouth = mesh.morphTargetInfluences![index]
            })
          },
        }).catch(e => { state.failure = String(e) })
      }
    }, guide)
    await page.getByRole('button', { name: 'Enter AR' }).click()
    await page.waitForFunction(() => window.guideARTest.frames >= 3 || window.guideARTest.failure)
    expect(await page.evaluate(() => window.guideARTest.failure)).toBe('')
    expect(await page.evaluate(() => window.guideARTest.blend)).toBe('alpha-blend')
    await page.evaluate(() => window.guideARTest.look(-0.61, 0))
    await select(page, 'place')
    const pos = await page.evaluate(() => window.guideARTest.position)
    expect(pos[1]).toBeCloseTo(-1.6, 2) // local reference is at the viewer, the floor is below it
    expect(pos[2]).toBeLessThan(-1)
    await page.evaluate(() => window.guideARTest.look(0, 0))
    await select(page, 'talk')
    expect(await page.evaluate(() => window.guideARTest.mouth)).toBeGreaterThan(0)
    await select(page, 'stop')
    expect(await page.evaluate(() => window.guideARTest.mouth)).toBe(0)
    await select(page, 'move')
    await page.evaluate(() => window.guideARTest.look(-0.79, 0.35))
    await select(page, 'place')
    expect(await page.evaluate(() => window.guideARTest.position[0])).toBeCloseTo(0.35, 2)
    if (guide === 'iris') await page.evaluate(() => window.guideARTest.revoke())
    else await select(page, 'exit')
    await page.waitForFunction(() => window.guideARTest.ended === 1)
    expect(await page.evaluate(() => window.guideARTest.restored)).toBe(true)
    await page.evaluate(() => window.guideARTest.dispose())
    expect(errors).toEqual([])
  })
}
