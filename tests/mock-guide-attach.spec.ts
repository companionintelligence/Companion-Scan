import { test, expect } from '@playwright/test'

test.use({ serviceWorkers: 'block', permissions: [] })

test('add two floor plans through the private review, then reopen on a new grant', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120000)
  const source = 'http://127.0.0.1:52761'
  await page.route(source + '/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<button>Open</button><output></output>' }),
  )
  await page.goto(source)
  await page.evaluate((scan) => {
    const id = (n: number) => String(n).repeat(32)
    const pair = {
      schema: 'companion.visits.v1',
      visits: [1, 2].map((n) => ({
        visitId: id(n),
        placeId: id(3),
        roomId: id(4),
        frameId: n === 1 ? id(5) : null,
        aligned: n === 1,
        revision: 1,
        placeName: 'Test',
        roomName: 'Kitchen',
        observedAt: '2026-01-0' + n + 'T11:00:00.000Z',
        objects: [],
      })),
    }
    let state: { version: number; turns: never[]; plans?: unknown } = { version: 7, turns: [] }
    let editor: Window | null = null
    document.querySelector('button')!.onclick = () => {
      editor = window.open(
        scan +
          '/viewer.html?voiceReview=1&designReview=1&roomReview=1#spatial-review?from=' +
          encodeURIComponent(location.origin),
      )
    }
    window.onmessage = (e) => {
      if (e.origin !== scan || e.source !== editor || e.data !== 'companion.review.ready.v1') return
      const port = e.ports[0]
      port.onmessage = ({ data }) => {
        if (data.type !== 'companion.dialogue.request.v1') return
        if (data.action === 'room-read' || data.action === 'design-read') {
          const empty = data.action === 'room-read' ? { room: null } : { design: null, history: [] }
          port.postMessage({
            type: 'companion.dialogue.response.v1',
            id: data.id,
            state: { version: 0, scope: crypto.randomUUID(), ...empty },
          })
          return
        }
        if (data.action === 'plans') {
          document.querySelector('output')!.textContent = JSON.stringify(data)
          if (data.version !== state.version) return
          state = { ...state, version: state.version + 1, plans: data.plans }
        }
        port.postMessage({ type: 'companion.dialogue.response.v1', id: data.id, state })
      }
      port.postMessage({
        type: 'companion.review.open.v1',
        pair,
        dialogue: { guide: 'oscar', design: true, room: true },
      })
    }
  }, new URL(baseURL!).origin)
  async function open() {
    const popup = page.waitForEvent('popup')
    await page.getByRole('button', { name: 'Open' }).click()
    const editor = await popup
    await editor.setViewportSize({ width: 375, height: 740 })
    await editor.getByRole('button', { name: 'Open in Scan' }).click()
    return editor
  }
  const editor = await open()
  await editor.getByRole('button', { name: 'Add floor plans' }).click()
  const sheet = editor.getByRole('dialog', { name: 'Add floor plans' })
  const confirm = sheet.getByRole('button', { name: 'Save both to Memory' })
  const file = (z: number) => ({
    name: 'private-floor.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        frameId: '9'.repeat(32),
        schemaVersion: 1,
        units: 'm',
        frame: 'scan',
        upAxis: 'y',
        rooms: [
          {
            polygon: [
              [0, z],
              [2, z],
              [2, -3],
              [0, -3],
            ],
          },
        ],
        walls: [{ x1: 0, y1: z, x2: 2, y2: z }],
        openings: [{ kind: 'door', x1: 1, y1: z, x2: 2, y2: z, widthM: 1 }],
        objects: [{ label: 'private' }],
      }),
    ),
  })
  const a = sheet.getByLabel('Floor plan for record A')
  await a.setInputFiles(file(900))
  await expect(sheet).toContainText('single-level')
  await a.setInputFiles(file(1))
  await expect(confirm).toBeDisabled()
  const b = sheet.getByLabel('Floor plan for record B')
  await b.setInputFiles(file(2))
  await expect(confirm).toBeEnabled()
  const matches = sheet.getByRole('checkbox')
  await expect(matches).toHaveCount(1)
  await expect(matches).not.toBeChecked()
  await matches.check()
  await a.setInputFiles(file(3))
  await expect(matches).not.toBeChecked()
  await matches.check()
  await expect(page.locator('output')).toBeEmpty()
  expect(await sheet.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await editor.screenshot({ path: info.outputPath('plan-attach-phone.png') })
  await confirm.click()
  await expect(editor.getByRole('heading', { name: 'Floor plans saved' })).toBeVisible()
  const receipt = JSON.parse((await page.locator('output').textContent())!)
  expect(receipt.version).toBe(7)
  expect(JSON.stringify(receipt)).not.toContain('private')
  expect(receipt.plans[0].frameId).toBe('5'.repeat(32))
  expect(receipt.plans[1]).not.toHaveProperty('frameId')
  expect(receipt.plans[0].walls).toEqual([[0, -3, 2, -3]])
  expect(receipt.plans[1].openings).toEqual([[1, -2, 2, -2]])
  const reopened = await open()
  await expect(reopened.getByRole('button', { name: 'What if' })).toBeVisible()
  await reopened.getByRole('button', { name: 'Replace floor plans' }).click()
  const replace = reopened.getByRole('dialog', { name: 'Replace floor plans' })
  const submit = replace.getByRole('button', { name: 'Replace in Memory' })
  const agreed = replace.getByLabel('Replace the changed plans', { exact: false })
  await expect(submit).toBeDisabled()
  await agreed.check()
  await replace.getByLabel('Floor plan for record B').setInputFiles(file(4))
  await expect(agreed).not.toBeChecked()
  await expect(submit).toBeDisabled()
  await agreed.check()
  await submit.click()
  await expect(reopened.getByRole('heading', { name: 'Floor plans saved' })).toBeVisible()
  const updated = JSON.parse((await page.locator('output').textContent())!)
  expect(updated.version).toBe(8)
  expect(updated.plans[0]).toEqual(receipt.plans[0])
  expect(updated.plans[1].walls).toEqual([[0, -4, 2, -4]])
})
