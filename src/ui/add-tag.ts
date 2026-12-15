/**
 * Add a thing (the design's A13): a thing the AI missed, tagged by hand during the walk (src/scene/manual-tag.ts says
 * what a tag is).
 *
 *  1. More's Add a thing row, or the Things sheet's Add a thing button, arms the next tap on the camera view. The
 *     camera shows "Point at the thing and tap it." with a crosshair and Cancel (src/ui/fp/camera.ts), and Cancel
 *     disarms it.
 *  2. That tap is read the way a calibration tap is: through the host's tap sampler (src/ar/calibration-taps.ts), which
 *     reads the runtime's hit test where the finger was, with the scatter limit lifted and the range held to
 *     MAX_TAG_RANGE_M, the resolver's own limit. A tap that finds nothing says why on the same plate and stays armed
 *     for another try.
 *  3. What is it? asks for the name, with suggestions from the one tag menu (src/ui/fp/walk-sheets.ts askThingName).
 *     A sheet closed without a name goes back to the plate.
 *  4. The host stores it (src/main.ts addManualTag) and says so, with Undo.
 *
 * The tap is normalised against the canvas as the calibration and the probe log normalise theirs, and read from the
 * same two events: a touch on a touch screen, a pointer elsewhere (a controller-driven runtime has no touches).
 */
import { oneFinger } from '../ar/canvas-taps.ts'
import type { TapRefusal } from '../ar/tap-sampling.ts'
import type { Vec3 } from '../world/types.ts'
import { MAX_DEPTH_M } from '../shared/panoptic_lift.ts'
import { WALK_COPY } from './fp/walk-copy.ts'

/** Farthest a tagged spot may be, metres: the resolver's own limit for a hit (MAX_HIT_DISTANCE_M), one number (FN-041). */
export const MAX_TAG_RANGE_M = MAX_DEPTH_M

/**
 * What a refused tap says, on the plate. A spot with no surface, or one out of reach, is the design's miss line; a phone
 * that lost tracking or moved keeps today's words, which the design has none for. The person can tap again.
 */
export function tagRefusalText(refusal: Pick<TapRefusal, 'reason' | 'rangeM'>): string {
  switch (refusal.reason) {
    case 'tracking':
      return 'Tracking is recovering. Hold still, then tap the thing again.'
    case 'unsteady':
      return 'Hold the phone still, then tap the thing again.'
    case 'too-far':
    case 'no-hit':
    case 'too-few-hits':
    default:
      return WALK_COPY.miss
  }
}

/** A tap's position on the canvas as fractions of its width and height, or null for one outside it. */
export function canvasPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null
  const x = (clientX - rect.left) / rect.width
  const y = (clientY - rect.top) / rect.height
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x, y }
}

export type TagTapReading = { position: Vec3 } | { refusal: string }

export interface AddTagDeps {
  canvas: Pick<HTMLElement, 'addEventListener' | 'removeEventListener' | 'getBoundingClientRect'>
  /** Why a thing cannot be added now (no AR yet, a read-only page, a frame choice open), or null when it can. */
  blocked: () => string | null
  /** Reads the tap at canvas-normalised x, y: where it landed, or the sentence that says why there is no spot. */
  readTap: (x: number, y: number) => Promise<TagTapReading>
  /** What is it?: the name, or null for none. */
  ask: () => Promise<string | null>
  /** Stores the thing. Resolves null once it is stored, or the sentence that says why it was not. */
  place: (position: Vec3, label: string, tap: { x: number; y: number }) => Promise<string | null>
  /** The plate's line while armed: the instruction, a miss. */
  say: (text: string) => void
  /** Told when the mode starts and ends, so the page can show it and hold what would talk over it. */
  onArmedChange?: (armed: boolean) => void
  /** Said when the thing was not stored, or the mode could not start: a toast, not the plate. */
  fail: (text: string) => void
}

export interface AddTag {
  readonly armed: boolean
  /** Starts Add a thing. Resolves false, and says why, when it can't start now. */
  arm(): boolean
  disarm(): void
  stop(): void
}

/** Wire Add a thing to the camera canvas. */
export function mountAddTag(deps: AddTagDeps): AddTag {
  let armed = false
  let busy = false

  const setArmed = (on: boolean) => {
    if (on === armed) return
    armed = on
    deps.onArmedChange?.(on)
  }

  const disarm = () => setArmed(false)

  const arm = (): boolean => {
    const why = deps.blocked()
    if (why) {
      deps.fail(why)
      return false
    }
    setArmed(true)
    deps.say(WALK_COPY.plate)
    return true
  }

  const tap = async (clientX: number, clientY: number) => {
    if (!armed || busy) return
    const point = canvasPoint(clientX, clientY, deps.canvas.getBoundingClientRect())
    if (!point) return
    const why = deps.blocked()
    if (why) {
      disarm()
      deps.fail(why)
      return
    }
    busy = true
    try {
      const reading = await deps.readTap(point.x, point.y)
      if (!armed) return
      if ('refusal' in reading) {
        deps.say(reading.refusal)
        return
      }
      const name = await deps.ask()
      if (!armed) return
      if (name === null) {
        deps.say(WALK_COPY.plate)
        return
      }
      setArmed(false)
      const refused = await deps.place(reading.position, name, point)
      if (refused) deps.fail(refused)
    } catch (err) {
      console.warn('[add-tag] the thing was not added:', err)
      disarm()
      deps.fail('The thing was not added. Try again.')
    } finally {
      busy = false
    }
  }

  const onTouchStart = (event: TouchEvent) => {
    // A two-finger touch is a pinch, not a tap.
    const finger = oneFinger(event)
    if (finger) void tap(finger.clientX, finger.clientY)
  }
  // Real touchscreens fire touchstart and pointerdown for one tap; this takes the touch one and skips the pointer one.
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    void tap(event.clientX, event.clientY)
  }

  deps.canvas.addEventListener('touchstart', onTouchStart as EventListener, { passive: true })
  deps.canvas.addEventListener('pointerdown', onPointerDown as EventListener)

  return {
    get armed() { return armed },
    arm,
    disarm,
    stop: () => {
      disarm()
      deps.canvas.removeEventListener('touchstart', onTouchStart as EventListener)
      deps.canvas.removeEventListener('pointerdown', onPointerDown as EventListener)
    },
  }
}
