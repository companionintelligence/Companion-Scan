import { jamb, observedCrossing, sameDoor, type Crossing, type HomeDoor } from './home-door.ts'
import { distance, refine, transform, type Fit, type Link, type XZ } from './home-graph.ts'
import { readHomePhoto, visualPairs, type LoopView } from './home-loop.ts'
import { isUsablePose } from '../ar/scene-geometry.ts'

import type { Pose } from '../ar/provider.ts'
import type { ScenePlane, Vec3 } from '../world/types.ts'
import type { AcceptedView } from './room-photo-views.ts'

export interface HomeStep {
  room: number
  epoch: number
  timestampMs: number
  pose: Pose
  planes: readonly ScenePlane[]
  points?: readonly Vec3[]
  doorId?: string
}

export interface HomeStitchReport {
  rooms: { id: number; visits: number[] }[]
  doors: { from: number; to: number; widthM: number; x: number; z: number }[]
  corrections: { visit: number; x: number; z: number; yawRad: number }[]
  trails: { id: number; points: XZ[] }[]
  pending: number
  loops: number
  hint: string
}

const direction = (a: HomeDoor, b: HomeDoor) => (a.ux * b.ux + a.uz * b.uz < 0 ? -1 : 1)
const threshold = (from: number, to: number, a: HomeDoor, b: HomeDoor): Link => ({
  from,
  to,
  pairs: [-1, 1].map((k) => ({ a: jamb(a, k), b: jamb(b, k * direction(a, b)) })),
})

/** One continuous metric tracking segment. A manual room break always starts
 * a new visit. Never bridge a missing threshold with a visual match. */
