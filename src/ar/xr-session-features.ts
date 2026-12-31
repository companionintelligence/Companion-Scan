/**
 * What the WebXR session asks the browser for, by mode. Pure: no DOM, no session, so the lists are tested in Node.
 *
 * Phone mode is the scanner's session: `hit-test` required (the point cloud and every tap need it), and `dom-overlay`,
 * `local-floor`, `anchors` and `camera-access` optional. A browser that cannot give `hit-test` refuses the session,
 * which is what Android Chrome without ARCore does. `camera-access` (WebXR Raw Camera Access) is the session's own
 * camera picture, which the scanner photographs from where it is granted (./webxr-camera-image.ts).
 *
 * Scene mode (`?xrscene=on`, which /quest.html sets) is the headset's: the room structure the runtime already knows
 * (Quest Space Setup through `plane-detection` and `mesh-detection`) is the geometry detections land on, so nothing is
 * required and everything is optional: a Quest Browser that refuses `hit-test` still starts, and a session without
 * planes still scans. `depth-sensing` is asked for only under `?xrdepth=on`, with the `depthSensing` dictionary the
 * Depth Sensing Module needs beside it, and `camera-access` only under `?xrcam=on` (the survey DEVICE_TESTING.md asks
 * for: whether the browser grants it). The survey by itself never reads a depth frame. The separate depth switch on Home
 * requests CPU samples for a single walk on either phone or headset.
 *
 * The address can override the headset hint from the pre-tap capability probe. No user-agent sniffing and no
 * second request after a refusal, which would come after the tap's user activation is spent (src/ar/webxr.ts start()).
 *
 * Sources, read 2026-11-28: WebXR Device API (a feature in optionalFeatures the browser does not know is ignored, and
 * XRSession.enabledFeatures lists what was granted); Plane Detection and Real World Meshing drafts (descriptors
 * 'plane-detection' and 'mesh-detection'); Depth Sensing Module (descriptor 'depth-sensing', and `depthSensing` with
 * usage and data-format preferences, required when the feature is asked for); Raw Camera Access ('camera-access').
 */
import { ANCHORS_FEATURE } from './anchors.ts'

export const PLANE_DETECTION_FEATURE = 'plane-detection'
export const MESH_DETECTION_FEATURE = 'mesh-detection'
export const DEPTH_SENSING_FEATURE = 'depth-sensing'
export const CAMERA_ACCESS_FEATURE = 'camera-access'

/** Which session the scanner asks for. */
export interface XrSessionMode {
  /** Scene mode: the headset's room structure, nothing required. */
  scene: boolean
  /** Scene mode only: also ask for `depth-sensing`. */
  depth: boolean
  /** Scene mode only: also ask for `camera-access`. */
  cameraAccess: boolean
}

/** The init `requestSession('immersive-ar', ...)` is given. */
export interface XrSessionInit {
  requiredFeatures: string[]
  optionalFeatures: string[]
  domOverlay?: { root: Element }
  depthSensing?: {
    matchDepthView?: boolean
    usagePreference: Array<'cpu-optimized' | 'gpu-optimized'>
    dataFormatPreference: Array<'luminance-alpha' | 'float32' | 'unsigned-short'>
  }
}

const on = (value: string | null): boolean => value === 'on' || value === '1' || value === 'true'

/** An explicit address wins. The extra depth and camera probes still require an explicit scene survey. */
export function xrSessionModeFrom(search: string, headset = false): XrSessionMode {
  const params = new URLSearchParams(search)
  const scene = on(params.get('xrscene'))
  return {
    scene: params.has('xrscene') ? scene : headset,
    depth: scene && on(params.get('xrdepth')),
    cameraAccess: scene && on(params.get('xrcam')),
  }
}

/**
 * The session init for a mode. `overlayRoot` is the dom-overlay root (document.body in the page): without one the
 * dom-overlay feature never activates, and on a phone the whole HUD is invisible inside the session.
 */
