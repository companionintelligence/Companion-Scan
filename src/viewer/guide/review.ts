import { Group } from 'three'
import { button, el } from './dom.ts'
import { receiveSelection, reviewOrigin, type VisitSelection } from './visitSelection.ts'
import { roomLabel, isUploadTime } from './spatialVisits.ts'
import type { Plans } from './guideChannel.ts'
import type { Turn } from './guideDialogue.ts'
import { mountGuide } from './panel.ts'
import { flatView } from './flat.ts'
import { stage } from './stage.ts'

export function openReview() {
  const source = reviewOrigin(location.hash)
  const saved = new URLSearchParams(location.search).get('voiceReview') === '1'
  const app = document.getElementById('app')!
  const canvas = document.getElementById('viewer-canvas') as HTMLCanvasElement
  const viewport = document.getElementById('viewport')!
  const toolbar = document.getElementById('top-toolbar')!
  const logo = toolbar.querySelector('svg')!
  document.body.className = 'sg-editor'
  document.documentElement.removeAttribute('data-left')
  document.title = 'Memory · Companion Scan Editor'
  const message = el('section', 'sg-prompt')
  const done = button('End review', () => channel?.close())
  toolbar.replaceChildren(logo, el('strong', '', 'Companion Scan'), el('span', '', 'Editor'), done)
  document.body.replaceChildren(app)
  app.replaceChildren(toolbar, message)
  let dispose: (() => void) | undefined
  function ended() {
    dispose?.()
    dispose = undefined
    done.remove()
    message.replaceChildren(
      el('h1', '', 'This review has ended.'),
      el('p', '', 'Return to Memory and choose the visits again. Check the last saved message before resending.'),
    )
    app.replaceChildren(toolbar, message)
  }
  if (!source || !window.opener || window.top !== window) {
    ended()
    return
  }
  const channel = receiveSelection(
    source,
    (selection) => {
      dispose = draw(selection, () => channel.close())
    },
    ended,
    saved,
  )
  const open = button('Open in Scan', () => {
    if (channel.confirm()) message.replaceChildren(el('p', '', 'Opening the selected visits…'))
  })
  open.className = 'sg-fill'
  message.append(
    el('span', 'sg-kicker', 'MEMORY  /  PRIVATE REVIEW'),
    el('h1', '', 'Open two visits in the editor?'),
    el('p', '', 'Check that this is your Memory site.'),
    el('strong', 'sg-source', source),
    el(
      'p',
      '',
      saved
        ? 'Your plans and guide conversation stay in Memory. Sending a message saves it and the reply there.'
        : 'The guide conversation stays in this tab.',
    ),
    el('p', '', 'Keep Memory open. Leaving this review clears its contents from the editor.'),
    open,
  )
  function draw(selection: VisitSelection, exit: () => void) {
    const { pair, focus } = selection
    const root = new Group()
    let record: Turn['record'] = focus?.record ?? 'a'
    let point = focus?.objectId ?? null
    let plans: Plans | undefined
    let planMode = true,
      moving = false
    let previous = ''
    const header = el('div', 'sg-title')
    header.append(el('strong', '', roomLabel(pair.before)), el('span', '', 'Memory · Review only'))
    toolbar.replaceChildren(logo, el('strong', '', 'Scan Editor'), header, done)
    const actions = el('div', 'sg-toolbar')
    const info = el('span', 'sg-time')
    const buttons = el('div', 'sg-row')
    const a = button('Record A', () => pick('a')),
      b = button('Record B', () => pick('b'))
    const plan = button('Scan plan', () => {
      planMode = true
      paint()
    })
    const marks = button('Reviewed points', () => {
      planMode = false
      paint()
    })
    const help = el('p', 'sg-help')
    const objects = el('div', 'sg-objects')
    const panel = el('aside')
    panel.setAttribute('aria-label', 'Room guide')
    const remount = el('div', 'sg-work')
    canvas.setAttribute('aria-label', 'Scan editor. Drag to orbit, scroll or pinch to zoom.')
    viewport.replaceChildren(canvas, help, objects)
    buttons.append(a, b, plan, marks)
    actions.append(buttons, info)
    remount.append(viewport, panel)
    app.replaceChildren(toolbar, actions, remount)
    let stage3d: ReturnType<typeof stage> | undefined
    try {
      stage3d = stage(canvas, root)
    } catch {
      canvas.hidden = true
    }
    const flat = stage3d ? undefined : flatView(viewport)
    const follow = button('Face guide', () => stage3d?.meet())
    const reset = button('Fit room', () => stage3d?.home())
    const move = button('Move guide', () => {
      moving = !moving
      move.setAttribute('aria-pressed', String(moving))
      advice()
    })
    const controls = el('div', 'sg-row sg-controls')
    controls.append(reset, follow, move)
    if (stage3d) viewport.append(controls)
    canvas.onpointerdown = (e) => {
      if (!moving || !e.isPrimary || e.button !== 0) return
      stage3d?.place(e)
      moving = false
      move.setAttribute('aria-pressed', 'false')
      advice()
    }
    function pick(next: Turn['record']) {
      record = next
      paint()
    }
    function advice() {
      help.textContent = !stage3d
        ? 'Top view · 3D unavailable on this device.'
        : moving
          ? 'Tap a place on the grid for the guide.'
          : plans && planMode
            ? 'Saved scan outline · wall heights are illustrative.'
            : 'Reviewed points · separate from the floor sketch.'
    }
    function paint() {
      const visit = record === 'a' ? pair.before : pair.after
      const planHere = planMode ? plans?.[record === 'a' ? 0 : 1] : undefined
      info.textContent =
        (isUploadTime(visit) ? 'Uploaded ' : 'Captured ') + new Date(visit.observedAt).toLocaleString()
      for (const [btn, on] of [
        [a, record === 'a'],
        [b, record === 'b'],
        [plan, !!planHere],
        [marks, !planHere],
      ] as const)
        btn.setAttribute('aria-pressed', String(on))
      plan.disabled = !plans
      objects.replaceChildren()
      if (!planHere)
        for (const o of visit.objects.filter((o) => o.confirmed && !!o.positionM)) {
          const mark = button(o.label, () => {
            point = o.objectId
            paint()
          })
          mark.setAttribute('aria-pressed', String(point === o.objectId))
          objects.append(mark)
        }
      advice()
      flat?.show(visit, planHere, point)
      stage3d?.show(visit, planHere, point)
    }
    paint()
    let planStamp = ''
    const guide = mountGuide({
      panel,
      root,
      selection,
      exit,
      current: selection.current,
      portrait: flat?.frame,
      focus: () => ({ record, objectId: point }),
      saved(next, last) {
        const stamp = JSON.stringify(next ?? null)
        const changed = stamp !== planStamp
        planStamp = stamp
        plans = next
        if (last && last.id !== previous) {
          previous = last.id
          record = last.record
          point = last.objectId
          paint()
        } else if (changed) paint()
      },
    })
    let before = performance.now(),
      frame = 0
    function tick(now: number) {
      if (!selection.current()) return
      if (!guide.immersive()) {
        guide.frame(now, Math.min(0.1, (now - before) / 1000))
        stage3d?.frame()
      }
      before = now
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      guide.dispose()
      stage3d?.dispose()
      canvas.onpointerdown = null
      toolbar.replaceChildren(logo, el('strong', '', 'Scan Editor'))
      remount.replaceChildren()
      viewport.replaceChildren()
    }
  }
}
