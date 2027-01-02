import { type Design, type DesignItem, type auditLayout } from './design.ts'
import { footprint } from './designFootprint.ts'
import { auditDoors, aperture, replaySwing, type Door, type Sweep } from './designSwing.ts'
import { floorArea, materialPacks, rollCount } from './designMaterials.ts'
import { button, el } from './dom.ts'
import type { Plan, Point } from './guideChannel.ts'

const cm = (v: number) => Math.round(v * 1000) / 10
const field = (label: string, control: HTMLElement) => {
  const row = el('label', '', label)
  row.append(control)
  return row
}
function numberInput(value: number | null, min: number, max: number) {
  const input = el('input')
  input.type = 'number'
  input.inputMode = 'decimal'
  input.step = 'any'
  input.min = String(min)
  input.max = String(max)
  input.required = true
  input.placeholder = 'Measure'
  input.value = value === null ? '' : String(value)
  return input
}
function choices(options: string[][], value: string, label: string) {
  const select = el('select')
  select.setAttribute('aria-label', label)
  for (const [v, text] of options) select.add(new Option(text, v))
  select.value = value
  return select
}

// The same contact events drive the 3D overlay, the plan and this scrubber.
function sketch(
  canvas: HTMLCanvasElement,
  plan: Plan,
  items: DesignItem[],
  opening: number,
  s?: Sweep,
  progress = 1,
) {
  const c = canvas.getContext('2d')
  if (!c) return
  const [x, z, a, b] = plan.openings[opening]
  const width = Math.hypot(a - x, b - z)
  const scale = 116 / Math.max(width, s?.door.width ?? 0, 0.2)
  const mid: Point = [(x + a) / 2, (z + b) / 2]
  const X = (v: number) => 300 + (v - mid[0]) * scale
  const Y = (v: number) => 193 + (v - mid[1]) * scale
  const point = ([x, z]: Point, r: number, ink: string) => {
    c.fillStyle = ink
    c.beginPath()
    c.arc(X(x), Y(z), r, 0, Math.PI * 2)
    c.fill()
  }
  c.clearRect(0, 0, 600, 386)
  const line = ([x, z]: Point, [a, b]: Point, color: string, w: number) => {
    c.beginPath()
    c.strokeStyle = color
    c.lineWidth = w
    c.moveTo(X(x), Y(z))
    c.lineTo(X(a), Y(b))
    c.stroke()
  }
  for (const path of plan.outlines) path.forEach((p, i) => line(p, path[(i + 1) % path.length], '#53978e', 3))
  for (const [x, z, a, b] of plan.walls) line([x, z], [a, b], '#7794a2', 9)
  const frame = s && replaySwing(s, progress * s.door.travel)
  if (s && frame) {
    c.beginPath()
    c.moveTo(X(s.pivot[0]), Y(s.pivot[1]))
    c.arc(
      X(s.pivot[0]),
      Y(s.pivot[1]),
      scale * s.door.width,
      s.heading,
      s.heading + (s.sign * s.door.travel * Math.PI) / 180,
      s.sign < 0,
    )
    c.closePath()
    c.fillStyle = '#ffc77e38'
    c.fill()
    c.strokeStyle = '#eebe7a'
    c.lineWidth = 2
    c.stroke()
  }
  for (const item of items) {
    const r = footprint(item)
    c.fillStyle = s?.contacts.some((hit) => hit.itemId === item.id) ? '#ff9365' : '#81b3ed'
    c.fillRect(X(r.left), Y(r.top), scale * (r.right - r.left), scale * (r.bottom - r.top))
  }
  line([x, z], [a, b], '#0b202b', 12)
  line([x, z], [a, b], '#e8b86d', 3)
  if (s && frame) {
    line(s.pivot, frame.tip, '#ffdc9c', 7)
    if (frame.contact) point(frame.contact.at, 9, '#fc5946')
  }
  for (const [label, p] of [
    ['A', [x, z]],
    ['B', [a, b]],
  ] as const) {
    point([...p], 18, '#122b36')
    c.fillStyle = '#f6fafc'
    c.textAlign = 'center'
    c.font = '600 23px system-ui'
    c.fillText(label, X(p[0]), Y(p[1]) + 8)
  }
}

