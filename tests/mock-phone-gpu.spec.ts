import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { WALK_ACCOUNT_BOUNDARY_KEY } from '../src/shared/storage-keys.ts'
import { trainedFixture } from './support/trained-room.ts'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })
const receiver = 'https://private-gpu.test'
const secret = 'K'.repeat(43)
const code = receiver + '#' + secret

for (const width of [360, 1200]) {
  test('one confirmed camera track reaches a GPU, then the pairing reopens read-only at ' + width, async ({ page }) => {
    const fixture = trainedFixture()
    const sent: string[] = []
    const reads: string[] = []
    let hash = ''
    await page.setViewportSize({ width, height: 795 })
    await page.route(receiver + '/**', async route => {
      const request = route.request()
      const url = new URL(request.url())
      expect(url.search + url.hash).toBe('')
      const h = await request.allHeaders()
      expect(h['authorization']).toBe('Bearer ' + secret)
      expect(h['cookie']).toBeUndefined()
      expect(h['referer']).toBeUndefined()
      const headers = { 'Access-Control-Allow-Origin': '*' }
      if (request.method() === 'POST') {
        const bytes = request.postDataBuffer()!
        const archive = unzipSync(bytes)
        sent.push(...Object.keys(archive))
        hash = createHash('sha256').update(bytes).digest('hex')
        expect(h['x-scan-sha256']).toBe(hash)
        return route.fulfill({ headers, json: { state: 'ready', sha256: hash } })
      }
      reads.push(url.pathname)
      if (url.pathname.endsWith('.ply')) return route.fulfill({ headers, body: fixture.ply })
      if (url.pathname.endsWith('.json')) return route.fulfill({ headers, json: { ...fixture.report, wideView: {
        fieldDegrees: 90, minimumPhotos: 2, samples: 9216, supported: 3778, thinBands: ['top','left'],
      } } })
      return route.fulfill({ headers, json: hash ? { state: 'ready', sha256: hash } : { state: 'idle' } })
    })
    await page.goto('/room-proposal.html')
    await page.evaluate(async () => {
      const path = '/src/ui/gpu-room.ts'
      const { gpuButton } = await import(/* @vite-ignore */ path)
      const marker = document.createElement('meta')
      marker.name = 'scan-static-site'
      marker.content = '1'
      document.head.append(marker)
      const rows = Array.from({ length: 36 }, (_, i) => ({
        blob: new Blob([new Uint8Array([255,216,255,i,255,217])]), sessionId: 'qa', arRunId: 'walk',
        captureIndex: i, captureId: String(i), timestamp: 10 * i,
        checkpoint: { room: i < 18 ? 1 : 2, epoch: 0, scaleMode: 'native-metric', wholeHome: true },
        pose: { position: { x: i, y: 0, z: 0 }, rotation: {x:0, y:0, z:0, w:1} },
      }))
      const store = { localRoomPhotos: () => rows, standaloneRoom: async () => true, getCapture: (id: string) => rows[+id] }
      document.getElementById('trained-open')!.after(gpuButton(document, { store, id:'qa' }))
    })
    await page.getByRole('button', { name: 'Train on my GPU' }).click()
    const dialog = page.locator('.gpu-room')
    await dialog.locator('select').selectOption('1')
    await dialog.locator('input').fill(code)
    expect(await dialog.innerText()).toContain(receiver)
    expect(reads).toEqual([])
    expect(sent).toEqual([])
    await dialog.getByText('Send and train').click()
    await expect(dialog.getByText('Reset view')).toBeVisible({ timeout: 30000 })
    await expect(dialog).toContainText('top, left')
    await expect(dialog.locator('canvas')).toBeInViewport()
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(sent).toHaveLength(19)
    expect(sent.every(f => f.startsWith('walk-1/room-2-epoch-0/'))).toBe(true)
    expect(await page.evaluate(str => [localStorage, sessionStorage, location.href, document.body.innerHTML]
      .some(item => JSON.stringify(item).includes(str)), secret)).toBe(false)
    await dialog.getByText('Close', { exact: true }).click()
    await page.getByText('Open from my GPU').click()
    await dialog.locator('input').fill(code)
    await dialog.getByText('Connect and open').click()
    await expect(dialog.getByText('Reset view')).toBeVisible({ timeout: 30000 })
    expect(sent).toHaveLength(19)
    await page.evaluate(key => window.dispatchEvent(new StorageEvent('storage', { key })), WALK_ACCOUNT_BOUNDARY_KEY)
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('canvas')).toHaveCount(0)
  })
}
