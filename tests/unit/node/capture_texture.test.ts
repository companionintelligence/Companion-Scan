import test from 'node:test'
import assert from 'node:assert/strict'
import { isFrameUnusable, NoServerPhotoLines, ScanQualityMonitor } from '../../../src/capture/quality-monitor.ts'
import { photoDetail, photoSignal } from '../../../src/capture/photo-detail.ts'

// One synthetic room with strong window contrast. Tiles are in display order on the 4 × 3 detail map.
function room(overrides: Record<number, number> = {}) {
  return Uint8Array.from({ length: 128 * 96 }, (_, i) => {
    const x = i % 128, y = Math.floor(i / 128)
    return overrides[Math.floor(x / 32) + 4 * Math.floor(y / 32)] ?? (((x >> 2) + (y >> 2)) % 2 ? 208 : 60)
  })
}

const view = { pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, epoch: 0 }

test('a clipped tile takes priority over a smooth wall and keeps its location on the detail map', () => {
  const map = photoDetail({ view, luma: room({ 0: 134, 7: 255 }) })
  assert.equal(map.tiles[0], 'soft')
  assert.equal(map.tiles[7], 'glare')
  assert.match(map.advice, /Middle right.*reduce glare/)
  assert.equal(map.pairs, 0)
})

test('three textured tiles are required and a clipped half frame cannot earn coverage', () => {
  const textured = (count: number) => room(Object.fromEntries(Array.from({ length: 12 - count }, (_, i) => [i, 145])))
  assert.equal(photoDetail({ view, luma: textured(2) }).useful, false)
  assert.equal(photoDetail({ view, luma: textured(3) }).useful, true)

  // Five solid window tiles, the remaining highlights spread across the room.
  const clipped = room({ 0: 255, 1: 255, 2: 255, 3: 255, 4: 255 })
  for (const y of [32, 64]) {
    const x = y === 32 ? 32 : 0
    const h = y === 32 ? 4 : 5
    for (let j = y; j < y + h; j++) clipped.fill(255, j * 128 + x, j * 128 + 128)
  }
  assert.equal(clipped.filter(v => v > 244).length, clipped.length / 2)
  const signal = photoSignal(clipped)
  assert.equal(signal.tiles.filter(t => t === 'glare').length, 5)
  assert.equal(signal.overexposed, true)
  clipped[0] = 244
  assert.equal(photoSignal(clipped).overexposed, false)
})

test('retention uses local texture and clipping, never global contrast alone', async (t) => {
  const monitor = new ScanQualityMonitor()
  const lines = new NoServerPhotoLines()
  let pixels = room()
  let closed = 0
  let failWidth = 0
  const host = globalThis as unknown as Record<string, unknown>
  for (const key of ['OffscreenCanvas', 'createImageBitmap']) {
    const saved = Object.getOwnPropertyDescriptor(host, key)
    t.after(() => { if (saved) Object.defineProperty(host, key, saved); else delete host[key] })
  }
  host.createImageBitmap = async () => ({ close: () => closed++ })
  host.OffscreenCanvas = class {
    getContext() {
      return {
        drawImage() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          if (failWidth === w) throw new Error('canvas lost')
          const data = new Uint8ClampedArray(4 * w * h)
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const j = 4 * (y * w + x)
            data.fill(pixels[Math.floor(y * 96 / h) * 128 + Math.floor(x * 128 / w)], j, j + 3)
            data[j + 3] = 255
          }
          return { data }
        },
      }
    }
  }
  async function capture(image: Uint8Array) {
    pixels = image
    return monitor.analyseFrame(new Blob(['camera']))
  }

  const clear = await capture(room())
  assert.ok(clear.luminanceStddev > 0.17 && clear.meanLuminance > 0.3, 'reproduces the false reflection')
  assert.equal(isFrameUnusable(clear), false)
  assert.match(lines.line(clear, true)!, /kept/)
  const window = await capture(room({ 7: 255 }))
  assert.equal(isFrameUnusable(window), false)
  assert.match(lines.line(window, true)!, /kept/)
  assert.equal(monitor.counts.reflectiveWarnings, 0)

  const blown = await capture(room({ 0: 251, 1: 251, 2: 251, 3: 251, 4: 251, 5: 251 }))
  assert.equal(isFrameUnusable(blown), true)
  assert.match(lines.line(blown, true)!, /angle/i)
  assert.equal(monitor.counts.reflectiveWarnings, 1)
  const edge = room()
  for (let i = 0; i < 6; i++) {
    for (let y = 0; y < 10; y++) {
      const start = Math.floor(i / 4) * 4096 + (i % 4) * 32 + 128 * y
      edge.fill(255, start, start + 32)
    }
  }
  assert.equal(isFrameUnusable(await capture(edge)), false)
  for (let i = 0; i < 6; i++) {
    const start = Math.floor(i / 4) * 4096 + (i % 4) * 32 + 128 * 10
    edge.fill(255, start, start + 32)
  }
  assert.equal(isFrameUnusable(await capture(edge)), true, 'six glare tiles, even with less than half the frame clipped')

  const dark = room().map(x => x / 4)
  assert.equal(isFrameUnusable(await capture(dark)), true)
  assert.equal(isFrameUnusable(await capture(room().fill(200))), true)
  const soft = await capture(room().map((_, i) => 70 + i % 128))
  assert.equal(isFrameUnusable(soft), true)
  assert.equal(soft.uniformFrame, false)
  assert.match(lines.line(soft, false)!, /detail/)
  assert.equal(lines.line(soft, false), null)
  failWidth = 128
  assert.equal(isFrameUnusable(await capture(dark)), true, 'a failed detail sample must preserve a known dark verdict')
  assert.equal(isFrameUnusable(await capture(room())), false)
  failWidth = 64
  assert.equal(isFrameUnusable(await capture(room())), false, 'unknown quality keeps the photo')
  assert.equal(closed, monitor.counts.totalFrames)
})
