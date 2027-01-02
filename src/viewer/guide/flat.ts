import { replaySwing } from './designSwing.ts'
import { footprint, type Proposal } from './design.ts'
// Fallback for a browser with no WebGL2. Same data separation and same guide poses.
import { GuideMouth, type GuideName, type GuideActor } from '../guide-actor.ts'
import { el } from './dom.ts'
import type { Plan, Point } from './guideChannel.ts'
import type { Visit } from './spatialVisits.ts'

export function flatView(viewport: HTMLElement) {
  const body = el('div', 'sg-flat'),
    face = el('div', 'sg-face')
  const picture = el('canvas')
  picture.width = picture.height = 700
  picture.setAttribute('aria-label', 'Top view of the selected scan')
  const c = picture.getContext('2d')
  body.append(face, picture)
  viewport.prepend(body)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const mouth = new GuideMouth()
  let active: GuideName | undefined,
    prev = -1
  function frame(guide: GuideName, now: number, state: Parameters<GuideActor['update']>[2]) {
    if (active !== guide) {
      face.style.backgroundImage = 'url("/guides/' + guide + '.webp")'
      active = guide
    }
    const blink = !reduced.matches && now % 4600 < 110
    let tile = state.listening ? (blink ? 18 : 17) : state.thinking ? 19 : blink ? 16 : 0
    const levels = mouth.sample(state.audio, now, guide)
    if (state.audio) {
      const high = Math.max(...levels)
      tile = high > 0.12 ? levels.indexOf(high) : 0
    }
    if (prev !== tile) {
      face.style.backgroundPosition = (tile % 5) * 25 + '% ' + (Math.floor(tile / 5) * 100) / 3 + '%'
      prev = tile
    }
  }
  let pick: ((p: [number, number]) => void) | undefined
  function show(
    visit: Visit,
    plan: Plan | undefined,
    focus: string | null,
    proposal?: Proposal,
    points?: Point[],
    spot?: Point | null,
  ) {
    if (!c) return
    c.clearRect(0, 0, 700, 700)
    const marks = visit.objects.filter((o) => o.confirmed && o.positionM)
    const coords = plan ? plan.outlines.flat() : marks.map((o) => [o.positionM![0], o.positionM![2]])
    if (!coords.length) return
    const range = (i: number) => {
      const values = coords.map((p) => p[i])
      const min = Math.min(...values),
        max = Math.max(...values)
      return { mid: (min + max) / 2, size: max - min }
    }
    const x = range(0),
      z = range(1)
    const scale = 600 / Math.max(x.size, z.size, 1)
    const left = (v: number) => 350 + (v - x.mid) * scale,
      top = (v: number) => 350 + (v - z.mid) * scale
    picture.onclick = (e) => {
      const rect = picture.getBoundingClientRect()
      const world = (screen: number, mid: number) =>
        Math.round(((screen * 700 - 350) / scale + mid) * 1000) / 1000
      pick?.([
        world((e.clientX - rect.x) / rect.width, x.mid),
        world((e.clientY - rect.y) / rect.height, z.mid),
      ])
    }
    c.lineWidth = 8
    if (plan) {
      c.fillStyle = '#255560'
      c.strokeStyle = '#75f9d4'
      for (const path of plan.outlines) {
        c.beginPath()
        for (const [a, b] of path) c.lineTo(left(a), top(b))
        c.closePath()
        c.fill()
        c.stroke()
      }
      for (const segments of [plan.walls, plan.openings]) {
        c.strokeStyle = segments === plan.walls ? '#92c7de' : '#ffbc71'
        c.lineWidth = 14
        for (const [a, b, d, e] of segments) {
          c.beginPath()
          c.moveTo(left(a), top(b))
          c.lineTo(left(d), top(e))
          c.stroke()
        }
      }
      for (const swing of proposal?.report.swings ?? []) {
        const frame = replaySwing(swing, swing.door.travel)
        if (!frame) continue
        const {
          pivot: [a, b],
          heading,
          sign,
          door,
        } = swing
        c.beginPath()
        c.moveTo(left(a), top(b))
        c.arc(
          left(a),
          top(b),
          door.width * scale,
          heading,
          heading + (sign * door.travel * Math.PI) / 180,
          sign < 0,
        )
        c.closePath()
        c.fillStyle = '#ffd59744'
        c.fill()
        c.lineWidth = 2
        c.strokeStyle = '#ffdb9d'
        c.stroke()
        c.beginPath()
        c.moveTo(left(a), top(b))
        c.lineTo(left(frame.tip[0]), top(frame.tip[1]))
        c.lineWidth = 6
        c.stroke()
      }
      for (const item of proposal?.items ?? []) {
        const r = footprint(item)
        c.fillStyle = proposal?.report.conflicts.includes(item.id)
          ? '#ff9449'
          : item.id === proposal?.focus
            ? '#70fbd5'
            : '#69b4ff'
        c.fillRect(left(r.left), top(r.top), (r.right - r.left) * scale, (r.bottom - r.top) * scale)
      }
      for (const [i, [a, b]] of [...(points ?? []), ...(spot ? [spot] : [])].entries()) {
        const x = left(a),
          y = top(b)
        c.fillStyle = ['#ffe4a1', '#b1f4fc', '#eac4ff', '#75f9d4'][i]
        c.beginPath()
        c.arc(x, y, 21, 0, Math.PI * 2)
        c.fill()
        c.fillStyle = '#062333'
        c.font = 'bold 28px system-ui'
        c.textAlign = 'center'
        c.fillText(i === 3 ? 'G' : String(i + 1), x, y + 10)
      }
    } else
      for (const m of marks) {
        const [a, , b] = m.positionM!
        c.fillStyle = m.objectId === focus ? '#ffbc71' : '#75f9d4'
        c.beginPath()
        c.arc(left(a), top(b), 16, 0, 2 * Math.PI)
        c.fill()
      }
  }
  return {
    show,
    frame,
    onPick(fn: typeof pick) {
      pick = fn
    },
  }
}
