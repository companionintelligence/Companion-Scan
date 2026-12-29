import { expect, test } from '@playwright/test'
import { roomFile } from './support/guide-room.ts'
import type { RoomState } from '../src/viewer/guide/roomStorage.ts'

declare global {
  interface Window {
    roomTest: { a: RoomState; b: RoomState; writes: number }
  }
}
test.use({ serviceWorkers: 'block', permissions: [] })
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 320, height: 568 },
  { width: 734, height: 343 },
  { width: 568, height: 320 },
])
  test(
    'restore saved geometry and guide in a new review at ' + viewport.width + ' × ' + viewport.height,
    async ({ page: memory, baseURL }) => {
      const errors: string[] = []
      const source = 'http://127.0.0.1:52681'
      await memory.route(source + '/**', (r) =>
        r.fulfill({ contentType: 'text/html', body: '<button>Review</button>' }),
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
            placeName: 'QA home',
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
              [4, 3],
              [0, 3],
            ],
          ],
          walls: [[0, 0, 4, 0]],
          openings: [],
        }
        const fresh = () => ({ scope: crypto.randomUUID(), version: 0, room: null })
        const stored = (window.roomTest = { a: fresh(), b: fresh(), writes: 0 } as Window['roomTest'])
        let editor: Window | null = null
        document.querySelector('button')!.onclick = () => {
          editor = window.open(
            scan + '/editor?voiceReview=1&roomReview=1#spatial-review?from=' + encodeURIComponent(location.origin),
          )
        }
        window.onmessage = (event) => {
          if (event.origin !== scan || event.source !== editor || event.data !== 'companion.review.ready.v1')
            return
          const port = event.ports[0]
          port.onmessage = ({ data }) => {
            if (data.type !== 'companion.dialogue.request.v1') return
            const selected = stored[data.record as 'a' | 'b']
            if (data.action === 'room-save' && data.version === selected.version) {
              stored.writes++
              selected.version++
              selected.room = data.room
            }
            port.postMessage({
              type: 'companion.dialogue.response.v1',
              id: data.id,
              state: data.action === 'read' ? { turns: [], version: 1, plans: [plan, plan] } : selected,
            })
          }
          port.postMessage({
            type: 'companion.review.open.v1',
            pair,
            dialogue: { guide: 'iris', room: true },
            selection: { record: 'a', objectId: id(6) },
          })
          setInterval(() => port.postMessage('companion.review.renew.v1'), 10000)
        }
      }, new URL(baseURL!).origin)
      async function open() {
        const popup = memory.waitForEvent('popup')
        await memory.getByRole('button').click()
        const p = await popup
        await p.setViewportSize(viewport)
        p.on('pageerror', (e) => errors.push(e.message))
        await p.getByRole('button', { name: 'Open in Scan' }).click()
        await p.getByText('Room & anchors', { exact: true }).click()
        await expect(p.getByText('Open room GLB', { exact: true })).toBeVisible()
        return p
      }
      const editor = await open()
      const button = (name: string) => editor.getByRole('button', { name, exact: true })
      const file = editor.locator('input[type=file]')
      await file.setInputFiles({ name: 'bad.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('bad') })
      await expect(editor.getByText(/Cannot use this model/)).toBeVisible()
      await file.setInputFiles({
        name: 'room.glb',
        mimeType: 'model/gltf-binary',
        buffer: Buffer.from(await roomFile()),
      })
      await expect(button('3D room')).toHaveAttribute('aria-pressed', 'true')
      await expect(button('Record B')).toBeDisabled()
      expect(await memory.evaluate(() => window.roomTest.writes)).toBe(0)
      await button('Save to Memory').click()
      await button('Mark floor').click()
      await expect(button('Fit room')).toBeHidden()
      await expect(editor.locator('#viewer-canvas')).toBeInViewport({ ratio: 0.95 })
      const rect = (await editor.locator('#viewer-canvas').boundingBox())!
      const l = Math.min(rect.width, rect.height)
      for (const [x, z] of [
        [-0.19, -0.2],
        [0.16, -0.11],
        [-0.16, 0.23],
        [0.08, 0.09],
      ]) {
        await editor.mouse.click(rect.x + rect.width * 0.5 + x * l, rect.y + rect.height * 0.5 + z * l)
      }
      await button('Save to Memory').click({ timeout: 6000 })
      await expect(editor.getByText(/Guide spot saved/)).toBeVisible()
      const state = await memory.evaluate(() => window.roomTest)
      expect(state.writes).toBe(2)
      expect(state.a.room?.mesh?.origin).toBe('import')
      expect(state.a.room?.marks).toHaveLength(3)
      expect(state.a.room?.position).toHaveLength(2)
      expect(JSON.stringify(state)).not.toContain('private marker')
      await button('Record B').click()
      await expect(button('3D room')).toBeHidden()
      await expect(editor.getByText(/Visit B .*No saved 3D model/)).toBeVisible()
      await button('End review').click()
      await editor.close()
      const again = await open()
      await expect(again.getByRole('button', { name: '3D room' })).toHaveAttribute('aria-pressed', 'true')
      await expect(again.getByRole('button', { name: 'Move saved guide' })).toBeVisible()
      for (const name of ['Oscar', 'June', 'Iris']) {
        await again.getByRole('button', { name, exact: true }).click()
        await expect(again.getByText(/Guide spot saved/)).toBeVisible()
      }
      for (const name of ['Face guide', 'Fit room']) {
        await again.locator('.sg-work').evaluate((work) => {
          work.scrollTop = 90
        })
        await again.getByRole('button', { name, exact: true }).click()
        await expect(again.locator('.sg-work')).toHaveJSProperty('scrollTop', 0)
        await expect(again.locator('#viewer-canvas')).toBeInViewport({ ratio: 0.95 })
      }
      expect(await memory.evaluate(() => window.roomTest)).toEqual(state)
      await again.getByText('How to align the room').click()
      again.once('dialog', (d) => d.accept())
      await again.getByRole('button', { name: 'Clear saved room' }).click()
      await expect(again.getByText(/Visit A .*No saved 3D model/)).toBeVisible()
      expect(await memory.evaluate(() => window.roomTest.a)).toEqual({ ...state.a, room: null, version: 3 })
      expect(await memory.evaluate(() => window.roomTest.b)).toEqual(state.b)
      expect(errors).toEqual([])
      await again.close()
    },
  )
