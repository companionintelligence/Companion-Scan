import type { ArBubble, ArDot } from './ar-marks.ts'

/** Keys from the final layout, including every matched member of a mixed group.
 * Reuse the overlay's set on each live frame. */
export function collectFocus(
  visible: Set<string>, focused: ReadonlySet<string>,
  dots: readonly Pick<ArDot, 'key'>[], bubbles: readonly Pick<ArBubble, 'keys'>[],
): void {
  visible.clear()
  for (const { key } of dots) if (focused.has(key)) visible.add(key)
  for (const { keys } of bubbles) for (const key of keys) if (focused.has(key)) visible.add(key)
}

/** A camera-space point, looking along -Z. Behind the lens, screen-space
 * projection would reverse left and right. Close to straight back, small
 * tracking errors shouldn't flip the turn direction from frame to frame. */
export function turnHint(x: number, y: number, z: number, lens: readonly number[]): string | undefined {
  const distance = Math.hypot(x, y, z)
  if (!Number.isFinite(distance) || distance < .1) return
  if (z >= 0) {
    if (Math.abs(y) > .85 * distance) return y > 0 ? 'Tilt up slowly' : 'Tilt down slowly'
    if (Math.abs(x) < .12 * distance) return 'Turn around slowly'
    return x < 0 ? 'Turn left slowly' : 'Turn right slowly'
  }
  // Use the off-axis display projection, just like the marker itself. A
  // centred but obscured mark has no useful turn direction.
  const horizontal = lens[0] * x / -z - lens[8]
  const vertical = lens[5] * y / -z - lens[9]
  if (!Number.isFinite(horizontal + vertical) || Math.max(Math.abs(horizontal), Math.abs(vertical)) < .25) return
  if (Math.abs(vertical) > Math.abs(horizontal)) return vertical > 0 ? 'Tilt up slowly' : 'Tilt down slowly'
  return horizontal < 0 ? 'Turn left slowly' : 'Turn right slowly'
}
