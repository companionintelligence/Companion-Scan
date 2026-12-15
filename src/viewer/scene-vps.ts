/// <reference path="../ar/webxr-camera-access.d.ts" />
/** Owner-initiated WebXR registration. Never uses an unrelated webcam stream or persists query images. */
import { Matrix4, type WebGLRenderer } from 'three'
import { CameraImageReader } from '../ar/webxr-camera-image.ts'
import { intrinsicsFromProjection, intrinsicsProblem } from '../ar/fiducial/tag-pose.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { sceneToTracking } from '../world/scene-vps-pose.ts'

export interface SceneVpsConfig {
  scanId: string
  version: string
  url: string
  graphUrl: string
  scanToScene: number[]
}

function photograph(time: number, view: XRView, reader: CameraImageReader, renderer: WebGLRenderer) {
  const camera = view.camera
  if (!camera || !(camera.width > 0 && camera.height > 0) || camera.width * camera.height > 16000000)
    throw new Error('No tracked camera')
  const xr = renderer.xr as unknown as {
    getCameraTexture(camera: XRCamera): { sourceTexture: WebGLTexture | null } | undefined
  }
  const texture = xr.getCameraTexture(camera)?.sourceTexture
  if (!texture) throw new Error('Camera texture unavailable')
  const rgba = reader.read(texture, camera.width, camera.height)
  const raw = document.createElement('canvas')
  raw.width = camera.width
  raw.height = camera.height
  const ctx = raw.getContext('2d')
  if (!ctx) throw new Error('No image buffer')
  const image = ctx.createImageData(raw.width, raw.height)
  image.data.set(rgba)
  ctx.putImageData(image, 0, 0)
  const size = Math.min(1, 1280 / Math.max(camera.width, camera.height))
  const scaled = document.createElement('canvas')
  scaled.width = Math.round(raw.width * size)
  scaled.height = Math.round(raw.height * size)
  const scaledContext = scaled.getContext('2d')
  if (!scaledContext) throw new Error('No image buffer')
  scaledContext.drawImage(raw, 0, 0, scaled.width, scaled.height)
  const lens = intrinsicsFromProjection(view.projectionMatrix, scaled)
  if (intrinsicsProblem(lens)) throw new Error('Invalid camera intrinsics')
  const jpeg = scaled.toDataURL('image/jpeg', 0.9)
  const prefix = 'data:image/jpeg;base64,'
  if (!jpeg.startsWith(prefix)) throw new Error('JPEG unavailable')
  const { position: p, orientation: q } = view.transform
  return {
    timestampMs: Math.round(time),
    devicePose: { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } },
    intrinsics: { model: 'PINHOLE', ...lens },
    image: { mimeType: 'image/jpeg', base64: jpeg.slice(prefix.length) },
  }
}

type Photo = ReturnType<typeof photograph>
export function createVpsAlignment(
  renderer: WebGLRenderer,
  reference: XRReferenceSpace,
  config: SceneVpsConfig,
  say: (title: string, detail: string) => void,
  show: (matrix: Matrix4 | null) => void,
) {
  const reader = new CameraImageReader(renderer)
  let epoch = 0
  let sampling = false
  let ended = false
  let aligned = false
  let first: Photo | undefined
  let active: AbortController | undefined

  function reset() {
    if (ended) return
    epoch++
    sampling = aligned = false
    first = undefined
    active?.abort()
    active = undefined
    show(null)
    say('Face the scanned area', 'Tap to send two views to Scan')
  }

  async function locate(frames: Photo[]) {
    const controller = (active = new AbortController())
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(65000)])
    const requestId = crypto.randomUUID()
    const request = { ...config, epoch, requestId, timestamps: frames.map((f) => f.timestampMs) }
    say('Matching views…', 'Tap to cancel')
    try {
      const response = await fetch(config.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        signal,
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ requestId, epoch, frames }),
      })
      if (active !== controller) return
      if (!response.ok) {
        const why =
          response.status === 401 || response.status === 403
            ? 'Open the owner link'
            : response.status === 404
              ? 'Enable RGB-D on Scan'
              : 'Check scan depth and try again'
        say('VPS unavailable', why)
        return
      }
      const matrix = sceneToTracking(await response.json(), request)
      if (active !== controller) return
      if (!matrix) {
        say('No verified match', 'Tap to retry from a clearer view')
        return
      }
      // Recheck the live graph after inference. The room may have been edited while the request was running.
      const live = await fetch(config.graphUrl, {
        signal,
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      })
      if (!live.ok) throw new Error('Cannot verify scene')
      const current = await live.json()
      if (active !== controller || signal.aborted || ended || epoch !== request.epoch) return
      if (current.version !== config.version) {
        say('Scene changed', 'Exit AR and refresh the Place')
        return
      }
      aligned = true
      show(new Matrix4().fromArray(matrix))
      say('Matched to scan', 'Tap to realign')
    } catch {
      if (active === controller) say('Could not verify pose', 'Check connection and tap to retry')
    } finally {
      if (active === controller) active = undefined
    }
  }

  reset()
  return {
    select() {
      if (ended) return
      if (sampling || active || aligned) {
        reset()
        return
      }
      sampling = true
      say('Keep both views in the room', 'Shift sideways slowly')
    },
    frame(time: number, frame: XRFrame) {
      if (ended || (!sampling && !active && !aligned)) return
      try {
        const pose = frame.getViewerPose(reference)
        if (!pose || pose.emulatedPosition || !pose.views.length) {
          reset()
          say('Tracking lost', 'Tap when tracking returns')
          return
        }
        if (!sampling || (first && time - first.timestampMs < 800)) return
        if (first && time - first.timestampMs > 5000) {
          reset()
          return
        }
        const next = photograph(time, pose.views[0]!, reader, renderer)
        if (!first) {
          first = next
          return
        }
        const pair = [first, next]
        sampling = false
        first = undefined
        void locate(pair)
      } catch {
        reset()
        say('Tracked image unavailable', 'Check camera access or use landmarks')
      }
    },
    reset,
    dispose() {
      if (ended) return
      ended = true
      active?.abort()
      active = undefined
      first = undefined
      reader.dispose()
    },
  }
}
