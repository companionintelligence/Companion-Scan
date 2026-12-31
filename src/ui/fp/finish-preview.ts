/** Local, single-epoch preview. No worker, photo reads or WebGL context on top of the running camera. */
import type { ScenePlane } from '../../world/types.ts'
import { h } from './dom.ts'
import { drawFootprint, fpFootprint, planLabel, type FootprintOptions, type FootprintRoom } from './footprint.ts'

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

/** How far a finger turns the drawing, in radians for each CSS pixel: across a phone is about half a turn. */
const TURN_PER_PX = 0.009
/** From nearly level with the floor to straight down on it, as the map is. */
const TILT_MIN = Math.PI / 36, TILT_MAX = Math.PI / 2

/** Which way the walk is looked at: turned about the upright, and tilted from level (0) to straight down. */
interface Look { yaw: number, tilt: number }

/** The middle of the walk and how far it reaches, so it keeps its size and its place whichever way it is turned. */
function frameOf(data: LocalPreview): { middle: Point, reach: number, half: number } {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
  const all = [...data.planes.flatMap((plane) => plane.outline), ...data.points, ...data.trail]
  for (const p of all) for (let i = 0; i < 3; i++) { low[i] = Math.min(low[i], p[i]); high[i] = Math.max(high[i], p[i]) }
  const middle: Point = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2]
  let reach = .05
  for (const [x, , z] of all) reach = Math.max(reach, Math.hypot(x - middle[0], z - middle[2]))
  return { middle, reach, half: (high[1] - low[1]) / 2 }
}

/** Orthographic projection in metres, always upright. Draw only supplied outlines, never bridge gaps. */
function draw(ctx: CanvasRenderingContext2D, data: LocalPreview, { middle, reach, half }: ReturnType<typeof frameOf>, { yaw, tilt }: Look): void {
  const c = Math.cos(yaw), s = Math.sin(yaw), down = Math.sin(tilt), up = Math.cos(tilt)
  function project([x, y, z]: Point) {
    const dx = x - middle[0], dz = z - middle[2]
    return [dx * c - dz * s, (dx * s + dz * c) * down - (y - middle[1]) * up] as const
  }
  const planes = data.planes.map(plane => ({ kind: plane.kind, outline: plane.outline.map(project) }))
  const points = data.points.map(project)
  const trail = data.trail.map(project)
  const scale = Math.min((W - 48) / (2 * reach), (H - 36) / (2 * (reach * down + half * up)))
  const x = (u: number) => W / 2 + scale * u
  const y = (v: number) => H / 2 + scale * v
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

/**
 * One finger, or a held mouse button, turns `on`: `turned` is given how far it moved, in px. A second finger is the page's
 * own zoom (finish-preview.css), which the browser takes with a pointercancel.
 */
function dragToTurn(on: HTMLElement, turned: (dx: number, dy: number) => void): void {
  let finger: { id: number, x: number, y: number } | null = null
  let dx = 0, dy = 0, queued = false
  const show = (): void => {
    queued = false
    turned(dx, dy)
    dx = dy = 0
  }
  on.classList.add('is-turnable')
  on.addEventListener('pointerdown', (event) => {
    if (finger || event.button !== 0) return
    finger = { id: event.pointerId, x: event.clientX, y: event.clientY }
    on.setPointerCapture?.(event.pointerId)
  })
  on.addEventListener('pointermove', (event) => {
    if (finger?.id !== event.pointerId) return
    dx += event.clientX - finger.x
    dy += event.clientY - finger.y
    finger = { id: finger.id, x: event.clientX, y: event.clientY }
    if (queued) return
    queued = true
    requestAnimationFrame(show)
  })
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    on.addEventListener(end, (event) => { if (finger?.id === event.pointerId) finger = null })
  }
}

/** The coverage map on Finish, which a finger turns, and Turn does without one. It keeps its element as it is drawn again. */
export interface FinishMap {
  readonly element: HTMLElement
  /** An eighth of a turn. */
  turn(): void
  /** The room's name as Finish's Room name field holds it: the plan's spoken name follows it, turned or not. */
  name(name: string): void
}