type Report = ReturnType<typeof auditLayout>
export function doorControls(
  d: Design,
  plan: Plan,
  index: number,
  item: DesignItem | undefined,
  report: Report,
  select: (i: number) => void,
  save: (door: Door | null) => void,
  lock: (form: HTMLFormElement) => void,
  reset: () => void,
) {
  const section = el('details', 'sg-check')
  const layout = d.layouts[d.selected]
  const saved = layout.doors?.find((door) => door.opening === index)
  section.append(el('summary', '', 'Door swing · ' + (layout.doors?.length ?? 0) + ' reviewed'))
  if (!plan.openings.length) {
    section.append(
      el(
        'p',
        'sg-helper',
        'No openings on this plan. Mark a doorway in your plan before checking the swing.',
      ),
    )
    return section
  }
  const chooser = choices(
    plan.openings.map(([x, z, a, b], i) => [
      String(i),
      'Opening ' + (i + 1) + ' · ' + cm(Math.hypot(a - x, b - z)) + ' cm',
    ]),
    String(index),
    'Plan opening',
  )
  chooser.onchange = () => select(Number(chooser.value))
  const canvas = el('canvas')
  canvas.width = 600
  canvas.height = 386
  canvas.setAttribute('aria-label', 'Top view of the opening from A to B')
  const [x, z, a, b] = plan.openings[index]
  const planWidth = Math.hypot(a - x, b - z)
  if (!Number.isFinite(planWidth) || planWidth < 0.1 || planWidth > 6) {
    section.append(
      chooser,
      el('p', 'sg-helper', 'Check this opening on the plan. Its span must be between 10 and 600 cm.'),
    )
    if (saved) section.append(button('Clear doorway review', () => save(null)))
    return section
  }
  const form = el('form', 'sg-design-grid')
  const side = choices(
    [
      ['', 'Choose…'],
      ['left', 'Left of A → B'],
      ['right', 'Right of A → B'],
      ['slide', 'Sliding'],
    ],
    saved?.side ?? '',
    'Opens toward',
  )
  const hinge = choices(
    [
      ['', 'Choose…'],
      ['start', 'A'],
      ['end', 'B'],
    ],
    saved?.hinge ?? '',
    'Hinge end',
  )
  side.required = hinge.required = true
  const travel = numberInput(saved?.travel ?? 90, 1, 180)
  const height = numberInput(saved ? cm(saved.height) : null, 10, 600)
  const width = numberInput(cm(saved?.width ?? planWidth), 10, 600)
  const source = choices(
    [
      ['plan', 'Plan'],
      ['tape', 'Measured'],
    ],
    saved?.source ?? 'plan',
    'Width source',
  )
  const updateFields = () => {
    hinge.disabled = travel.disabled = side.value === 'slide'
    width.readOnly = source.value === 'plan'
    if (width.readOnly) width.value = String(cm(planWidth))
  }
  const draft = (): Door => ({
    opening: index,
    side: side.value as Door['side'],
    hinge: side.value === 'slide' ? 'start' : (hinge.value as Door['hinge']),
    travel: side.value === 'slide' ? 90 : travel.valueAsNumber,
    width: width.readOnly ? planWidth : width.valueAsNumber / 100,
    height: height.valueAsNumber / 100,
    source: source.value as Door['source'],
  })
  const output = el('p', 'sg-helper')
  const preview = el('div', 'sg-replay')
  function show(s?: Sweep) {
    sketch(canvas, plan, layout.items, index, s)
    preview.replaceChildren()
    output.textContent = 'Confirm the direction and measure the clear height. Left and right follow A → B.'
    if (!s) return
    if (s.door.side === 'slide')
      output.textContent = 'No swing. Verify the sliding track and panel overlap separately.'
    else {
      const slider = el('input')
      slider.type = 'range'
      slider.min = '0'
      slider.max = '100'
      slider.value = '100'
      slider.setAttribute('aria-label', 'Replay door travel')
      const replay = button('Replay', () => {
        const start = performance.now()
        const advance = (now: number) => {
          if (!slider.isConnected || slider.disabled) return
          slider.value = String(Math.min(100, Math.floor((now - start) / 15)))
          redraw()
          if (slider.valueAsNumber < 100) requestAnimationFrame(advance)
        }
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
          slider.value = slider.value === '100' ? '0' : '100'
          redraw()
        } else requestAnimationFrame(advance)
      })
      const redraw = () => {
        const fraction = slider.valueAsNumber / 100
        const frame = replaySwing(s, fraction * s.door.travel)!
        sketch(canvas, plan, layout.items, index, s, fraction)
        output.textContent =
          Math.round(frame.angle * 10) / 10 +
          '° · ' +
          (frame.contact
            ? (frame.contact.uncertain ? 'Check clearance near ' : 'Contact with ') + frame.contact.label
            : 'No contact with modeled items yet') +
          '. Verify the handle and door thickness.'
      }
      slider.oninput = redraw
      preview.append(slider, replay)
      redraw()
    }
    if (item) {
      const fit = aperture(s, layout.items, item, d.tolerance)
      const summary = el(
        'p',
        'sg-helper sg-wide',
        fit
          ? 'Upright ' +
              item.kind +
              ' · ' +
              cm(fit.gap) +
              ' cm clear width · ' +
              (fit.result === 'within'
                ? 'within dimensions'
                : fit.result === 'blocked'
                  ? 'too large'
                  : 'remeasure') +
              '. Check both approaches separately.'
          : 'Threshold uncertain. Check the plan, nearby doors and open panels.',
      )
      preview.append(summary)
    }
  }
  const apply = el('button', 'sg-fill sg-wide', 'Confirm doorway')
  apply.type = 'submit'
  const cancel = button('Cancel doorway changes', reset)
  cancel.className = 'sg-wide'
  cancel.hidden = true
  apply.disabled = !saved && (layout.doors?.length ?? 0) >= 12
  form.append(
    field('Opens toward', side),
    field('Hinge end', hinge),
    field('Travel (°)', travel),
    field('Door height (cm)', height),
    field('Width source', source),
    field('Door width (cm)', width),
    apply,
    cancel,
  )
  form.oninput = () => {
    lock(form)
    cancel.hidden = false
    updateFields()
    const door = draft()
    if (
      !side.value ||
      (!hinge.value && door.side !== 'slide') ||
      !height.validity.valid ||
      !width.validity.valid ||
      !travel.validity.valid ||
      !(door.width >= 0.1 && door.width <= 6)
    ) {
      show()
      return
    }
    const review = auditDoors(
      { ...layout, doors: [...(layout.doors ?? []).filter((entry) => entry.opening !== index), door] },
      plan,
      d.tolerance,
    )
    show(review.swings.find((s) => s.door.opening === index))
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    save(draft())
  }
  section.append(chooser, canvas, output, preview, form)
  if (saved) section.append(button('Clear doorway review', () => save(null)))
  updateFields()
  show(report.swings.find((s) => s.door.opening === index))
  return section
}

