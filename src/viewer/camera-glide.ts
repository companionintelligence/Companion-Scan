/**
 * Where the camera goes to show a room or the whole place, and the short turn that takes it there. A cut would leave the
 * person to work out where they are. Somebody who asked their computer for less motion gets the cut.
 *
 * No THREE import: the caller hands in its camera and controls (tests/unit/node/camera_glide.test.ts stands in for both).
 */
import type { Box } from './room-view-model.ts'

type Vec = readonly [number, number, number]

export interface CameraPose {
  position: [number, number, number]
  target: [number, number, number]
}

/** How long the view takes to turn to a room, or to slide to the middle of a space that grew. */
export const GLIDE_MS = 300
/** How far down the view looks at a room, in degrees. */
export const LOOK_DOWN_DEG = 38
/** Seen from above, to line rooms up. A hair under straight down, where the camera would have no way up. */
export const FROM_ABOVE_DEG = 89
/** How much of the view's height and width the box may take. */
const FILL = 0.86

/**
 * The pose that shows the whole of `box`, filling the view whatever its shape: each corner's own distance, not a sphere's,
 * which in a wide window leaves a flat home small. `heading` is the compass direction the camera looks along, on x and z, and
 * `downDeg` how far down it looks.
 */
export function fitPose(
  box: Box, lens: { fovDeg: number; aspect: number }, heading: { x: number; z: number } = { x: -1, z: -1 }, downDeg = LOOK_DOWN_DEG,
): CameraPose {
  const target: [number, number, number] = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
  const down = downDeg * Math.PI / 180
  const length = Math.hypot(heading.x, heading.z) || 1
  const ahead = { x: heading.x / length, z: heading.z / length }
  // Where the camera looks, its right and its up.
  const forward: Vec = [ahead.x * Math.cos(down), -Math.sin(down), ahead.z * Math.cos(down)]
  const right: Vec = [-ahead.z, 0, ahead.x]
  const up: Vec = [ahead.x * Math.sin(down), Math.cos(down), ahead.z * Math.sin(down)]
  const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const tall = Math.tan(lens.fovDeg * Math.PI / 360) * FILL
  const wide = tall * lens.aspect
  let distance = 1
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const corner: Vec = [x - target[0], y - target[1], z - target[2]]
        distance = Math.max(distance, Math.abs(dot(corner, right)) / wide - dot(corner, forward), Math.abs(dot(corner, up)) / tall - dot(corner, forward))
      }
    }
  }
  return { position: [target[0] - forward[0] * distance, target[1] - forward[1] * distance, target[2] - forward[2] * distance], target }
}

interface Point { x: number; y: number; z: number; set(x: number, y: number, z: number): unknown }

export interface CameraGlide {
  to(pose: CameraPose): void
  /** Each frame, before the controls update. */
  frame(now: number): void
  /** The person took the view themselves. */
  stop(): void
  /** Lands at once: a first view has nowhere to turn from. */
  finish(): void
  readonly moving: boolean
}

export function createCameraGlide(view: { position: () => Point; target: () => Point; reducedMotion: () => boolean; now?: () => number }): CameraGlide {
  let glide: { from: CameraPose; to: CameraPose; start: number } | null = null
  const read = (point: Point): [number, number, number] => [point.x, point.y, point.z]
  const write = (pose: CameraPose): void => {
    view.position().set(...pose.position)
    view.target().set(...pose.target)
  }
  return {
    to(pose) {
      glide = null
      if (view.reducedMotion()) { write(pose); return }
      glide = { from: { position: read(view.position()), target: read(view.target()) }, to: pose, start: (view.now ?? (() => performance.now()))() }
    },
    frame(now) {
      if (!glide) return
      const t = Math.min(1, Math.max(0, (now - glide.start) / GLIDE_MS))
      const eased = 1 - (1 - t) ** 3
      const between = (a: Vec, b: Vec): [number, number, number] => [a[0] + (b[0] - a[0]) * eased, a[1] + (b[1] - a[1]) * eased, a[2] + (b[2] - a[2]) * eased]
      const { from, to } = glide
      if (t === 1) glide = null
      write(t === 1 ? to : { position: between(from.position, to.position), target: between(from.target, to.target) })
    },
    stop() { glide = null },
    finish() {
      if (glide) write(glide.to)
      glide = null
    },
    get moving() { return glide !== null },
  }
}

export interface ViewSlide {
  /** Where the middle of the picture goes, in px off the middle of the canvas. The first one is there at once. */
  to(x: number, y: number): void
  at(): { x: number; y: number }
  /** Each frame. True while it moves. */
  frame(now: number): boolean
  finish(): void
}

/** The middle of the picture, as the panels over the view open and close. */
export function createViewSlide(reducedMotion: () => boolean, clock: () => number = () => performance.now()): ViewSlide {
  let now: { x: number; y: number } | null = null
  let slide: { from: { x: number; y: number }; to: { x: number; y: number }; start: number } | null = null
  return {
    to(x, y) {
      const to = slide?.to ?? now
      if (to && to.x === x && to.y === y) return
      if (!now || reducedMotion()) {
        now = { x, y }
        slide = null
      } else slide = { from: now, to: { x, y }, start: clock() }
    },
    at: () => now ?? { x: 0, y: 0 },
    frame(time) {
      if (!slide) return false
      const t = Math.min(1, Math.max(0, (time - slide.start) / GLIDE_MS))
      const eased = 1 - (1 - t) ** 3
      now = { x: slide.from.x + (slide.to.x - slide.from.x) * eased, y: slide.from.y + (slide.to.y - slide.from.y) * eased }
      if (t === 1) slide = null
      return true
    },
    finish() {
      if (slide) now = slide.to
      slide = null
    },
  }
}
