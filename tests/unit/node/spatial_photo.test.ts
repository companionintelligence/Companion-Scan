import test from 'node:test'
import assert from 'node:assert/strict'
import { framePixels } from '../../../src/viewer/spatial-photo.ts'

test('export only the loaded pixels, fitting long edges into 2560px', async () => {
  let rendered: unknown[] = []
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (...args: unknown[]) => { rendered = args } }),
    toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(['pixels'], { type })),
  }
  const image = {
    naturalWidth: 1920, naturalHeight: 3840, complete: true, src: 'https://scan.example/private?key=secret',
    ownerDocument: { createElement: () => canvas },
  } as unknown as HTMLImageElement
  const file = await framePixels(image)
  assert.deepEqual(rendered, [image, 0, 0, 1280, 2560])
  assert.equal(file.type, 'image/png')
  assert.equal(await file.text(), 'pixels')
})

test('never copies an unloaded frame', () => {
  assert.throws(() => framePixels({complete: false} as HTMLImageElement), /Photo not ready/)
})
