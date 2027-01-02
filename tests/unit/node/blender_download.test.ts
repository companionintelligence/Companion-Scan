import assert from 'node:assert/strict'
import { test } from 'node:test'
import { showBlenderDownload } from '../../../src/viewer/blender-download.ts'

test('Blender control is opt-in, cancels late selections and downloads only a successful ZIP', async (t) => {
  const button = { hidden: true, disabled: false, onclick: null as (() => Promise<void>) | null }
  const message = { textContent: '' }
  const downloads: string[] = []
  const doc = {
    getElementById: () => message,
    querySelector: () => button,
    createElement: () => ({
      download: '',
      click() {
        downloads.push(this.download)
      },
    }),
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  t.after(() => {
    showBlenderDownload(null, null)
    Reflect.deleteProperty(globalThis, 'document')
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let firstRequest: AbortSignal | undefined,
    nextStatus = 409
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.cache, 'no-store')
    if (url.endsWith('first/blender-status')) {
      firstRequest = init.signal!
      return Response.json({ enabled: true })
    }
    if (url.endsWith('/blender-status')) return Response.json({ enabled: url.includes('ready') })
    assert.equal(url, '/worlds/a%20place/scans/ready/blender.zip')
    assert.equal(init.method, 'POST')
    assert.equal(init.body, '{}')
    if (nextStatus === 409) return Response.json({ error: 'changed' }, { status: 409 })
    return new Response('bytes', { headers: { 'Content-Type': nextStatus === 202 ? 'text/html' : 'application/zip' } })
  })
  function settle() {
    return new Promise<void>((resolve) => setImmediate(resolve))
  }
  showBlenderDownload('a place', 'first')
  showBlenderDownload('a place', 'disabled')
  await settle()
  assert.ok(firstRequest?.aborted)
  assert.equal(button.hidden, true)
  showBlenderDownload('a place', 'ready')
  await settle()
  assert.equal(button.hidden, false)
  await button.onclick!()
  assert.match(message.textContent, /changed/)
  nextStatus = 202
  await button.onclick!()
  assert.match(message.textContent, /sign-in/)
  assert.equal(downloads.length, 0)
  nextStatus = 200
  await button.onclick!()
  assert.deepEqual(downloads, ['scan-blender.zip'])
  t.mock.timers.tick(60000)
  showBlenderDownload(null, null)
  assert.ok(button.hidden)
  assert.equal(button.onclick, null)
  assert.equal(message.textContent, '')
})