export function materialControls(plan: Plan) {
  const section = el('details', 'sg-check')
  const form = el('form', 'sg-design-grid')
  const mode = choices(
    [
      ['packs', 'Floor packs'],
      ['roll', 'Wall rolls'],
    ],
    'packs',
    'Material',
  )
  const room = choices(
    plan.outlines.map((_, i) => [String(i), 'Outline ' + (i + 1)]),
    '0',
    'Floor outline',
  )
  const checked = el('input')
  checked.type = 'checkbox'
  checked.required = true
  const confirm = el('label', 'sg-checked sg-wide', 'I verified the scale and measurements')
  confirm.prepend(checked)
  const result = el('p', 'sg-wide')
  result.setAttribute('role', 'status')
  const compute = el('button', 'sg-fill sg-wide', 'Estimate quantity')
  compute.type = 'submit'
  function build() {
    const rolls = mode.value === 'roll'
    const area = numberInput(
      rolls ? null : Math.round(floorArea(plan.outlines[Number(room.value)]) * 1000) / 1000,
      0.001,
      1e6,
    )
    const deduction = numberInput(rolls ? null : 0, 0, 1e6)
    const waste = numberInput(7, 0, 100)
    const unit = numberInput(null, 0.001, 1e5)
    const length = numberInput(null, 0.001, 1e3)
    form.replaceChildren(field('Material', mode))
    if (!rolls) form.append(field('Floor outline', room))
    form.append(
      field(rolls ? 'Wall span (m)' : 'Area (m²)', area),
      field(rolls ? 'Cut drop (m)' : 'Exclude (m²)', deduction),
      field(rolls ? 'Roll width (m)' : 'Pack (m²)', unit),
      field('Waste (%)', waste),
    )
    if (rolls) form.append(field('Roll length (m)', length))
    form.append(confirm, compute, result)
    checked.checked = false
    result.textContent = ''
    form.oninput = (e) => {
      if (e.target !== checked) checked.checked = false
      result.textContent = ''
    }
    form.onsubmit = (e) => {
      e.preventDefault()
      if (!checked.checked) return
      const a = area.valueAsNumber,
        b = deduction.valueAsNumber,
        w = waste.valueAsNumber,
        c = unit.valueAsNumber
      if (rolls) {
        const estimate = rollCount(a, b, c, length.valueAsNumber, w)
        result.textContent = estimate
          ? estimate.count +
            ' rolls · ' +
            estimate.strips +
            ' strips including waste · ' +
            estimate.yieldPerRoll +
            ' per roll. Include pattern repeat in the cut drop.'
          : 'Check the whole cut length. A strip must fit on one roll.'
      } else {
        const estimate = materialPacks(a, b, w, c)
        result.textContent = estimate
          ? estimate.count +
            ' packs · ' +
            estimate.net.toFixed(2) +
            ' m² net + ' +
            estimate.reserve.toFixed(2) +
            ' m² waste. Rounded up to whole packs.'
          : 'Check the excluded area and coverage.'
      }
    }
  }
  mode.onchange = room.onchange = build
  build()
  section.append(
    el('summary', '', 'Material estimate'),
    form,
    el(
      'p',
      'sg-helper',
      'This calculation stays in the tab. Check the outline and deductions before ordering.',
    ),
  )
  return section
}
