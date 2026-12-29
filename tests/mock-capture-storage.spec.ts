import { test, expect } from '@playwright/test'

// Isolate the real store from the scanner's single-writer tab lock and camera startup.
test('a capture survives a reload, metadata updates, session adoption and erasure', async ({ page }) => {
  await page.route('**/storage-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>Storage</title>' }))
  await page.goto('/storage-fixture')
  const id = await page.evaluate(async () => {
    const path = '/src/scene/store.ts'
    const { DetectionStore } = await import(/* @vite-ignore */ path) as typeof import('../src/scene/store')
    const store = new DetectionStore()
    await store.open()
    const row = await store.putCapture({ captureIndex: 1, timestamp: 42, pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      blob: new Blob([new Uint8Array(16384).fill(77)], { type: 'image/jpeg' }) })
    if (!row || !await store.markCaptureFailed(row.captureId, 'offline')) throw Error('Missing capture')
    if (!await store.adoptServerSession('sess-1700000000000-test')) throw Error('Could not move frame')
    return row.captureId
  })
  await page.reload()
  const saved = await page.evaluate(async key => {
    const path = '/src/scene/store.ts'
    const { DetectionStore } = await import(/* @vite-ignore */ path) as typeof import('../src/scene/store')
    const store = new DetectionStore()
    await store.open()
    const row = store.getCapture(key)
    if (!row?.blob) return null
    const bytes = new Uint8Array(await row.blob.arrayBuffer())
    const proof = [row.sessionId, row.status, row.blob.type, bytes.length, bytes.every(b => b === 77)]
    await store.deleteSession(row.sessionId)
    return proof
  }, id)
  expect(saved).toEqual(['sess-1700000000000-test', 'failed', 'image/jpeg', 16384, true])
  await page.reload()
  expect(await page.evaluate(async () => {
    const path = '/src/scene/store.ts'
    const { DetectionStore } = await import(/* @vite-ignore */ path) as typeof import('../src/scene/store')
    const store = new DetectionStore()
    await store.open()
    return store.captures.size
  })).toBe(0)
})
