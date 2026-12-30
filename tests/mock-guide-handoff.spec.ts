import { expect, test } from '@playwright/test'
import type { Scene } from 'three'
import type { Turn } from '../src/viewer/guide/guideDialogue.ts'

declare global {
  interface Window {
    reviewTest: { requests: number; guide?: string; revoke(): void }
    reviewScenes: Scene[]
    reviewAREnded?: boolean
  }
}

test.use({ serviceWorkers: 'block', permissions: [] })

test('a scoped Memory handoff reaches the Scan editor, places June and ends AR on revocation', async ({
  page: memory,
  baseURL,
}) => {
  const errors: string[] = []
  const source = 'http://127.0.0.1:52681'
  await memory.route(source + '/**', route => route.fulfill({ contentType: 'text/html', body: '<button>Review</button>' }))
  await memory.goto(source)
  // A second origin serves a synthetic pair over the actual, single-use MessagePort.
  await memory.evaluate(scan => {
    const id = (n: number) => String(n).repeat(32)
    const pair = {
      schema: 'companion.visits.v1',
      visits: [1, 2].map(n => ({
        visitId: id(n), placeId: id(3), roomId: id(4), frameId: id(5), aligned: true, revision: 1,
        placeName: 'QA home', roomName: 'Kitchen · upload times', observedAt: '2026-01-0' + n + 'T11:00:00.000Z',
        objects: [{ objectId: id(6), label: 'Shelf', confirmed: true, positionM: [n, 1, 0],
          accuracyM: 0.05, earth: null, evidenceId: null }],
      })),
    }
    const plan = { outlines: [[[0, 0], [4, 0], [4, 3], [0, 3]]], walls: [[0, 0, 4, 0]], openings: [] }
    const state = { version: 1, turns: [] as Turn[], plans: [plan, plan] }
    let editor: Window | null = null
    let port: MessagePort
    window.reviewTest = { requests: 0, revoke: () => port.postMessage('companion.review.close.v1') }
    document.querySelector('button')!.onclick = () => {
      editor = window.open(scan + '/editor?voiceReview=1&mockscene=room#spatial-review?from=' + encodeURIComponent(location.origin))
    }
    window.onmessage = event => {
      if (event.origin !== scan || event.source !== editor || event.data !== 'companion.review.ready.v1' || port) return
      port = event.ports[0]
      port.onmessage = ({ data }) => {
        if (data.type !== 'companion.dialogue.request.v1') return
        window.reviewTest.requests++
        if (data.action === 'append' && data.version === state.version) {
          window.reviewTest.guide = data.turn.guide
          state.turns.push(data.turn)
          state.version++
        }
        port.postMessage({ type: 'companion.dialogue.response.v1', id: data.id, state })
      }
      port.postMessage({ type: 'companion.review.open.v1', pair, dialogue: { guide: 'june' },
        selection: { objectId: id(6), record: 'a' } })
      setInterval(() => port.postMessage('companion.review.renew.v1'), 10000)
    }
  }, new URL(baseURL!).origin)

  const popup = memory.waitForEvent('popup')
  await memory.getByRole('button').click()
  const editor = await popup
  editor.on('pageerror', error => errors.push(error.message))
  const open = editor.getByRole('button', { name: 'Open in Scan' })
  await expect(open).toBeVisible()
  expect(await memory.evaluate(() => window.reviewTest.requests)).toBe(0)

  // Observe the actual scene through Three's devtools events. There is no test-only API in the editor.
  await editor.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const { installWebXREmulation } = await load('/src/test/webxr-emulation.ts')
    await installWebXREmulation()
    const device = window.__iwerDevice!
    device.position.set(0, 1.6, 0)
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (mode, init) => {
      const session = await request(mode, init)
      if (mode === 'immersive-ar') session.addEventListener('end', () => { window.reviewAREnded = true })
      return session
    }
    const tools = new EventTarget()
    window.reviewScenes = []
    Object.assign(window, { __THREE_DEVTOOLS__: tools })
    tools.addEventListener('observe', event => {
      const item = (event as CustomEvent<Scene>).detail
      if (item.isScene) window.reviewScenes.push(item)
    })
  })
  await open.click()
  await expect(editor.getByText('Talk with June')).toBeVisible()
  await editor.getByRole('button', { name: 'Record B' }).click()
  await editor.getByRole('button', { name: 'Scan plan' }).click()
  await expect(editor.locator('.sg-time')).toContainText('Uploaded')
  const input = editor.getByRole('textbox', { name: 'Message your guide' })
  await input.fill('What changed?')
  await input.press('Enter')
  await expect(editor.getByRole('log')).toContainText('Upload times')
  await expect.poll(() => memory.evaluate(() => window.reviewTest.guide)).toBe('june')
  await editor.waitForFunction(() => !!window.reviewScenes[0]?.getObjectByName('Bip01_Head'))
  await editor.getByRole('button', { name: 'Place in my room' }).click()
  await expect(editor.locator('#app')).toBeHidden()
  await editor.waitForFunction(() => !!window.reviewScenes[1]?.getObjectByName('Bip01_Head'))
  await editor.evaluate(() => {
    const device = window.__iwerDevice!
    device.controllers.right!.position.set(-0.44, 1.39, -0.1)
    device.controllers.right!.quaternion.set(0, 0, 0, 1)
    device.quaternion.set(Math.sin(-0.305), 0, 0, Math.cos(-0.305))
  })
  await editor.waitForFunction(() => window.reviewScenes[1].children.some(o =>
    o.visible && (o as import('three').Mesh).geometry?.type === 'RingGeometry'))
  await editor.evaluate(() => window.__iwerDevice!.controllers.right!.updateButtonValue('trigger', 1))
  await editor.waitForFunction(() => window.reviewScenes[1].children.some(o =>
    o.visible && o.position.z < -1 && !!o.getObjectByName('Bip01_Head')))
  await editor.evaluate(() => window.__iwerDevice!.controllers.right!.updateButtonValue('trigger', 0))
  await memory.evaluate(() => window.reviewTest.revoke())
  await editor.waitForFunction(() => window.reviewAREnded)
  await expect(editor.getByText('This review has ended.')).toBeVisible()
  await expect(editor.locator('.sg-overlay')).toHaveCount(0)
  await expect.poll(() => editor.evaluate(() => window.reviewScenes.some(s => !!s.getObjectByName('Bip01_Head')))).toBe(false)
  expect(errors).toEqual([])
})
