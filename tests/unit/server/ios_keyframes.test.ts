/**
 * What the iOS app adds to a keyframe's meta (src/capture/keyframes.ts): its measured lens, exposure and motion blur.
 * The keyframe write keeps them on the frame's keyframes.jsonl line, and the reconstruction inputs read the lens: the
 * training dataset's per-frame intrinsics and the camera prior COLMAP is given.
 */
import { assertEquals } from './assert.ts'
import { deriveSessionCameraPrior } from '../../../server/colmap/colmap_sessions.ts'
import { buildBrushDataset, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import { KEYFRAME_FILE_RE, writeKeyframe } from '../../../server/wp-a-keyframes.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** A JPEG header for a `width` x `height` baseline image, as far as the dataset builder reads it. */
function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00])
}

const META = {
  index: 0,
  timestamp: 12.5,
  pose: { position: { x: 0, y: 1.4, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  intrinsics: { fovYDeg: 67, aspect: 0.75, width: 960, height: 1280, sourceWidth: 1440, sourceHeight: 1920, fx: 965.5, fy: 966.5, cx: 481.25, cy: 638.75, perFrame: true },
  exposure: { durationS: 0.004, iso: 800, offsetEv: -0.2, locked: true, whiteBalanceLocked: true },
  motionBlurPx: 1.75,
}

test('the lens, exposure and motion blur of an iOS keyframe are kept on its line and read as its lens', async () => {
  const sessionDir = await makeTempDir()
  try {
    const outcome = await writeKeyframe(sessionDir, {
      name: 'kf-00000.jpg', bytes: jpegHeader(960, 1280), meta: META, maxBytes: 1_000_000, fileName: KEYFRAME_FILE_RE,
    })
    assertEquals(outcome, 'written')

    const [record] = await readKeyframes(sessionDir)
    assertEquals(record!.intrinsics, META.intrinsics)
    assertEquals(record!.exposure, META.exposure)
    assertEquals(record!.motionBlurPx, 1.75)

    const dataset = await buildBrushDataset({ sessionDir })
    const transforms = JSON.parse(await fs.readFile(dataset.transformsPath, 'utf8')) as { frames: Array<Record<string, number>> }
    const frame = transforms.frames[0]!
    assertEquals([frame['fl_x'], frame['fl_y'], frame['cx'], frame['cy']], [965.5, 966.5, 481.25, 638.75])

    const prior = deriveSessionCameraPrior('sess', [record!], { width: 960, height: 1280 })
    assertEquals(prior.params, [966.5, 481.25, 638.75, 0])
  } finally {
    await fs.rm(sessionDir, { recursive: true })
  }
})
