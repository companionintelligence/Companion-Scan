import { transformUV, type PairReview, type Survey, type UV } from './paired-plans.ts'

export interface MapLayers {
  overlay: boolean
  cameras: boolean
  walls: boolean
  marks: boolean
  objects: boolean
}

/** Every coordinate passed to this renderer is a number from a bounded survey.
 * User labels, object names and ids never enter SVG strings. */
export function planMaps(
  pair: [Survey, Survey],
  review: PairReview,
  layers: MapLayers,
  selected?: { side: number; photo: number },
) {
  const overlay = layers.overlay && !!review.fit
  const views = pair.map((walk, side) => {
    const fit = side ? review.fit : undefined
    const move = (p: UV) => transformUV(p, fit)
    const points = [...walk.rings.flat(), ...walk.walls.flat(), ...walk.positions.map((p) => p.uv)].map(move)
    const x = points.map((p) => p[0]),
      y = points.map((p) => p[1])
    const anchor = walk.anchor
    if (anchor) {
      const tip = move([
        anchor.position.x + 0.65 * anchor.forward.x,
        -anchor.position.z - 0.65 * anchor.forward.z,
      ])
      x.push(tip[0])
      y.push(tip[1])
    }
    if (!x.length) {
      x.push(0)
      y.push(0)
    }
    return {
      walk,
      move,
      left: Math.min(...x),
      right: Math.max(...x),
      bottom: Math.min(...y),
      top: Math.max(...y),
    }
  })
  const left = Math.min(...views.map((v) => v.left)),
    right = Math.max(...views.map((v) => v.right))
  const bottom = Math.min(...views.map((v) => v.bottom)),
    top = Math.max(...views.map((v) => v.top))
  const width = overlay ? 864 : 448,
    height = 320
  // Separate origins are centered independently until a rigid fit passes. For
  // both modes use one pixels-per-metre ratio, even on a partial phone floor.
  const spanX = review.fit ? right - left : Math.max(...views.map((v) => v.right - v.left))
  const spanY = review.fit ? top - bottom : Math.max(...views.map((v) => v.top - v.bottom))
  const scale = Math.min((width - 72) / Math.max(1.8, spanX), (height - 80) / Math.max(1.8, spanY))
  const unit = Math.pow(10, Math.ceil(Math.log10(28 / scale)))
  function draw(indices: number[]) {
    const v = views[indices[0]!]!
    const cx = review.fit ? (left + right) / 2 : (v.left + v.right) / 2
    const cy = review.fit ? (top + bottom) / 2 : (v.top + v.bottom) / 2
    const screen = ([x, y]: UV): UV => [width / 2 + (x - cx) * scale, (height - 14) / 2 - (y - cy) * scale]
    const html: string[] = []
    for (const side of indices) {
      const { walk, move } = views[side]!
      const project = (p: UV) => screen(move(p))
      html.push(`<g class="wp-side-${side}">`)
      for (const ring of walk.rings)
        html.push(
          `<polygon points="${ring.map(project).join(' ')}" fill="currentColor" fill-opacity=".10" stroke="currentColor" stroke-opacity=".48" stroke-dasharray="3 4"/>`,
        )
      if (layers.walls)
        walk.walls.forEach((wall, i) => {
          const match = review.walls?.matches.find((m) => (side ? m.second : m.first) === i)
          const color = review.walls && !match?.ok ? '#ffb574' : 'currentColor'
          const name =
            `Wall ${i + 1}` +
            (!review.walls
              ? ''
              : !match
                ? ' · no matching span'
                : ` · ${Math.round(match.error * 100)} cm apart · ${match.angle.toFixed(1)}°`)
          html.push(
            `<polyline data-wall="${i}" points="${wall.map(project).join(' ')}" stroke="${color}" stroke-width="${overlay && !side ? 8 : 4}" stroke-linecap="round"><title>${name}</title></polyline>`,
          )
        })
      if (layers.objects && Array.isArray(walk.plan?.objects)) {
        for (const o of walk.plan.objects.slice(0, 2000)) {
          if (
            !Number.isFinite(o?.u) ||
            !Number.isFinite(o?.v) ||
            Math.abs(o.u) > 1000 ||
            Math.abs(o.v) > 1000
          )
            continue
          const [x, y] = project([o.u, o.v])
          html.push(
            `<rect x="${x - 3}" y="${y - 3}" width="6" height="6" fill="currentColor" stroke="#061d25"/>`,
          )
        }
      }
      if (layers.cameras) {
        const line = walk.positions
          .map((p, i) => {
            const prev = walk.positions[i - 1]
            return (prev && prev.index + 1 === p.index ? 'L' : 'M') + project(p.uv).join(',')
          })
          .join('')
        html.push(
          `<path d="${line}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="${side ? '6 3' : 'none'}"/>`,
        )
        for (const { frame, uv, inside } of walk.positions) {
          const [x, y] = project(uv)
          const active = selected?.side === side && selected.photo === frame.index
          html.push(
            `<circle data-side="${side}" data-photo="${frame.index}" cx="${x}" cy="${y}" r="${active ? 7 : 4}" stroke="${active ? '#fff' : '#071c24'}" stroke-width="${active ? 3 : 1}" fill="${inside ? 'currentColor' : '#ffb574'}"><title>Photo ${frame.index + 1} · ${inside ? 'inside' : 'outside'}</title></circle>`,
          )
        }
      }
      const a = walk.anchor
      if (layers.marks && a) {
        const [p, q] = project([a.position.x, -a.position.z])
        const [u, v] = project([a.position.x + a.forward.x, -a.position.z - a.forward.z])
        const angle = (Math.atan2(v - q, u - p) * 180) / Math.PI
        const size = Math.max(28, Math.min(60, scale * 0.65))
        html.push(`<g pointer-events="none" transform="translate(${p} ${q})">
          <path transform="rotate(${angle})" d="M0 -2 H${size - 10} v-5 l10 7 -10 7 v-5 H0Z" fill="currentColor" stroke="#071c24"/>
          <circle r="${overlay && !side ? 15 : 11}" fill="#071c24" stroke="currentColor" stroke-width="2.5"/>
          <text y="4" text-anchor="middle" fill="currentColor" font-size="12" font-weight="700">A</text>
        </g>`)
      }
      html.push('</g>')
    }
    const grid = Math.min(unit, 1) * scale >= 16 ? Math.min(unit, 1) : unit
    const spacing = grid * scale
    const origin = screen([0, 0])
    const pattern = 'wr-grid-' + indices[0]
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${overlay ? 'Overlaid measured floors' : 'Measured floor of walk ' + (indices[0]! + 1)}">
      <defs><pattern id="${pattern}" x="${origin[0]}" y="${origin[1]}" patternUnits="userSpaceOnUse" width="${spacing}" height="${spacing}">
        <path d="M0 ${spacing} V0 H${spacing}" fill="none" stroke="#24404a" stroke-width="1.1"/>
      </pattern></defs>
      <rect width="100%" height="100%" fill="url(#${pattern})"/>
      ${html.join('')}
      <path d="M18 298 v5 h${spacing} v-5" stroke="#a7c7ca" stroke-width="2" fill="none"/>
      <text x="${28 + spacing}" y="307" fill="#c2dbdc" font-size="12">${grid} m</text>
    </svg>`
  }
  return overlay ? [draw([0, 1])] : views.map((v, i) => (v.walk.plan ? draw([i]) : ''))
}