export function xrSessionInit(mode: XrSessionMode, overlayRoot?: Element, depthPoints = false): XrSessionInit {
  // A GPU texture alone cannot supply the bounded CPU reads this walk uses.
  const depthSensing: XrSessionInit['depthSensing'] = depthPoints
    ? { matchDepthView: true, usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32', 'unsigned-short'] }
    : mode.depth && mode.scene
      ? { usagePreference: ['cpu-optimized', 'gpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32', 'unsigned-short'] }
      : undefined
  const domOverlay = overlayRoot ? { domOverlay: { root: overlayRoot } } : {}
  if (!mode.scene) {
    // tests/unit/node/wp-17a-runtime-anchors.test.ts and wp-17b-chrome-anchors.test.ts hold this.
    return {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'local-floor', ANCHORS_FEATURE, CAMERA_ACCESS_FEATURE, ...(depthSensing ? [DEPTH_SENSING_FEATURE] : [])],
      ...(depthSensing ? { depthSensing } : {}),
      ...domOverlay,
    }
  }
  return {
    requiredFeatures: [],
    optionalFeatures: [
      'local-floor',
      'hit-test',
      ANCHORS_FEATURE,
      PLANE_DETECTION_FEATURE,
      MESH_DETECTION_FEATURE,
      'dom-overlay',
      // Some runtimes dispatch pinch events but hide the aiming ray unless this is enabled.
      'hand-tracking',
      ...(depthSensing ? [DEPTH_SENSING_FEATURE] : []),
      ...(mode.cameraAccess ? [CAMERA_ACCESS_FEATURE] : []),
    ],
    ...domOverlay,
    ...(depthSensing ? { depthSensing } : {}),
  }
}

/** Whether the browser granted the session's camera picture, and can hand it to a WebGL page. */
export function cameraImageGranted(session: Pick<XRSession, 'enabledFeatures'>): boolean {
  return Array.isArray(session.enabledFeatures) && session.enabledFeatures.includes(CAMERA_ACCESS_FEATURE)
    && typeof XRWebGLBinding !== 'undefined'
}

/** Whether the browser says there is none. A browser that reports no features (before Chrome 111) has said neither. */
export function cameraImageRefused(session: Pick<XRSession, 'enabledFeatures'>): boolean {
  return Array.isArray(session.enabledFeatures) && !cameraImageGranted(session)
}

/**
 * Whether the session is on a handheld screen, where the one view is the phone's own camera, and not a headset's eyes.
 * The AR module's `interactionMode` says so, and so does a `dom-overlay` laid over the screen where there is no such
 * attribute.
 */
export function isHandheldSession(session: Pick<XRSession, 'interactionMode' | 'domOverlayState'>): boolean {
  return session.interactionMode === 'screen-space' || session.domOverlayState?.type === 'screen'
}

/** The part of a session the log line reads. Depth getters can throw when depth sensing was not granted. */
type GrantedSession = Pick<XRSession, 'enabledFeatures'> & {
  readonly environmentBlendMode?: string
  readonly depthUsage?: string
  readonly depthDataFormat?: string
}

function readQuietly(read: () => unknown): string | null {
  try {
    const value = read()
    return typeof value === 'string' && value !== '' ? value : null
  } catch {
    return null
  }
}

/**
 * One line for the console, logged once when the session starts: the mode, what was asked for, and what the browser
 * granted (`enabledFeatures`, absent before Chrome 111, which is said as "not reported"), with the depth usage and
 * format when depth was granted. A device run reads it through ?debug=remote.
 */
export function describeGrantedFeatures(mode: XrSessionMode, init: XrSessionInit, session: GrantedSession): string {
  const granted = Array.isArray(session.enabledFeatures) ? `[${session.enabledFeatures.join(', ')}]` : 'not reported'
  const parts = [
    `mode ${mode.scene ? 'scene' : 'phone'}`,
    `asked required [${init.requiredFeatures.join(', ')}] optional [${init.optionalFeatures.join(', ')}]`,
    `granted ${granted}`,
  ]
  if (session.environmentBlendMode) parts.push(`blend ${session.environmentBlendMode}`)
  if (init.depthSensing) {
    const usage = readQuietly(() => session.depthUsage)
    const format = readQuietly(() => session.depthDataFormat)
    parts.push(`depth ${usage ?? 'none'}/${format ?? 'none'}`)
  }
  return parts.join('; ')
}
