/** Only a loopback Memory test window. No household, credentials or live server. */
import type { Page } from '@playwright/test'
import { newDesign, newItem, type DesignState } from '../../src/viewer/guide/design.ts'

declare global {
  interface Window {
    anchorReview: { calls: string[]; revoke(): void }
  }
}

export async function memoryFixture(page: Page, scan: string, furnished = false) {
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
  if (furnished && saved.design) {
    const kitchen = saved.design
    kitchen.aisle = 1.1
    kitchen.layouts[0].name = 'Island layout'
    kitchen.layouts[0].items = [
      { ...newItem('dishwasher', [1.55, 0.45]), open: true },
      newItem('counter', [2.55, 0.45]),
      newItem('fridge', [0.64, 0.52]),
      newItem('island', [1.9, 2.3]),
      newItem('chair', [1.45, 3.17]),
      newItem('chair', [2.32, 3.17]),
    ]
    kitchen.registration = {
      marks: [
        [0.1, 3.85],
        [3.9, 3.85],
        [3.9, 0.75],
      ],
      position: [0.48, 1.82],
    }
    saved.history[0].name = kitchen.layouts[0].name
  }
  await page.evaluate(
    ({ scan, saved, furnished }) => {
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
        walls: furnished
          ? [
              [0, 0, 4, 0],
              [0, 0, 0, 4],
              [4, 0, 4, 1.45],
            ]
          : [[0, 0, 4, 0]],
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
    { scan, saved, furnished },
  )
}