export function finishMap(doc: Document, room: FootprintRoom, options: FootprintOptions): FinishMap {
  const element = fpFootprint(doc, room, options)
  let named = room
  let degrees = 0
  const by = (more: number): void => {
    degrees = (degrees + more) % 360
    element.replaceChildren(drawFootprint(doc, named, { ...options, turn: degrees }).svg)
  }
  dragToTurn(element, (dx) => by(dx * TURN_PER_PX * 180 / Math.PI))
  return {
    element,
    turn: () => by(45),
    name: (name) => {
      named = { ...named, name }
      // A plan the walk is still drawing (live, paused or ready) speaks its coverage, not a name.
      const svg = element.querySelector('svg')
      if (svg && !options.alt && !['live', 'paused', 'ready'].includes(svg.getAttribute('data-state') ?? '')) svg.setAttribute('aria-label', planLabel(name))
    },
  }
}

/** The map alone, when there is no 3D to show: with its Turn button, for whoever can't drag. */
export function showFinishMap(doc: Document, into: HTMLElement, map: FinishMap): void {
  const turn = h(doc, 'button', '', { type: 'button', 'aria-label': 'Turn map' }, ['Turn'])
  turn.addEventListener('click', () => map.turn())
  map.element.hidden = false
  into.classList.remove('has-local-preview')
  into.replaceChildren(map.element, h(doc, 'div', 'fp-preview-controls', {}, [h(doc, 'span', 'fp-preview-caption', {}, ['Drag to turn']), turn]))
}

/**
 * Snapshots stay usable as the Finish form changes to processing, upload and receipt states. False when there is nothing to
 * show in 3D.
 */
export function drawFinishPreview(doc: Document, into: HTMLElement, { element: map, turn: turnMap }: FinishMap, input: PreviewInput): boolean {
  const data = localPreview(input)
  if (!data) return false
  const canvas = h(doc, 'canvas', 'fp-preview-model', { width: String(W), height: String(H), role: 'img' })
  const ctx = canvas.getContext?.('2d')
  if (!ctx) return false
  const caption = [data.epoch > 0 ? 'Latest segment' : 'Local preview']
  if (data.planes.length) caption.push(data.planes.length === 1 ? '1 plane' : data.planes.length + ' planes')
  if (data.points.length) caption.push(data.depth ? 'LiDAR' : 'Tracking points')
  canvas.setAttribute('aria-label', caption.join('. ') + (data.trail.length ? '. Gold line shows camera path.' : ''))
  const frame = frameOf(data)
  const look: Look = { yaw: Math.PI / 5, tilt: Math.PI / 6 }
  draw(ctx, data, frame, look)
  const title = h(doc, 'span', 'fp-preview-caption', {}, [caption.join(' · ')])
  const turn = h(doc, 'button', '', { type: 'button', 'aria-label': 'Turn preview' }, ['Turn'])
  const toggle = h(doc, 'button', '', { type: 'button' }, ['Map'])
  turn.addEventListener('click', () => {
    if (canvas.hidden) return turnMap()
    look.yaw += Math.PI / 4
    draw(ctx, data, frame, look)
  })
  // What is nearest follows the finger: across turns it, down looks more from above.
  dragToTurn(canvas, (dx, dy) => {
    look.yaw -= dx * TURN_PER_PX
    look.tilt = Math.min(TILT_MAX, Math.max(TILT_MIN, look.tilt + dy * TURN_PER_PX))
    draw(ctx, data, frame, look)
  })
  map.hidden = true
  toggle.addEventListener('click', () => {
    map.hidden = !map.hidden
    canvas.hidden = !map.hidden
    turn.setAttribute('aria-label', map.hidden ? 'Turn preview' : 'Turn map')
    toggle.textContent = map.hidden ? 'Map' : '3D'
    title.textContent = map.hidden ? caption.join(' · ') : 'Coverage map'
  })
  into.classList.add('has-local-preview')
  into.replaceChildren(map, canvas, h(doc, 'div', 'fp-preview-controls', {}, [title, turn, toggle]))
  return true
}
