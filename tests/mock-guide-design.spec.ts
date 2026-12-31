import { test, expect } from '@playwright/test'
import type { DesignState } from '../src/viewer/guide/design.ts'

declare global {
  interface Window {
    designTest: { actions: string[]; revoke(): void }
  }
}
test.use({ serviceWorkers: 'block', permissions: [] })

for (const profile of ['desktop', 'phone', 'xr']) {
  test(
    'What if stays on the selected private plan · ' + profile,
    async ({ page: memory, baseURL, browserName }) => {
      test.skip(profile === 'xr' && browserName !== 'chromium', 'IWER requires Chromium')
      test.setTimeout(90000)
      const source = 'http://127.0.0.1:52681'
      await memory.route(source + '/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<button>Open</button>' }),
      )
      await memory.goto(source)
      await memory.evaluate((scan) => {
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
      }, new URL(baseURL!).origin)
      const popup = memory.waitForEvent('popup')
      await memory.getByRole('button').click()
      const editor = await popup,
        errors: string[] = []
      editor.on('pageerror', (e) => errors.push(e.message))
      if (profile === 'phone') await editor.setViewportSize({ width: 390, height: 844 })
      const btn = (name: string) => editor.getByRole('button', { name, exact: true })
      await expect(btn('Open in Scan')).toBeVisible()
      if (profile === 'xr') {
        await editor.evaluate(async () => {
          const load = (path: string) => import(/* @vite-ignore */ path)
          await (await load('/src/test/webxr-emulation.ts')).installWebXREmulation()
          window.__iwerDevice!.position.set(0, 1.6, 0)
        })
      }
      await btn('Open in Scan').click()
      await btn('What if').click()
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
        await expect(btn('Place in my room')).toBeEnabled()
        await editor.waitForFunction(() =>
          document.querySelector('.sg-head h2')?.textContent?.includes('Iris'),
        )
        await btn('Place in my room').click()
        await expect(editor.locator('#app')).toBeHidden()
        await expect(editor.locator('.sg-overlay')).toBeVisible()
      }
      await memory.evaluate(() => window.designTest.revoke())
      await expect(editor.getByText('This review has ended.')).toBeVisible()
      await expect(editor.locator('.sg-design')).toHaveCount(0)
      expect(errors).toEqual([])
    },
  )
}
