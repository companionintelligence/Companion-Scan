/** Local, single-epoch preview. No worker, photo reads or WebGL context on top of the running camera. */
import type { ScenePlane } from '../../world/types.ts'
import { h } from './dom.ts'

type Point = readonly [number, number, number]
type Position = { x: number, y: number, z: number }
interface PreviewInput {
  epoch: number
  planes?: readonly ScenePlane[]
  poses: readonly { position: Position, epoch?: number }[]
  features: Float32Array
  depth: Float32Array
}
interface Surface {
  kind: string | null
  outline: Point[]
}
export interface LocalPreview {
  planes: Surface[]
  points: Point[]
  trail: Point[]
  depth: boolean
  epoch: number
}

const finite = (p: Point): boolean => p.length === 3 && p.every(Number.isFinite)

/** A reset invalidates the old coordinate system, even if this part of the walk is still sparse. */
export function localPreview(input: PreviewInput): LocalPreview | null {
  const { epoch } = input
  const planes: Surface[] = []
  for (const plane of input.planes ?? []) {
    if (planes.length >= 72) break
    if ((plane.epoch ?? 0) !== epoch || !Number.isFinite(plane.areaM2) || plane.areaM2 <= 0 ||
        plane.outline.length < 3 || plane.outline.length > 512 || !plane.outline.every(finite)) continue
    planes.push({ kind: plane.semanticLabel, outline: plane.outline.map(([x, y, z]) => [x, y, z]) })
  }

  // A very thin LiDAR layer must not displace a useful feature cloud. Keep their origins distinct in the label.
  const depth = input.depth.length >= 24 * 3 || input.depth.length > input.features.length
  const xyz = depth ? input.depth : input.features
  const points: Point[] = []
  for (let i = 0; i + 2 < xyz.length; i += 3) {
    const p: Point = [xyz[i], xyz[i + 1], xyz[i + 2]]
    if (finite(p)) points.push(p)
  }
  // A pose trail alone isn't evidence of a room. Leave the existing coverage map in place.
  if (!planes.length && points.length < 24) return null
  const trail: Point[] = []
  for (let i = input.poses.length - 1; i >= 0 && trail.length < 256; i--) {
    const pose = input.poses[i]
    if ((pose.epoch ?? 0) !== epoch) break
    const { x, y, z } = pose.position
    if (!finite([x, y, z])) break
    trail.push([x, y, z])
  }
  return { planes, points, trail, depth, epoch }
}

const W = 760, H = 352

/** Orthographic projection in metres, always upright. Draw only supplied outlines, never bridge gaps. */
function draw(ctx: CanvasRenderingContext2D, data: LocalPreview, yaw: number): void {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  function project([x, y, z]: Point) {
    const u = x * c - z * s, v = (x * s + z * c) * .5 - y * Math.sqrt(.75)
    left = Math.min(left, u)
    right = Math.max(right, u)
    top = Math.min(top, v)
    bottom = Math.max(bottom, v)
    return [u, v] as const
  }
  const planes = data.planes.map(plane => ({ kind: plane.kind, outline: plane.outline.map(project) }))
  const points = data.points.map(project)
  const trail = data.trail.map(project)
  const scale = Math.min((W - 48) / Math.max(.1, right - left), (H - 36) / Math.max(.1, bottom - top))
  const x = (u: number) => W / 2 + scale * (u - (left + right) / 2)
  const y = (v: number) => H / 2 + scale * (v - (top + bottom) / 2)
  ctx.clearRect(0, 0, W, H)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 2
  for (const plane of planes) {
    const color = plane.kind === 'floor' ? '#70edcb'
      : plane.kind === 'ceiling' ? '#8fb8ff'
      : plane.kind === 'door' || plane.kind === 'window' ? '#ffc780' : '#c3e8ee'
    ctx.beginPath()
    for (const [u, v] of plane.outline) ctx.lineTo(x(u), y(v))
    ctx.closePath()
    ctx.fillStyle = color + '16'
    ctx.fill()
    ctx.strokeStyle = color + 'b0'
    ctx.stroke()
  }
  ctx.fillStyle = '#9ef4dfa8'
  for (const [u, v] of points) ctx.fillRect(x(u) - 1.5, y(v) - 1.5, 3, 3)
  if (trail.length) {
    ctx.beginPath()
    for (const [u, v] of trail) ctx.lineTo(x(u), y(v))
    ctx.lineWidth = 3
    ctx.strokeStyle = '#ffce86'
    ctx.stroke()
    ctx.fillStyle = '#ffce86'
    ctx.beginPath()
    ctx.arc(x(trail[0][0]), y(trail[0][1]), 6, 0, 2 * Math.PI)
    ctx.fill()
  }
}

/** Snapshots stay usable as the Finish form changes to processing, upload and receipt states. */
export function drawFinishPreview(doc: Document, into: HTMLElement, map: HTMLElement, input: PreviewInput): void {
  const data = localPreview(input)
  if (!data) return
  const canvas = h(doc, 'canvas', 'fp-preview-model', { width: String(W), height: String(H), role: 'img' })
  const ctx = canvas.getContext?.('2d')
  if (!ctx) return
  const caption = [data.epoch > 0 ? 'Latest segment' : 'Local preview']
  if (data.planes.length) caption.push(data.planes.length === 1 ? '1 plane' : data.planes.length + ' planes')
  if (data.points.length) caption.push(data.depth ? 'LiDAR' : 'Tracking points')
  canvas.setAttribute('aria-label', caption.join('. ') + (data.trail.length ? '. Gold line shows camera path.' : ''))
  let angle = Math.PI / 5
  draw(ctx, data, angle)
  const title = h(doc, 'span', 'fp-preview-caption', {}, [caption.join(' · ')])
  const turn = h(doc, 'button', '', { type: 'button', 'aria-label': 'Turn preview' }, ['Turn'])
  const toggle = h(doc, 'button', '', { type: 'button' }, ['Map'])
  turn.addEventListener('click', () => {
    angle += Math.PI / 4
    draw(ctx, data, angle)
  })
  map.hidden = true
  toggle.addEventListener('click', () => {
    map.hidden = !map.hidden
    canvas.hidden = turn.hidden = !map.hidden
    toggle.textContent = map.hidden ? 'Map' : '3D'
    title.textContent = map.hidden ? caption.join(' · ') : 'Coverage map'
  })
  into.classList.add('has-local-preview')
  into.append(canvas, h(doc, 'div', 'fp-preview-controls', {}, [title, turn, toggle]))
}