export function createHomeStitch() {
  const visits = new Map<number, XZ>()
  const ids = new Map<number, number>()
  const doors: Crossing[] = []
  const trails = new Map<number, XZ[]>()
  const edges: Link[] = []
  let corrections = new Map<number, Fit>()
  const history: HomeStep[] = []
  const gallery: { visit: number; view: LoopView }[] = []
  let first: { link: Link; reference: LoopView; current: LoopView } | undefined
  let generation = 0,
    loops = 0,
    pending = 0,
    epoch = -1,
    closed = -1,
    startedAt = 0,
    reading = false
  let run: string | undefined
  const room = (n: number) => ids.get(n)!

  function reset() {
    generation++
    visits.clear()
    ids.clear()
    corrections.clear()
    trails.clear()
    doors.length = edges.length = history.length = gallery.length = 0
    first = undefined
    loops = pending = startedAt = 0
    epoch = closed = -1
    reading = false
    run = undefined
  }

  function report(): HomeStitchReport {
    const rooms = [...new Set(ids.values())].map((id) => ({
      id,
      visits: [...visits.keys()].filter((v) => room(v) === id),
    }))
    return {
      rooms,
      doors: doors.map(({ from, to, before, after }) => {
        const a = transform(before, corrections.get(from)!),
          b = transform(after, corrections.get(to)!)
        return {
          from: room(from),
          to: room(to),
          widthM: Math.min(before.widthM, after.widthM),
          x: (a.x + b.x) / 2,
          z: (a.z + b.z) / 2,
        }
      }),
      trails: [...trails].map(([visit, points]) => ({
        id: room(visit),
        points: points.map((p) => transform(p, corrections.get(visit)!)),
      })),
      corrections: [...corrections].map(([visit, t]) => ({ visit, ...t })),
      loops,
      pending,
      hint: pending
        ? 'Unconfirmed crossing. Check the floor and both sides of the opening.'
        : first
          ? 'Repeat another view of the same fixed features.'
          : loops
            ? 'Return matched in two views. Check the seams before using the plan.'
            : doors.length
              ? 'Revisit the first room and repeat two views of fixed features.'
              : '',
    }
  }

  // Proposals are transactional. A failed constraint may not partially rename
  // rooms, change an earlier correction, or connect a room to itself.
  function propose(links: Link[], aliases: [number, number][]) {
    const next = new Map(ids)
    for (const [a, b] of aliases) {
      const i = next.get(a)!,
        j = next.get(b)!
      for (const [v, id] of next) if (id === Math.max(i, j)) next.set(v, Math.min(i, j))
    }
    if (doors.some((d) => next.get(d.from) === next.get(d.to))) return false
    const solution = refine(visits, [...edges, ...links])
    if (!solution) return false
    for (const [visit, id] of next) ids.set(visit, id)
    edges.push(...links)
    corrections = solution
    return true
  }

  function join(c: Crossing) {
    const link = threshold(c.from, c.to, c.before, c.after)
    const previous = doors.find((d) => d.after.id === c.before.id)
    if (!previous) {
      if (!propose([link], [])) return false
      doors.push(c)
      return true
    }
    if (!sameDoor(previous.after, c.before)) return false
    const forward = c.direction * direction(previous.after, c.after) === previous.direction
    const a = forward ? previous.from : previous.to,
      b = forward ? previous.to : previous.from
    const ties = [link]
    if (a !== c.from) ties.push(threshold(a, c.from, forward ? previous.before : previous.after, c.before))
    ties.push(threshold(b, c.to, forward ? previous.after : previous.before, c.after))
    return propose(ties, [
      [a, c.from],
      [b, c.to],
    ])
  }

  function push(step: HomeStep) {
    const prior = history.at(-1)
    if (
      !Number.isSafeInteger(step.room) ||
      step.room < 1 ||
      !Number.isSafeInteger(step.epoch) ||
      step.epoch < 0 ||
      !Number.isFinite(step.timestampMs) ||
      !isUsablePose(step.pose)
    ) {
      reset()
      return report()
    }
    if (
      prior &&
      (step.epoch !== epoch ||
        prior.timestampMs >= step.timestampMs ||
        step.timestampMs - prior.timestampMs > 3000 ||
        prior.room > step.room)
    )
      reset()
    epoch = step.epoch
    if (!visits.has(step.room)) {
      if (visits.size >= 64) {
        pending = Math.max(1, pending)
        history.length = 0
        return report()
      }
      first = undefined
      startedAt = Date.now()
      trails.set(step.room, [])
      visits.set(step.room, { x: step.pose.position.x, z: step.pose.position.z })
      ids.set(step.room, step.room)
      corrections.set(step.room, { x: 0, z: 0, yawRad: 0 })
      if (history.length) {
        const crossing = observedCrossing(history, step)
        if (!crossing || !join(crossing)) pending++
      }
      history.length = 0
    }
    const path = trails.get(step.room)!
    const { x, z } = step.pose.position
    if (!path.length || distance(path[path.length - 1], { x, z }) > 0.15) {
      if (path.length >= 96) path.splice(0, path.length, ...path.filter((_, i) => i % 2 === 0))
      path.push({ x, z })
    }
    history.push({
      ...step,
      pose: { position: { ...step.pose.position }, rotation: { ...step.pose.rotation } },
    })
    if (history.length > 8) history.shift()
    return report()
  }

  function remember(visit: number, current: LoopView) {
    // Two copies of the same exposure are never two independent checks.
    if (
      current.features.length < 12 ||
      gallery.some((g) => g.visit === visit && g.view.fingerprint === current.fingerprint)
    )
      return
    if (visit !== closed && !pending) {
      const matches = gallery
        .filter((g) => g.visit <= visit - 2 && distance(g.view.camera, current.camera) <= 1.1)
        .sort((a, b) => distance(a.view.camera, current.camera) - distance(b.view.camera, current.camera))
        .slice(0, 8)
        .flatMap(({ visit: from, view }) => {
          const pairs = visualPairs(view, current)
          return pairs ? [{ link: { from, to: visit, pairs }, reference: view, current }] : []
        })
      if (new Set(matches.map((m) => room(m.link.from))).size > 1) first = undefined
      else if (matches.length) {
        const second = matches.find(
          (m) =>
            first &&
            m.link.from === first.link.from &&
            distance(m.reference.camera, first.reference.camera) >= 0.22 &&
            distance(current.camera, first.current.camera) >= 0.22,
        )
        if (!first) first = matches[0]
        else if (second) {
          if (propose([first.link, second.link], [[second.link.from, visit]])) {
            loops++
            closed = visit
          }
          first = undefined
        }
      }
    }
    if (gallery.filter((g) => g.visit === visit).length < 16 && gallery.length < 160)
      gallery.push({ visit, view: current })
  }

  async function photo(view: AcceptedView, jpeg: Blob) {
    const step = history.at(-1)
    if (
      !step ||
      reading ||
      !view.arRunId ||
      (run && view.arRunId !== run) ||
      view.epoch !== epoch ||
      !isUsablePose(view.pose) ||
      !view.capturedAt ||
      view.capturedAt < startedAt ||
      view.capturedAt > Date.now() + 250 ||
      distance(view.pose.position, step.pose.position) > 1.2 ||
      (view.scaleMode !== 'native-metric' && view.scaleMode !== 'webxr-metric')
    )
      return
    run = view.arRunId
    reading = true
    const token = generation
    try {
      const shot = await readHomePhoto(view, jpeg, step)
      if (shot && token === generation && step.room === history.at(-1)?.room) remember(step.room, shot)
    } catch {
      // Image decoding and missing browser canvas APIs must never interrupt capture or saving.
    } finally {
      if (token === generation) reading = false
    }
  }

  // A small preview at shutter time, with no descriptors or live references.
  function snapshot(frameEpoch: number) {
    if (epoch !== frameEpoch || epoch < 0) return
    const graph = report()
    for (const trail of graph.trails) {
      const stride = Math.ceil(trail.points.length / 12)
      trail.points = trail.points.filter((_, i, points) => i % stride === 0 || i === points.length - 1)
    }
    return graph
  }

  return { push, report, photo, reset, snapshot }
}

