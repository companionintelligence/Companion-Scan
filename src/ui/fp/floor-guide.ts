import { floorHit, MIN_SYNC_DISTANCE_M, phoneFloorHit } from '../../ar/floor-mark.ts'
import type { ARProvider } from '../../ar/provider.ts'
import { frameRay, projectToFrame, type ProjectableFrame } from '../../shared/frame-projection.ts'
import { castSceneRay } from '../../spatial/scene-raycast.ts'
import type { SceneGraphSummary, Vec3 } from '../../world/types.ts'
import { h } from './dom.ts'

type View = Pick<ARProvider, 'floorView' | 'sceneGraph' | 'trackingStatus' | 'getFrameEpoch' | 'getTrackingDiagnostics'>
type Target = { point: Vec3 | null; signal: 'blocked' | 'ready' | 'pending' | 'set'; label: string }
export interface FloorPreview {
  first: Vec3 | null
  second: Vec3 | null
  aiming: boolean
  waiting: boolean
  measuring?: boolean
  minM?: number
}

/** Only describe what the sensor reported. A missing projection during
 * warm-up and a map that is still relocalizing need different actions. */
export function floorRecoveryHint(status: string, reason?: string): string {
  if (status === 'NOT_AVAILABLE') return 'Camera paused · Keep Scan open'
  if (status === 'NORMAL') return 'Waiting for a fresh camera view'
  if (status === 'INITIALIZING' || reason === 'INITIALIZING') return 'Starting · Pan across a floor edge'
  if (reason === 'RELOCALIZING') return 'Face the area where you started'
  if (reason === 'EXCESSIVE_MOTION' || reason === 'TOO_MUCH_MOTION') return 'Moving too fast · Hold still'
  if (reason === 'INSUFFICIENT_FEATURES' || reason === 'NOT_ENOUGH_TEXTURE') return 'Aim at a well-lit floor edge'
  return 'Move slowly along a floor edge'
}

/** Preview the nearest measured surface at exactly the same canvas pixel as the
 * placement button. The native tap sampler still verifies the actual reading. */
export function floorTarget(frame: ProjectableFrame | null, room: SceneGraphSummary | null, epoch: number, state: FloorPreview, hint?: string): Target {
  const blocked = (label: string): Target => ({ point: null, signal: 'blocked', label })
  if (!frame) return blocked(hint ?? 'Waiting for the camera')
  if (state.measuring || !room?.planes.some(p => p.epoch === epoch && p.semanticLabel === 'floor')) {
    return blocked('Pan slowly where the wall meets the floor')
  }
  if (state.waiting) return { point: null, signal: 'pending', label: 'Checking · Hold still' }
  if (!state.aiming) return { point: null, signal: 'set', label: state.second ? 'Direction set' : 'First point set' }
  const ray = frameRay(frame, 500, 500)
  if (!ray || ray.direction.y > -0.2) return blocked('Point down at the floor')
  // History is useful for export, but an old table cannot occlude a live floor.
  const live = (room.source === 'arkit' || room.source === 'arcore') && room.planes.some(p => p.epoch !== epoch)
    ? { ...room, planes: room.planes.filter(p => p.epoch === epoch) } : room
  const hit = castSceneRay(live, ray.origin, ray.direction)
  const floor = floorHit(live, hit)
  if (!hit || !floor || floor.epoch !== epoch) return blocked('Aim at clear floor')
  if (hit.distance > 4) return blocked('Move closer to the spot')
  const point = floor.position
  if (!state.first) return { point, signal: 'ready', label: 'Floor ready' }
  const d = Math.hypot(point.x - state.first.x, point.z - state.first.z)
  const minM = state.minM ?? MIN_SYNC_DISTANCE_M
  if (d < minM) {
    const more = Math.max(1, Math.round((minM - d) * 100))
    return { point, signal: 'blocked', label: 'Aim ' + more + ' cm farther' }
  }
  const away = d < 1 ? Math.round(d * 100) + ' cm' : d.toFixed(1) + ' m'
  return { point, signal: 'ready', label: away + ' from point 1' }
}

