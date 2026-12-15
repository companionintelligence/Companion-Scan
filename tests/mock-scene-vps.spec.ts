import { test, expect } from '@playwright/test'

test('WebXR photo pairs require a tap and an unchanged graph, scan and tracking epoch', async ({ page }) => {
  test.setTimeout(90000)
  await page.route('**/__vps_test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>VPS test</title>' }),
  )
  await page.goto('/__vps_test')
  const result = await page.evaluate(async () => {
    const moduleAt = (file: string) => import(file)
    const { CameraImageReader } = await moduleAt('/src/ar/webxr-camera-image.ts')
    const { createVpsAlignment }: typeof import('../src/viewer/scene-vps.ts') =
      await moduleAt('/src/viewer/scene-vps.ts')
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const placement = identity.slice()
    placement[12] = 2
    const renderer = { xr: { getCameraTexture: () => ({ sourceTexture: {} }) } }
    const view = {
      camera: { width: 64, height: 64 },
      projectionMatrix: identity,
      transform: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    }
    let tracked = true
    const frame = { getViewerPose: () => ({ views: [view], emulatedPosition: !tracked }) }
    let reads = 0,
      graph = 'v1',
      late = false,
      resume = () => {}
    const poses: (number | null)[] = []
    const calls: {
      frames: {
        timestampMs: number
        intrinsics: { width: number; height: number; fx: number; fy: number }
        image: { base64: string }
      }[]
    }[] = []
    CameraImageReader.prototype.read = () => {
      ++reads
      const pixels = new Uint8ClampedArray(64 * 64 * 4).fill(255)
      for (let i = 0; i < pixels.length; i += 4) pixels[i] = reads * 24
      return pixels
    }
    window.fetch = async (url, options) => {
      if (url === '/graph') return Response.json({ version: graph })
      if (url !== '/locate' || options?.cache !== 'no-store' || options.redirect !== 'error')
        throw Error('Unexpected transport')
      const query = JSON.parse(String(options.body))
      calls.push(query)
      if (late)
        await new Promise<void>((resolve) => {
          resume = resolve
        })
      return Response.json({
        outcome: 'accepted',
        frame: 'scan',
        scanId: 's1',
        requestId: query.requestId,
        trackingToScan: identity,
        provenance: {
          engine: 'rgbd-sift-pnp',
          epoch: query.epoch,
          scanToScene: placement,
          frames: query.frames.map((f: { timestampMs: number }) => ({ timestampMs: f.timestampMs })),
        },
      })
    }
    const locator = createVpsAlignment(
      renderer as never,
      {} as XRReferenceSpace,
      { url: '/locate', graphUrl: '/graph', scanId: 's1', version: 'v1', scanToScene: placement },
      () => {},
      (m) => poses.push(m?.elements[12] ?? null),
    )
    const send = async (t: number) => {
      locator.select()
      for (const dt of [0, 10, 830]) locator.frame(t + dt, frame as never)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    locator.frame(0, frame as never)
    const before = reads
    await send(1000)
    tracked = false
    locator.frame(1900, frame as never)
    tracked = true
    graph = 'v2'
    await send(2000)
    graph = 'v1'
    late = true
    await send(3000)
    locator.reset()
    resume()
    await new Promise((resolve) => setTimeout(resolve, 5))
    locator.dispose()
    return { before, reads, poses, calls }
  })
  expect(result.before).toBe(0)
  expect(result.reads).toBe(6)
  expect(result.calls).toHaveLength(3)
  // Exercise the real server validator without adding its Node-only worker imports to the browser project.
  const modulePath = new URL('../server/vps/position.ts', import.meta.url)
  const { queryProblem } = await import(modulePath.href)
  for (const query of result.calls) {
    expect(queryProblem(query, true)).toBeNull()
    const [first, second] = query.frames
    expect(second.timestampMs - first.timestampMs).toBe(830)
    expect(first.intrinsics).toMatchObject({ width: 64, height: 64, fx: 32, fy: 32 })
    expect(first.image.base64).not.toEqual(second.image.base64)
  }
  expect(result.poses.filter((value) => value !== null)).toEqual([-2])
  expect(result.poses.at(-1)).toBeNull()
})