/** The measured camera track, broken at every boundary. Never draw a route
 * between nearby endpoints. Only checked crossings get a doorway marker. */
export function homeStitchSketch(doc: Document, report: HomeStitchReport): SVGSVGElement | DocumentFragment {
  if (report.trails.length < 2) return doc.createDocumentFragment()
  const ns = 'http://www.w3.org/2000/svg'
  const root = doc.createElementNS(ns, 'svg')
  root.setAttribute('viewBox', '0 0 252 100')
  root.setAttribute('width', '100%')
  root.setAttribute('height', '100')
  root.setAttribute('role', 'img')
  root.setAttribute('aria-label', 'Camera path by room. Rings show confirmed crossings.')
  const points = [...report.trails.flatMap((t) => t.points), ...report.doors]
  const xs = points.map((p) => p.x),
    zs = points.map((p) => p.z)
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs),
    maxZ = Math.max(...zs)
  const scale = Math.min(226 / Math.max(0.2, maxX - minX), 74 / Math.max(0.2, maxZ - minZ))
  const x = (p: XZ) => 126 + (p.x - (minX + maxX) / 2) * scale
  const y = (p: XZ) => 50 + (p.z - (minZ + maxZ) / 2) * scale
  const labels = new Map<number, XZ>()
  for (const { id, points } of report.trails) {
    const path = doc.createElementNS(ns, 'polyline')
    path.setAttribute('points', points.map((p) => x(p) + ',' + y(p)).join(' '))
    path.setAttribute('stroke', id % 2 ? '#72d6cf' : '#a1bdf9')
    path.setAttribute('stroke-width', '2.5')
    path.setAttribute('fill', 'none')
    root.append(path)
    if (!labels.has(id)) labels.set(id, points[Math.floor(points.length / 2)])
  }
  for (const p of report.doors) {
    const ring = doc.createElementNS(ns, 'circle')
    ring.setAttribute('cx', String(x(p)))
    ring.setAttribute('cy', String(y(p)))
    ring.setAttribute('r', '4')
    ring.setAttribute('fill', '#132325')
    ring.setAttribute('stroke', '#72d6cf')
    ring.setAttribute('stroke-width', '2')
    root.append(ring)
  }
  for (const [id, p] of labels) {
    const text = doc.createElementNS(ns, 'text')
    text.setAttribute('x', String(x(p)))
    text.setAttribute('y', String(y(p) + 4))
    text.setAttribute('font-size', '12')
    text.setAttribute('font-weight', 'bold')
    text.setAttribute('stroke', '#132325')
    text.setAttribute('stroke-width', '3')
    text.setAttribute('paint-order', 'stroke')
    text.setAttribute('text-anchor', 'middle')
    text.setAttribute('fill', '#fff')
    text.textContent = String(id)
    root.append(text)
  }
  return root
}