const NS = 'http://www.w3.org/2000/svg'

/** Project rings in the horizontal world plane. Screen-space circles flatten
 * incorrectly at oblique angles, so every vertex uses the display lens. */
export function floorDrawing(frame: ProjectableFrame, first: Vec3 | null, end: Vec3 | null, compact = false) {
  const project = (p: Vec3) => projectToFrame(frame, p, { marginPx: 3000, nearM: 0.12, farM: 8 })
  const path = (points: Vec3[]) => {
    let d = '', pen = 'M'
    for (const p of points) {
      const pix = project(p)
      if (!pix) { pen = 'M'; continue }
      d += pen + pix.u.toFixed(1) + ' ' + pix.v.toFixed(1)
      pen = 'L'
    }
    return d
  }
  function ring(p: Vec3 | null) {
    if (!p) return ''
    return path(Array.from({ length: 33 }, (_, i) => {
      const a = i * Math.PI / 16
      return { x: p.x + 0.12 * Math.cos(a), y: p.y, z: p.z + 0.12 * Math.sin(a) }
    }))
  }
  let arrow = ''
  if (first && end) {
    const dx = end.x - first.x, dz = end.z - first.z
    const len = Math.hypot(dx, dz)
    if (len > 0.25) {
      const at = (t: number, side = 0) => ({
        x: first.x + dx * t - dz / len * side,
        y: first.y, z: first.z + dz * t + dx / len * side,
      })
      // Sampling the segment clips it as point 1 moves behind the user.
      arrow = path(Array.from({ length: 25 }, (_, i) => at(0.12 / len + (1 - 0.24 / len) * i / 24)))
      arrow += path([at(1 - 0.24 / len, 0.08), at(1 - 0.12 / len), at(1 - 0.24 / len, -0.08)])
    }
  }
  return { first: first && project(first), end: end && project(end), origin: ring(first), facing: compact ? '' : ring(end), arrow }
}

