import { outline, footprint, label, type Anchor, type Space } from './model'
export function planMap(r: Space, selected?: Anchor, select?: (a: Anchor) => void) {
  const edge = outline(r)
  if (!edge.length) {
    const message = document.createElement('p')
    message.textContent = 'No plan yet. Open the editor to generate one.'
    return message
  }
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  const xs = edge.map((a) => a[0]),
    ys = edge.map((a) => a[1])
  const x = Math.min(...xs),
    y = Math.min(...ys),
    w = Math.max(...xs) - x,
    h = Math.max(...ys) - y
  const unit = Math.max(w, h) / 100
  svg.setAttribute('viewBox', [x - 5 * unit, y - 5 * unit, w + 10 * unit, h + 10 * unit].join(' '))
  svg.setAttribute('aria-label', r.name + ' floor plan')
  function shape(kind: 'polygon' | 'circle', coords: number[][], style: string, a?: Anchor) {
    const el = document.createElementNS(NS, kind)
    if (kind === 'polygon') el.setAttribute('points', coords.map((p) => p.join(',')).join(' '))
    else {
      el.setAttribute('cx', String(coords[0][0]))
      el.setAttribute('cy', String(coords[0][1]))
      el.setAttribute('r', String(unit * (a === selected ? 2 : 1.25)))
    }
    el.setAttribute('class', style + (a && a === selected ? ' selected' : ''))
    if (a && select && a.tag !== 'CEILING' && a.tag !== 'FLOOR') {
      const title = document.createElementNS(NS, 'title')
      title.textContent = label(a)
      el.append(title)
      el.setAttribute('role', 'button')
      el.setAttribute('aria-label', label(a))
      el.setAttribute('tabindex', '0')
      el.addEventListener('click', () => select(a))
      el.addEventListener('keydown', (e) => {
        if (e instanceof KeyboardEvent && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          select(a)
        }
      })
    }
    svg.append(el)
  }
  shape('polygon', edge, 'floor')
  for (const a of r.anchors.slice().sort((l, r) => Number(l === selected) - Number(r === selected))) {
    if ((a.tag === 'FLOOR' || a.tag === 'CEILING') && a !== selected) continue
    const p = footprint(r, a)
    if (a.role === 'surface') {
      if (a === selected || a.tag === 'DOOR_FRAME' || a.tag === 'WINDOW_FRAME') shape('polygon', p, 'line ' + a.tag, a)
    } else {
      if (p.length > 2) shape('polygon', p, 'item', a)
      shape('circle', [[a.center[0], a.center[2]]], 'pin', a)
    }
  }
  return svg
}

export function locateCamera(p: { x: number; z: number; degrees: number }) {
  const plan = document.querySelector<SVGSVGElement>('#minimap svg')
  if (!plan) return
  const direction = plan.querySelector('path.camera') ?? document.createElementNS('http://www.w3.org/2000/svg', 'path')
  const { width, height } = plan.viewBox.baseVal
  direction.setAttribute('class', 'camera')
  direction.setAttribute('aria-label', 'Your camera')
  direction.setAttribute('d', 'M 1 0 L -.8 -.65 L -.52 0 L -.8 .65 Z')
  direction.setAttribute(
    'transform',
    'translate(' + p.x + ' ' + p.z + ') rotate(' + p.degrees + ') scale(' + Math.max(width, height) * 0.048 + ')',
  )
  plan.append(direction)
}
