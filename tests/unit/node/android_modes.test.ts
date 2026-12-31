import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ANDROID_SCAN_MODE_KEY, SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'
import { detectHere, nativeDetection } from '../../../src/inference/android.ts'
import { PhotoRecognition } from '../../../src/capture/photo-recognition.ts'

test('Android routing is pinned to this page, preserves pairing and fails closed on corrupt preferences', async () => {
  const server = 'https://scan.example.org'
  const values = new Map([[SCAN_SERVER_KEY, server]])
  let reloads = 0
  const shell = { isNativePlatform: () => true, getPlatform: () => 'android' }
  const stubs = {
    Capacitor: shell,
    location: { protocol: 'https:', hostname: 'localhost', port: '', reload: () => { reloads++ } },
    localStorage: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) },
  }
  const old = Object.getOwnPropertyDescriptors(globalThis)
  try {
    for (const [key, value] of Object.entries(stubs)) Object.defineProperty(globalThis, key, { configurable: true, value })
    for (const pref of ['local','hybrid','server','corrupt']) {
      values.set(ANDROID_SCAN_MODE_KEY, pref)
      const api = await import('../../../src/shared/api-base.ts?test=' + pref)
      const mode = pref === 'corrupt' ? 'local' : pref
      assert.equal(api.androidMode(), mode)
      assert.equal(nativeDetection(api.androidMode()), mode !== 'server')
      assert.equal(api.appHasNoServer(), mode === 'local')
      assert.equal(api.apiBase(), mode === 'local' ? '' : server)
      assert.equal(api.saveAndroidMode(mode === 'local' ? 'server' : 'local'), true)
      assert.equal(api.androidMode(), mode)
      assert.equal(api.savedServerAddress(), server)
    }
    assert.equal(reloads, 4)
    await assert.rejects(detectHere(new Blob(['frame']), true), /unavailable/)
    Object.assign(shell, { Plugins: { ScanLocal: { detect: async ({jpeg, name}: {jpeg: string, name: boolean}) => {
      assert.equal(atob(jpeg), 'frame'.repeat(12000))
      return { detections: [{ label: 'cup', description: '' }], suggestion: name ? 'mug' : undefined }
    } } } })
    const blob = new Blob(['frame'.repeat(12000)])
    const [det] = await detectHere(blob, true)
    assert.equal(det.label, 'cup')
    assert.equal(det.description, 'Local suggestion · mug')
    assert.equal((await detectHere(blob, false))[0].description, '')
    // What the plugin says of a photo it cannot read, a detector it cannot load, and one still at work.
    for (const reason of ['On-device detection unavailable', 'Detector unavailable for this device', 'Photo too large or detector busy']) {
      Object.assign(shell, { Plugins: { ScanLocal: { detect: async () => { throw new Error(reason) } } } })
      await assert.rejects(detectHere(blob, true), { name: 'LocalDetectionError', message: reason })
    }
    Object.assign(shell, { Plugins: {} })
    await assert.rejects(detectHere(blob, true), { name: 'LocalDetectionError' })
  } finally {
    for (const key of Object.keys(stubs)) {
      if (old[key]) Object.defineProperty(globalThis, key, old[key])
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('NanoDet uses one inference slot even if the server allows concurrency', async () => {
  const queue = new PhotoRecognition()
  queue.serverSlots = 4
  let running = 0
  await Promise.all([1,2,3].map(i => queue.run('nanodet', async () => {
    assert.equal(++running, 1)
    await new Promise(resolve => setTimeout(resolve, 1))
    --running
    return i
  }, async value => { assert.equal(value, i) })))
})
