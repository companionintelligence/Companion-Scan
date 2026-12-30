/** Exercise frame-local Scene API access with Scan's synthetic Quest room, including session disposal. */
import { expect, test } from '@playwright/test'
import { roomFile } from './support/guide-room.ts'

test('headset maps measured surfaces with no media and discards captures on tracking loss', async ({ page }) => {
  await page.route('**/test-room-capture?mockscene=room', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas></canvas>' }),
  )
  await page.goto('/test-room-capture?mockscene=room')
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ '/src/' + path + '.ts')
    const { installWebXREmulation } = (await load(
      'test/webxr-emulation',
    )) as typeof import('../src/test/webxr-emulation.ts')
    await installWebXREmulation()
    const { createCapture, meshQuality, floorAt } = (await load(
      'viewer/guide/reconstruction',
    )) as typeof import('../src/viewer/guide/reconstruction.ts')
    const session = await navigator.xr!.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor', 'mesh-detection', 'plane-detection'],
    })
    const gl = document.querySelector('canvas')!.getContext('webgl2')!
    await gl.makeXRCompatible()
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) })
    const floor = await session.requestReferenceSpace('local-floor')
    const valid = createCapture(),
      discarded = createCapture()
    try {
      const status = await new Promise<string>((resolve, reject) => {
        let count = 0
        const onFrame: XRFrameRequestCallback = (_, frame) => {
          const current = valid.frame(frame, floor)
          discarded.frame(frame, floor)
          if (current.includes('2 meshes')) resolve(current)
          else if (++count > 120) reject(Error(current))
          else session.requestAnimationFrame(onFrame)
        }
        session.requestAnimationFrame(onFrame)
      })
      discarded.lost()
      let reason = ''
      try {
        discarded.finish()
      } catch (error) {
        reason = String(error)
      }
      const mesh = valid.finish()
      return {
        status,
        reason,
        origin: mesh.origin,
        source: mesh.source,
        keys: Object.keys(mesh).sort(),
        floor: floorAt(mesh, 0, -1),
        outside: floorAt(mesh, 3, 0),
        quality: meshQuality(mesh),
      }
    } finally {
      await session.end()
    }
  })
  expect(result.status).toContain('6 planes')
  expect(result.reason).toContain('Tracking changed')
  expect(result.keys).toEqual(['indices', 'origin', 'source', 'xyz'])
  expect(result.origin).toBe('headset')
  expect(result.source).toBe('mesh')
  expect(result.floor).toBe(true)
  expect(result.outside).toBe(false)
  expect(result.quality).toMatchObject({ triangles: 36, heightM: 2.6 })
})

test('worker imports a dense local Build room GLB within the Memory budget', async ({ page }) => {
  await page.route('**/guide-room-input', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><input type="file">' }),
  )
  await page.goto('/guide-room-input')
  await page
    .locator('input')
    .setInputFiles({
      name: 'test.glb',
      mimeType: 'model/gltf-binary',
      buffer: Buffer.from(await roomFile({}, {}, false, true)),
    })
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ '/src/' + path + '.ts')
    const { importRoomAsync, meshQuality } = (await load(
      'viewer/guide/reconstruction',
    )) as typeof import('../src/viewer/guide/reconstruction.ts')
    const bytes = await document.querySelector('input')!.files![0].arrayBuffer()
    const room = await importRoomAsync(bytes)
    return {
      detached: bytes.byteLength === 0,
      source: room.source,
      origin: room.origin,
      quality: meshQuality(room),
    }
  })
  expect(result).toMatchObject({ detached: true, source: 'mesh', origin: 'import', quality: { heightM: 2.6 } })
  expect(result.quality.vertices).toBeLessThanOrEqual(20000)
  expect(result.quality.triangles).toBeLessThanOrEqual(30000)
})

test('an offline editor without the worker still opens a small local room', async ({ page }) => {
  await page.route('**/guide-room-offline', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><input type="file">' }),
  )
  await page.route('**/reconstruction.worker.ts*', (route) => route.abort())
  await page.goto('/guide-room-offline')
  await page
    .locator('input')
    .setInputFiles({ name: 'test.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(await roomFile()) })
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ '/src/' + path + '.ts')
    const { importRoomAsync, meshQuality } = (await load(
      'viewer/guide/reconstruction',
    )) as typeof import('../src/viewer/guide/reconstruction.ts')
    const bytes = await document.querySelector('input')!.files![0].arrayBuffer()
    const room = await importRoomAsync(bytes)
    return { detached: bytes.byteLength === 0, quality: meshQuality(room) }
  })
  expect(result).toMatchObject({ detached: false, quality: { triangles: 36, heightM: 2.6 } })
})
