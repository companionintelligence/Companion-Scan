import { test, expect } from '@playwright/test'
import type { DesignState } from '../src/viewer/guide/design.ts'

declare global {
  interface Window {
    designSpeech: string[]
    designXR: XRSession
    designTest: { actions: string[]; revoke(): void }
  }
}
test.use({ serviceWorkers: 'block', permissions: [] })

for (const profile of ['desktop', 'phone', 'xr', 'door-phone', 'door-desktop']) {
  test(
    'What if stays on the selected private plan · ' + profile,
    async ({ page: memory, baseURL, browserName }, info) => {
      test.skip(profile === 'xr' && browserName !== 'chromium', 'IWER requires Chromium')
      test.setTimeout(90000)
      const source = 'http://127.0.0.1:52681'
      await memory.route(source + '/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<button>Open</button>' }),
      )
      await memory.goto(source)
      await memory.evaluate(
        ({ scan, registered }) => {
          const id = (n: number) => String(n).repeat(32)
          const pair = {
            schema: 'companion.visits.v1',
            visits: [1, 2].map((n) => ({
              visitId: id(n),
              placeId: id(3),
              roomId: id(4),
              frameId: id(5),
              aligned: true,
              revision: 1,
              placeName: 'QA',
              roomName: 'Kitchen · upload times',
              observedAt: '2026-01-0' + n + 'T11:00:00.000Z',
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
            ...(registered ? { frameId: id(5) } : {}),
            outlines: [
              [
                [0, 0],
                [4, 0],
                [4, 4],
                [0, 4],
              ],
            ],
            walls: [[0, 0, 4, 0]],
            openings: [[1.55, 0, 2.45, 0]],
          }
          const state = { version: 1, turns: [], plans: [plan, plan] }
          const fresh = (): DesignState => ({
            scope: crypto.randomUUID(),
            version: 0,
            design: null,
            history: [],
          })
          const records = { a: fresh(), b: fresh() }
          let editor: Window | null = null
          let port: MessagePort
          window.designTest = { actions: [], revoke: () => port.postMessage('companion.review.close.v1') }
          document.querySelector('button')!.onclick = () => {
            editor = window.open(
              scan +
                '/editor?voiceReview=1&designReview=1&mockscene=room#spatial-review?from=' +
                encodeURIComponent(location.origin),
            )
          }
          window.onmessage = (e) => {
            if (e.origin !== scan || e.source !== editor || e.data !== 'companion.review.ready.v1' || port)
              return
            port = e.ports[0]
            port.onmessage = ({ data: q }) => {
              if (q.type !== 'companion.dialogue.request.v1') return
              window.designTest.actions.push(q.action)
              const row = records[q.record as 'a' | 'b']
              if (q.action === 'design-save' && q.version === row.version && q.scope === row.scope) {
                row.version++
                row.design = q.design
                row.history = row.design
                  ? [
                      ...row.history,
                      {
                        version: row.version,
                        name: row.design.layouts[row.design.selected].name,
                        decision: row.design.decision,
                        note: row.design.note,
                      },
                    ]
                  : []
              }
              port.postMessage({
                type: 'companion.dialogue.response.v1',
                id: q.id,
                state: q.action === 'read' ? state : row,
              })
            }
            port.postMessage({
              type: 'companion.review.open.v1',
              pair,
              dialogue: { guide: 'oscar', design: true },
            })
            setInterval(() => port.postMessage('companion.review.renew.v1'), 10000)
          }
        },
        { scan: new URL(baseURL!).origin, registered: profile.startsWith('door-') },
      )
      const popup = memory.waitForEvent('popup')
      await memory.getByRole('button').click()
      const editor = await popup,
        errors: string[] = []
      editor.on('pageerror', (e) => errors.push(e.message))
      editor.setDefaultTimeout(11500)
      if (profile.endsWith('phone')) await editor.setViewportSize({ width: 390, height: 844 })
      const btn = (name: string) => editor.getByRole('button', { name, exact: true })
      await expect(btn('Open in Scan')).toBeVisible()
      if (profile === 'xr') {
        await editor.evaluate(async () => {
          // Exercise the actual editor voice loop with deterministic device callbacks.
          // No audio recording, downloaded voices or external dictation.
          const phrases = [
            'Oscar, what is the gap?',
            'June, what if I close the dishwasher?',
            'Iris, what did I decide?',
            'stop listening',
          ]
          window.designSpeech = []
          Object.assign(window, {
            Capacitor: {
              Plugins: {
                ScanDictation: {
                  available: async () => ({ available: true }),
                  listen: async () => ({ text: phrases.shift() ?? 'stop listening' }),
                  cancel: async () => {},
                },
              },
            },
          })
          class LocalLine {
            constructor(public text: string) {}
          }
          Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: LocalLine })
          Object.defineProperty(window, 'speechSynthesis', {
            value: {
              addEventListener() {},
              cancel() {},
              getVoices: () => [{ name: 'Device', lang: 'en-US', localService: true, voiceURI: 'local' }],
              speak(line: SpeechSynthesisUtterance) {
                if (!line.text) return
                window.designSpeech.push(line.text)
                line.onstart?.(new Event('start') as SpeechSynthesisEvent)
                setTimeout(() => line.onend?.(new Event('end') as SpeechSynthesisEvent), 100)
              },
            },
          })
          const load = (path: string) => import(/* @vite-ignore */ path)
          await (await load('/src/test/webxr-emulation.ts')).installWebXREmulation()
          window.__iwerDevice!.position.set(0, 1.6, 0)
          const xr = navigator.xr!
          const request = xr.requestSession.bind(xr)
          xr.requestSession = async (mode, opts) => (window.designXR = await request(mode, opts))
        })
      }
      await btn('Open in Scan').click()
      await btn('What if').click()
      if (!profile.startsWith('door-')) {
        await expect(editor.locator('.sg-design')).toContainText('Independent floor plan')
        await expect(btn('Use reviewed position')).toHaveCount(0)
      }
      if (profile.startsWith('door-')) {
        const panel = editor.locator('.sg-design')
        await panel.getByLabel('Furniture or appliance').selectOption('chair')
        await panel.getByText('Start from a reviewed object').click()
        await btn('Use reviewed position').click()
        await expect(panel).toContainText('0 cm from reviewed position')
        for (const [name, value] of [
          ['Center X', '179'],
          ['Center Z', '58'],
          ['Width', '32'],
          ['Depth', '32'],
        ]) {
          await editor.getByLabel(name + ' (cm)', { exact: true }).fill(value)
        }
        await btn('Apply dimensions and note').click()
        await panel.getByText('Door swing · 0 reviewed').click()
        const door = panel.locator('details').filter({ hasText: 'Door swing' })
        await door.getByLabel('Opens toward').selectOption('right')
        await door.getByLabel('Hinge end').selectOption('start')
        await expect(door).toContainText('measure the clear height')
        await expect(door).not.toContainText('within dimensions')
        await door.getByLabel('Door height (cm)', { exact: true }).fill('200')
        await btn('Confirm doorway').click()
        await expect(panel.locator('.sg-design-alert')).toContainText('Door 1 meets chair 1 at 46.4°')
        await door.scrollIntoViewIfNeeded()
        await editor.screenshot({ path: info.outputPath(profile + '.png') })
        await btn('Replay').click()
        await expect(door).toContainText('Contact with chair 1')
        await btn('Save design').click()
        await expect(panel).toContainText('Saved in Memory · v1')
        await btn('Reload').click()
        await expect(panel).toContainText('Door swing · 1 reviewed')
        await btn('Find another position').click()
        await btn('Try this position').click()
        await expect(panel.locator('.sg-design-alert')).not.toContainText('meets chair')
        await panel.getByText('Material estimate').click()
        await panel.getByLabel('Pack (m²)').fill('2.4')
        await panel.getByLabel('I verified the scale and measurements').check()
        await btn('Estimate quantity').click()
        await expect(panel).toContainText('8 packs')
        expect(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
        expect(errors).toEqual([])
        return
      }
      await btn('Add item').click()
      await btn('Open panel').click()
      await editor.getByLabel('Aisle (cm)', { exact: true }).fill('100')
      await expect(btn('Save design')).toBeDisabled()
      await btn('Apply dimensions and note').click()
      const gap = editor.locator('.sg-design-alert')
      await expect(gap).toContainText('40 cm')
      await btn('Duplicate').click()
      await btn('Close panel').click()
      await expect(gap).toContainText('100 cm')
      await expect(editor.locator('.sg-design-compare')).toContainText('40 cm')
      await btn('Option 1').click()
      await btn('Mark preferred').click()
      await btn('Save design').click()
      await expect(editor.locator('.sg-design')).toContainText('Saved in Memory · v1')
      await btn('Record B').click()
      await expect(editor.locator('.sg-design-compare')).toContainText('0 items')
      await btn('Record A').click()
      await expect(gap).toContainText('40 cm')
      await expect(btn('Preferred · undo')).toBeVisible()
      for (const name of ['Oscar', 'June', 'Iris']) {
        await btn(name).click()
        const input = editor.getByRole('textbox', { name: 'Message your guide' })
        await input.fill('What is the gap with the dishwasher open?')
        await input.press('Enter')
        await expect(editor.locator('.sg-design-reply')).toContainText(name + ' · What if')
        await expect(editor.locator('.sg-design-reply')).toContainText('40 cm')
      }
      await btn('Reload').click()
      await expect(editor.locator('.sg-design-reply')).not.toContainText('40 cm')
      await expect(btn('Read design reply')).toHaveCount(0)
      await expect(gap).toContainText('40 cm')
      const actions = await memory.evaluate(() => window.designTest.actions)
      expect(actions.filter((a) => a === 'design-save')).toHaveLength(1)
      expect(actions).not.toContain('append')
      expect(await editor.locator('.sg-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
      if (profile === 'xr') {
        await btn('Voice chat').click()
        const permission = editor.getByRole('checkbox', {
          name: 'Keep design questions and replies in this tab',
        })
        await expect(permission).not.toBeChecked()
        await permission.check()
        await expect(btn('Start voice chat')).toBeEnabled()
        await expect(btn('Place in my room')).toBeEnabled()
        await editor.waitForFunction(() =>
          document.querySelector('.sg-head h2')?.textContent?.includes('Iris'),
        )
        await btn('Place in my room').click()
        await expect(editor.locator('#app')).toBeHidden()
        await expect(editor.locator('.sg-overlay')).toBeVisible()
        // Trigger the real in-scene control. The immersive canvas covers DOM buttons in IWER.
        await editor.evaluate(async () => {
          const load = (path: string) => import(/* @vite-ignore */ path)
          const { arKeys, guidePanelPlacement } = (await load(
            '/src/viewer/guide-ar-panel.ts',
          )) as typeof import('../src/viewer/guide-ar-panel.ts')
          const { panelPointToWorld } = (await load(
            '/src/ar/xr-panel-layout.ts',
          )) as typeof import('../src/ar/xr-panel-layout.ts')
          const control = window.__iwerDevice!.controllers.right!
          const placement = guidePanelPlacement(new XRRigidTransform({ x: 0, y: 1.6, z: 0 }))
          const key = arKeys.find((k) => k.action === 'talk')!
          const point = panelPointToWorld(key.x + key.w / 2, key.y + key.h / 2, placement)
          const tick = () =>
            new Promise<void>((resolve) => window.designXR.requestAnimationFrame(() => resolve()))
          control.position.set(point.x, point.y, -0.1)
          control.quaternion.set(0, 0, 0, 1)
          for (const level of [0, 1, 0]) {
            control.updateButtonValue('trigger', level)
            await tick()
            await tick()
            await tick()
          }
        })
        await expect
          .poll(() => editor.evaluate(() => window.designSpeech.join(' ')), { timeout: 15000 })
          .toMatch(/40 centimeters.*100 centimeters.*preferred/)
        expect(await memory.evaluate(() => window.designTest.actions)).not.toContain('append')
      }
      if (profile !== 'xr') {
        await btn('Voice chat').click()
        await editor.getByRole('checkbox', { name: 'Keep design questions and replies in this tab' }).check()
        await btn('Scan plan').click()
        await expect(
          editor.getByRole('checkbox', { name: 'Save each final transcript and reply in Memory' }),
        ).not.toBeChecked()
      }
      await memory.evaluate(() => window.designTest.revoke())
      await expect(editor.getByText('This review has ended.')).toBeVisible()
      await expect(editor.locator('.sg-design')).toHaveCount(0)
      expect(errors).toEqual([])
    },
  )
}
