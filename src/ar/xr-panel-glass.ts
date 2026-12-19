/**
 * The glass shared by the scanner and the world editor. Everything is painted
 * into their existing sRGB textures on a state change. There is no camera
 * sample, blur pass, animated noise or extra draw call in either eye.
 */
import { PANEL_PX } from './xr-panel-layout.ts'

// Keep the REC text legible over a sunlit room behind the glass.
export const ALERT_INK = '#ffada6'

type Context = CanvasRenderingContext2D
type Paint = string | CanvasGradient
type Bounds = { x: number; y: number; w: number; h: number; enabled?: boolean }

function rect(ctx: Context, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function stroke(ctx: Context, width: number, paint: Paint): void {
  ctx.strokeStyle = paint
  ctx.lineWidth = width
  ctx.stroke()
}

function gradient(ctx: Context, x: number, y: number, dx: number, dy: number, stops: [number, string][]): CanvasGradient {
  const result = ctx.createLinearGradient(x, y, x + dx, y + dy)
  for (const [at, color] of stops) result.addColorStop(at, color)
  return result
}

/** The same cube and four viewfinder corners as the native wrist panel. */
function inlay(ctx: Context, cx: number, cy: number): void {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(.9, .9)
  const light = gradient(ctx, -180, 0, 360, 0, [
    [0, '#72ddd400'], [.36, '#72ddd4'], [.5, '#c5e8dc'], [.64, '#72ddd4'], [1, '#72ddd400'],
  ])
  ctx.beginPath()
  ctx.moveTo(-180, 0)
  ctx.lineTo(-21, 0)
  ctx.moveTo(21, 0)
  ctx.lineTo(180, 0)
  stroke(ctx, 2, light)
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (let side = 0; side < 4; side++) {
    ctx.moveTo(-9, -3)
    ctx.lineTo(-9, -9)
    ctx.lineTo(-3, -9)
    ctx.rotate(Math.PI / 2)
  }
  stroke(ctx, 2.2, '#72ddd4')
  const cube = new Path2D('M0 -6 L5.2 -3 V3 L0 6 L-5.2 3 V-3 Z M-5.2 -3 L0 0 L5.2 -3 M0 0 V6')
  ctx.strokeStyle = '#c5e8dc'
  ctx.lineWidth = 1.5
  ctx.stroke(cube)
  ctx.restore()
}

export function paintGlass(ctx: Context, textBottom: number): void {
  const { width: w, height: h } = PANEL_PX
  ctx.clearRect(0, 0, w, h)
  ctx.save()
  // Fill only the pane. An opaque backing under the rim would block passthrough.
  rect(ctx, 5, 5, w - 10, h - 10, 36)
  // On linear-light compositors even a little white passthrough can wash
  // out the ink. Keep the lettering smoked, then open up the glass in
  // the gaps between controls. Keys have their own backing.
  const edge = Math.max(.14, Math.min(.9, textBottom / h))
  ctx.fillStyle = gradient(ctx, 0, 0, 0, h, [
    [0, '#0c323cf9'], [.14, '#041620f4'], [edge, '#041620f2'],
    [edge + .1, '#0a2e38a8'], [1, '#0a2e38c5'],
  ])
  ctx.fill()
  // A soft reflection across the glass, behind all the lettering.
  ctx.fillStyle = gradient(ctx, 0, 0, w, h * .72, [
    [0, '#72ddd426'], [.18, '#c5e8dc00'], [.51, '#c5e8dc00'],
    [.655, '#d7ffff12'], [.657, '#d7ffff04'], [.708, '#d7ffff0c'], [.71, '#d7ffff00'], [1, '#72ddd41f'],
  ])
  ctx.fill()
  // Brushed metal edge, a dark seal and the fine inside bevel. Keep the
  // high-contrast corner catches outside the text and ray targets.
  stroke(ctx, 10, '#03141de8')
  stroke(ctx, 7, gradient(ctx, 0, 0, w, h, [
    [0, '#718e95'], [.08, '#e2f9f7'], [.25, '#59757c'], [.52, '#304b56'],
    [.68, '#a0c4c6'], [.715, '#5d818b'], [.88, '#233e49'], [1, '#9bb7ba'],
  ]))
  rect(ctx, 10, 10, w - 20, h - 20, 31)
  stroke(ctx, 2, '#72ddd46b')
  // The fine seams line up with both ends of the corner catches.
  ctx.fillStyle = '#0c2632'
  for (const at of [100, w - 104]) {
    ctx.fillRect(at, 0, 4, 9)
    ctx.fillRect(at, h - 9, 4, 9)
  }
  ctx.translate(w / 2, h / 2)
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    ctx.save()
    ctx.scale(sx, sy)
    ctx.translate(-w / 2, -h / 2)
    ctx.beginPath()
    ctx.moveTo(102, 9)
    ctx.arcTo(9, 9, 9, 90, 32)
    ctx.lineTo(9, 86)
    stroke(ctx, 4, gradient(ctx, 9, 9, 65, 65, [[0, '#d5ffff'], [.52, '#72ddd4'], [1, '#72ddd400']]))
    ctx.restore()
  }
  ctx.restore()
  inlay(ctx, w / 2, h - 21)
}

/** A recessed display for status lights, the radar and floor measurements. */
export function paintWell(ctx: Context, x: number, y: number, w: number, h: number): void {
  ctx.save()
  rect(ctx, x, y, w, h, 17)
  ctx.fillStyle = gradient(ctx, x, y, 0, h, [[0, '#021118c9'], [1, '#073038b0']])
  ctx.fill()
  stroke(ctx, 2, gradient(ctx, x, y, 0, h, [[0, '#010e16ce'], [1, '#72ddd492']]))
  ctx.restore()
}

/** Keep the visual key and ray target coincident. Only a pressable key lights up. */
export function paintKey(ctx: Context, button: Bounds, hover: boolean, options: {
  fill?: string; primary?: boolean; outline?: string
} = {}): void {
  const { x, y, w, h } = button
  const enabled = button.enabled !== false
  ctx.save()
  rect(ctx, x, y, w, h, 20)
  if (!enabled) {
    ctx.fillStyle = '#10232d'
    ctx.fill()
    stroke(ctx, 2, '#446068')
    ctx.restore()
    return
  }
  const bright = options.primary
  stroke(ctx, 8, hover ? '#4ef8d55e' : '#010c128a')
  ctx.fillStyle = bright ? (hover ? '#e3fff7' : '#c5e8dc') : options.fill ?? (hover ? '#075956' : '#103540')
  ctx.fill()
  // Keep the middle of the face clear for the label and any category colour.
  ctx.fillStyle = gradient(ctx, x, y, 0, h, [
    [0, '#edffff40'], [.08, '#e5ffff17'], [.26, '#c5e8dc00'], [.74, '#04162000'],
    [.94, bright ? '#00a9a722' : '#04162035'], [1, '#04162060'],
  ])
  ctx.fill()
  const edge = hover ? (bright ? '#43e0c0' : '#95ffe4') : options.outline
  stroke(ctx, edge ? 4 : 2, edge ?? gradient(ctx, x, y, 0, h, [[0, '#daffff96'], [.55, '#72ddd44d'], [1, '#12242b99']]))
  if (hover) {
    rect(ctx, x + 5, y + 5, w - 10, h - 10, 15)
    stroke(ctx, 2, bright ? '#006e6759' : '#72ddd47f')
  }
  ctx.restore()
}
