import { button, el } from './dom.ts'
import { usableGuideMarks } from '../guide-ar-room.ts'
import { anchorIssue, clearSpot, designAnchor, planPoints } from './designAnchor.ts'
import type { Design, Registration, designStore } from './design.ts'
import type { Plan, Point } from './guideChannel.ts'
import { insideFloor } from './roomStorage.ts'

export interface PlacementHost {
  source: string
  fromRoom(): Registration | undefined
  overhead(): void
  open(): boolean
  available(): boolean
}

export function placementTools(
  host: PlacementHost,
  store: ReturnType<typeof designStore>,
  editor: {
    record(): 'a' | 'b'
    plan(): Plan | undefined
    active(): boolean
    pending(): boolean
    refresh(): void
    update(registration: Registration | null): void
  },
) {
  let mode: 'points' | 'guide' | null = null
  let points: Point[] = []
  let message = ''
  let session: ReturnType<typeof designAnchor>
  let failed = false
  function end() {
    session?.dispose()
    session = undefined
  }
  function reset() {
    mode = null
    message = ''
    points = []
  }
  function clear() {
    reset()
    end()
    failed = false
  }
  function begin(task: typeof mode) {
    reset()
    mode = task
    editor.refresh()
    if (mode) host.overhead()
  }
  function apply(r: Registration | null) {
    reset()
    editor.update(r)
  }
  const picking = () => !!mode
  function prompt() {
    if (!mode) return ''
    return (
      message ||
      (mode === 'guide'
        ? 'Tap open floor for the guide.'
        : 'Tap floor point ' + (points.length + 1) + ' of 3.')
    )
  }
  function pick(p: Point | null) {
    const d = store.value(),
      plan = editor.plan()
    if (!mode || !d || !plan || !editor.active() || editor.pending() || store.busy()) return
    message = ''
    if (!p || !insideFloor(null, plan, p)) message = 'Choose a point on the floor outline.'
    else if (mode === 'guide') {
      if (!d.registration) return
      if (clearSpot(d.layouts[d.selected].items, p)) return apply({ ...d.registration, position: p })
      message = 'Keep the guide at least 25 cm from the proposed items.'
    } else if (points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.75)) {
      message = 'Pick points at least 75 cm apart.'
    } else if (points.length === 2) {
      const marks: Registration['marks'] = [points[0], points[1], p]
      if (usableGuideMarks(marks)) return apply({ marks, position: null })
      message = 'Pick a third point off the line. Make each side a different length.'
    } else points.push(p)
    editor.refresh()
  }
  function issue() {
    if (failed || store.conflict()) return 'Check the saved design in Memory. Reload before placing it again.'
    if (mode) return prompt()
    if (editor.pending()) return 'Finish your changes before placing this layout.'
    const d = store.value(),
      plan = editor.plan()
    if (!d || !plan || store.busy()) return 'Wait for Memory or reload this design.'
    return anchorIssue(d, plan) || (store.dirty() ? 'Save design before placing this layout.' : '')
  }
  function binding(focus?: string, furnished = false) {
    const plan = editor.plan()
    if (!plan || issue()) return
    end()
    const record = editor.record()
    session = designAnchor({
      store,
      source: host.source,
      plan,
      record,
      focus,
      furnished,
      current: () => editor.active() && record === editor.record() && editor.plan() === plan,
      invalidate: () => {
        failed = true
        editor.refresh()
      },
    })
    return session?.room
  }
  function view(d: Design, plan: Plan) {
    const section = el('div', 'sg-placement')
    const r = d.registration
    const controls = el('div', 'sg-row')
    const status = el(
      'p',
      'sg-helper',
      issue() ||
        (host.available()
          ? 'Check the numbered points in your room. Move the guide to save a spot for this design.'
          : 'Ready to open on an AR device. Choose this visit and option in Memory.'),
    )
    status.setAttribute('role', 'status')
    section.append(el('strong', '', 'Place this layout'), status, controls)
    if (mode) {
      if (mode === 'points' && points.length)
        controls.append(
          button('Undo point', () => {
            points.pop()
            message = ''
            editor.refresh()
          }),
        )
      controls.append(button('Cancel placement', () => begin(null)))
      return section
    }
    controls.append(button(r ? 'Replace floor points' : 'Set floor points', () => begin('points')))
    const copy = host.fromRoom()
    if (!r && copy && planPoints(plan, copy)) {
      controls.append(button('Use room points', () => apply(structuredClone(copy))))
    }
    if (r) {
      controls.append(button(r.position ? 'Move guide spot' : 'Set guide spot', () => begin('guide')))
      controls.append(button('Clear placement', () => apply(null)))
    }
    if (host.available()) {
      const open = button('View layout in AR', () => host.open())
      open.disabled = !!issue()
      open.className = 'sg-fill'
      section.append(open)
    }
    const help = el('details')
    help.append(
      el('summary', '', 'How floor points work'),
      el(
        'p',
        'sg-helper',
        'Pick three permanent floor features such as door jambs, well apart in a triangle with unequal sides. Save the design. Select the same features in order in your kitchen. A returning headset may need only two checks.',
      ),
      el(
        'p',
        'sg-helper',
        'All options for this visit share these points and the guide spot. Save any changes before leaving. Clearing placement leaves the separate 3D room and device anchors alone. Use Forget anchors in AR to remove device anchors.',
      ),
    )
    section.append(help)
    return section
  }
  return {
    view,
    prompt,
    pick,
    picking,
    binding,
    clear,
    end,
    issue,
    pins: () => (mode === 'points' ? points : (store.value()?.registration?.marks ?? [])),
    spot: () => (mode === 'points' ? null : (store.value()?.registration?.position ?? null)),
  }
}
