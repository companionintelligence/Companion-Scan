import type * as THREE from 'three'
import { framePosed } from '../shared/frame-projection.ts'
import { freePicture, pictureUrl } from '../shared/server-picture.ts'
import { apiUrl, apiCredentials } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import type { FrameObservation } from '../world/types.ts'
import {
  createReviewRenderer,
  offsetPoint,
  recoveredPose,
  reviewFrames,
  type ReviewObject,
  type CaptureMaterial,
} from './photo-review-render.ts'
import { openPhotoReview } from './photo-review-panel.ts'
import type { PhotoReport } from './photo-review-types.ts'

interface Review {
  scanId: string
  slug: string
  title: string
  root: THREE.Object3D
  meshes: THREE.Object3D[]
  material: CaptureMaterial
  objects: ReviewObject[]
  selected: FrameObservation
  frames: readonly FrameObservation[]
  current: () => boolean
  stage?: (item: ReviewObject, position: THREE.Vector3) => void
}

async function requestReview(
  opts: Review,
  frames: FrameObservation[],
  signal: AbortSignal,
): Promise<PhotoReport> {
  if (!frames.length)
    throw Error('This photo needs camera information and at least one posed frame from the same walk.')
  const renderer = createReviewRenderer(opts.root, opts.meshes, opts.objects, opts.material)
  const views: ReturnType<typeof renderer.capture>[] = []
  try {
    for (const f of frames) {
      signal.throwIfAborted()
      if (!opts.current()) throw Error('The scan changed. Reopen the photo.')
      const url = await pictureUrl(f.rgbUrl, '', signal)
      try {
        if (!url) throw Error('The source photo could not be read. Reopen the scan.')
        const image = new Image()
        image.src = url
        await image.decode()
        signal.throwIfAborted()
        views.push(renderer.capture(f, image, f.poseSource === 'device'))
      } catch (error) {
        if (f === frames[0] || signal.aborted) throw error
        // Missing neighbours need not prevent verification of the selected image.
      } finally {
        freePicture(url)
      }
    }
  } finally {
    renderer.dispose()
  }
  if (!opts.current()) throw Error('The scan changed. Reopen the photo.')
  const url =
    '/worlds/' + encodeURIComponent(opts.slug) + '/scans/' + encodeURIComponent(opts.scanId) + '/photo-review'
  const response = await fetch(apiUrl(url), {
    method: 'POST',
    body: JSON.stringify({ views }),
    signal,
    redirect: 'error',
    cache: 'no-store',
    credentials: apiCredentials(),
    headers: { ...noQueueHeaders(), 'Content-Type': 'application/json' },
  })
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status))
      throw Error('Sign in as the scan owner to compare these photos.')
    if (response.status === 409) throw Error('The scan changed. Reopen it and try again.')
    if (response.status === 503 || response.status === 504)
      throw Error('The camera worker is busy or unavailable. Check server setup and try again.')
    throw Error('Could not compare these views. Try a different photo.')
  }
  const report: PhotoReport = await response.json()
  if (report.views.length !== views.length || report.views.some((v, i) => v.frame !== views[i].frame))
    throw Error('The review does not match this scan.')
  report.scanId = opts.scanId
  report.views.forEach((v, i) => {
    const frame = frames.find((f) => f.frameId === v.frame)!
    const seed = frame === frames[0] && !framePosed(opts.selected) ? frames[1] : frame
    if (seed) v.recovered = recoveredPose(seed, v.camera, views[i].lens)
  })
  if (!framePosed(opts.selected) && report.views[0].camera.mode !== 'unresolved') {
    report.views[0].camera.reason += ' Relative to the nearest posed frame. Original tracking is unchanged.'
  }
  return report
}

export function reviewPhotos(opts: Review) {
  const frames = reviewFrames(opts.selected, opts.frames)
  const anchors = new Map(
    opts.objects.map((o) => [o.id, o.node.getWorldPosition(opts.root.position.clone())]),
  )
  let report: PhotoReport | undefined
  openPhotoReview({
    title: opts.title,
    current: opts.current,
    run: async (signal) => (report = await requestReview(opts, frames, signal)),
    apply: opts.stage
      ? async (issue, dx, dy) => {
          const obj = opts.objects.find((o) => o.id === issue.targetId)
          const original = opts.frames.find((f) => f.frameId === issue.frame)
          const camera = report?.views.find((v) => v.frame === issue.frame)?.camera
          if (
            !obj ||
            !original ||
            !framePosed(original) ||
            !camera ||
            issue.kind !== 'alignment' ||
            !opts.current() ||
            !obj.node.getWorldPosition(opts.root.position.clone()).equals(anchors.get(obj.id)!)
          )
            throw Error('This move needs the original tag and a tracked photo. Reopen the scan.')
          const point = opts.root.worldToLocal(anchors.get(obj.id)!.clone())
          const proposal = offsetPoint(original, camera, point, dx, dy)
          if (!proposal)
            throw Error(
              'Use a smaller nonzero offset. A draft move is limited to one metre and a quarter of the photo.',
            )
          opts.stage!(obj, opts.root.localToWorld(proposal))
          return 'Move staged at the tag’s current depth. Close photo review and check the move in 3D before saving or cancelling.'
        }
      : undefined,
  })
}