export function mountFloorGuide(doc: Document, host: HTMLElement, provider: View, onPlace?: () => void) {
  const layer = h(doc, 'div', 'fp-floor-guide')
  layer.hidden = true
  const svg = doc.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 1000 1000')
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const line = (name: string) => {
    const el = doc.createElementNS(NS, 'path')
    el.setAttribute('class', name)
    el.setAttribute('vector-effect', 'non-scaling-stroke')
    svg.append(el)
    return el
  }
  const direction = line('fp-floor-direction')
  const origin = line('fp-floor-origin')
  const facing = line('fp-floor-facing')
  const one = h(doc, 'div', 'fp-floor-pin', { 'aria-hidden': 'true' }, ['1'])
  const two = h(doc, 'div', 'fp-floor-pin', { 'aria-hidden': 'true' }, ['2'])
  one.hidden = two.hidden = true
  const tap = onPlace ? h(doc, 'button', 'fp-floor-target', { type: 'button' }) : null
  if (onPlace) tap?.addEventListener('click', onPlace)
  const reticle = tap ?? h(doc, 'div', 'fp-floor-target')
  const label = h(doc, 'div', 'fp-floor-label', { role: 'status' })
  layer.append(svg, one, two, reticle, label)
  host.append(layer)
  const pin = (el: HTMLElement, pixel: { u: number; v: number } | null) => {
    if (el.hidden !== !pixel) el.hidden = !pixel
    if (!pixel) return
    el.style.setProperty('--floor-u', (pixel.u / 10).toFixed(2) + '%')
    el.style.setProperty('--floor-v', (pixel.v / 10).toFixed(2) + '%')
  }

  // An AR sample can serve several display refreshes. Re-check freshness
  // every draw, but project the same sample and anchors only once.
  let previous: (number | boolean | undefined)[] | null = null
  let room: SceneGraphSummary | null = null
  let until = 0
  let roomEpoch = -1
  let nextHint = 0
  let lastStatus = ''
  let hint = ''
  let scene: View['sceneGraph']
  let checked: Vec3 | null = null
  let stale = false
  function draw(state: FloorPreview | null, compact = false): Target | null {
    if (!state) {
      if (!layer.hidden) layer.hidden = true
      return null
    }
    const status = provider.trackingStatus()
    const frame = status === 'NORMAL' ? provider.floorView?.() ?? null : null
    const epoch = provider.getFrameEpoch?.() ?? 0
    const now = performance.now()
    if (!frame && (status !== lastStatus || now >= nextHint)) {
      hint = floorRecoveryHint(status, status === 'LIMITED' ? provider.getTrackingDiagnostics?.().reason : undefined)
      nextHint = now + 250
    }
    lastStatus = status
    const provisional = onPlace && state.aiming ? state.first : null
    if (scene !== provider.sceneGraph || roomEpoch !== epoch || now >= until || checked !== provisional) {
      roomEpoch = epoch
      scene = provider.sceneGraph
      room = scene?.snapshot() ?? null
      until = now + 200
      // Recheck point 1 when the measured floor is refitted, and immediately
      // on a tap. No extra raycast on intervening display refreshes.
      checked = provisional
      stale = !!(checked && room && !phoneFloorHit(room, epoch, checked))
    }
    const target: Target = stale && frame && !state.waiting
      ? { point: null, signal: 'blocked', label: 'Floor changed · Redo 1' }
      : floorTarget(frame, room, epoch, state, hint)
    const hidden = compact && (!frame || target.signal !== 'set')
    if (layer.hidden !== hidden) layer.hidden = hidden
    if (layer.dataset.signal !== target.signal) layer.dataset.signal = target.signal
    layer.classList.toggle('is-compact', compact)
    const noLabel = compact || !state.aiming
    if (label.hidden !== noLabel) label.hidden = noLabel
    if (reticle.hidden !== !state.aiming) reticle.hidden = !state.aiming
    if (tap) {
      const name = state.first ? 'Place point 2' : 'Place point 1'
      if (tap.getAttribute('aria-label') !== name) tap.setAttribute('aria-label', name)
      if (tap.disabled !== (target.signal !== 'ready')) tap.disabled = target.signal !== 'ready'
    }
    if (label.textContent !== target.label) label.textContent = target.label

    const end = state.aiming ? target.point : state.second
    // Just after confirming 1, the reticle is on top of its pin. Keep the
    // aiming dot legible until the two 12 cm floor rings no longer overlap.
    const overlapping = state.aiming && state.first && end &&
      Math.hypot(end.x - state.first.x, end.z - state.first.z) < 0.24
    const first = stale || overlapping ? null : state.first
    if (!frame || hidden || (!first && !end)) {
      label.classList.remove('is-above')
      if (previous) {
        pin(one, null); pin(two, null)
        for (const el of [origin, facing, direction]) el.removeAttribute('d')
        previous = null
      }
      return target
    }
    const { position: p, rotation: q } = frame.pose
    const k = frame.intrinsics
    const sample = [epoch, compact, state.aiming, p.x, p.y, p.z, q.x, q.y, q.z, q.w,
      k.width, k.height, k.fx, k.fy, k.cx, k.cy,
      first?.x, first?.y, first?.z, end?.x, end?.y, end?.z]
    const prior = previous
    if (prior && sample.every((v, i) => v === prior[i])) return target
    previous = sample
    const shape = floorDrawing(frame, first, end, compact)
    // As the phone tilts toward the second point the first pin often sits
    // just below the ring. Move the caption to the opposite side and leave
    // a small deadband at the horizontal centre to avoid flicker.
    if (!shape.first || shape.first.v < 475) label.classList.remove('is-above')
    else if (shape.first.v > 525) label.classList.add('is-above')
    pin(one, shape.first)
    pin(two, compact || state.aiming ? null : shape.end)
    origin.setAttribute('d', shape.origin)
    facing.setAttribute('d', shape.facing)
    direction.setAttribute('d', shape.arrow)
    return target
  }
  function readyToPlace(state: FloorPreview): boolean {
    until = 0
    return state.aiming && draw(state)?.signal === 'ready'
  }
  return { draw, readyToPlace }
}
