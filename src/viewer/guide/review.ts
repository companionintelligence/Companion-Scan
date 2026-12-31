import { planAttachment } from './plan-attach.ts'
import { designPanel } from './designPanel.ts'
import { Group } from 'three'
import { button, el } from './dom.ts'
import { receiveSelection, reviewOrigin, type VisitSelection } from './visitSelection.ts'
import { roomLabel, isUploadTime } from './spatialVisits.ts'
import type { Plans } from './guideChannel.ts'
import type { Turn } from './guideDialogue.ts'
import { mountGuide } from './panel.ts'
import { flatView } from './flat.ts'
import { roomTools } from './roomTools.ts'
import { stage } from './stage.ts'

export function openReview() {
  const source = reviewOrigin(location.hash)
  const saved = new URLSearchParams(location.search).get('voiceReview') === '1'
  const withDesign = saved && new URLSearchParams(location.search).get('designReview') === '1'
  const withRoom = saved && new URLSearchParams(location.search).get('roomReview') === '1'
  const app = document.getElementById('app')!
  const canvas = document.getElementById('viewer-canvas') as HTMLCanvasElement
  const viewport = document.getElementById('viewport')!
  const toolbar = document.getElementById('top-toolbar')!
  const logo = toolbar.querySelector<HTMLImageElement>('.editor-symbol')!
  logo.alt = ''
  document.body.className = 'sg-editor'
  document.documentElement.removeAttribute('data-left')
  document.title = 'Memory · Companion Scan Editor'
  const message = el('section', 'sg-prompt')
  let attached = false
  let canEnd = () => true
  const done = button('End review', () => {
    if (canEnd()) channel?.close()
  })
  toolbar.replaceChildren(logo, el('strong', '', 'Companion Scan'), el('span', '', 'Editor'), done)
  document.body.replaceChildren(app)
  app.replaceChildren(toolbar, message)
  let dispose: (() => void) | undefined
  function ended() {
    dispose?.()
    dispose = undefined
    done.remove()
    message.replaceChildren(
      el('h1', '', attached ? 'Floor plans saved' : 'This review has ended.'),
      el(
        'p',
        '',
        attached
          ? 'Return to Memory and reopen these visits to use your plans with fresh access.'
          : 'Return to Memory and choose the visits again. Check the last saved message before resending.',
      ),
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
    withRoom,
    withDesign,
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
    ...(withDesign
      ? [
          el(
            'p',
            '',
            'What if is on. You can save private layouts for each plan. Design questions and answers stay in this tab.',
          ),
        ]
      : []),
    ...(withRoom
      ? [
          el(
            'p',
            '',
            'Room access is on. This editor can read and save room surfaces, alignment marks and guide positions for each visit. Raw photos and camera feeds stay out of Memory.',
          ),
        ]
      : []),
    el('p', '', 'Keep Memory open. Leaving this review clears its contents from the editor.'),
    open,
  )
  function draw(selection: VisitSelection, exit: () => void) {
    const { pair, focus } = selection
    const root = new Group()
    let record: Turn['record'] = focus?.record ?? 'a'
    let point = focus?.objectId ?? null
    let plans: Plans | undefined
    let view: 'plan' | 'model' | 'points' = 'plan'
    let moving = false
    let tip = ''
    let design: ReturnType<typeof designPanel> | undefined
    let setup: ReturnType<typeof roomTools> | undefined
    let available = false
    const attachment = selection.dialogue && planAttachment(selection, selection.dialogue, {
      plans: () => plans,
      blocked: () => !!design?.active() || !!setup?.locked() || inAR(),
      saved() {
        attached = true
        exit() // A changed plan needs a fresh design grant from Memory.
      },
    })
    const selectedPlan = () => plans?.[record === 'a' ? 0 : 1]
    let previous = ''
    const header = el('div', 'sg-title')
    header.append(
      el('strong', '', roomLabel(pair.before)),
      el(
        'span',
        '',
        selection.dialogue?.room || selection.dialogue?.design ? 'Memory · Private' : 'Memory · Review only',
      ),
    )
    const shortTime = el('span', 'sg-short-time')
    toolbar.replaceChildren(logo, el('strong', '', 'Scan Editor'), header, shortTime, done)
    const actions = el('div', 'sg-toolbar')
    const info = el('span', 'sg-time')
    function group(label: string, className: string) {
      const bar = el('div', 'sg-row ' + className)
      bar.setAttribute('role', 'group')
      bar.setAttribute('aria-label', label)
      return bar
    }
    const records = group('Visit', 'sg-records')
    const views = group('Room view', 'sg-views')
    const a = button('Record A', () => pick('a')),
      b = button('Record B', () => pick('b'))
    const whatIf = button('What if', () => {
      if (!design || !plans || setup?.locked() || guide.arPending()) return
      if (design.active()) {
        if (!leaveDesign()) return
      } else {
        view = 'plan'
        guide.designing(true)
        design.start()
      }
      paint()
      panel.scrollTop = 0
    })
    whatIf.hidden = true
    function leaveDesign(force = false) {
      if (!design?.active()) return true
      if (!force && !design.abandon()) return false
      design.close()
      root.visible = true
      guide.designing(false)
      return true
    }
    const plan = button('Scan plan', () => {
      if (!leaveDesign()) return
      view = 'plan'
      paint()
    })
    const model = button('3D room', () => {
      if (!leaveDesign()) return
      view = 'model'
      paint()
    })
    model.hidden = true
    const marks = button('Reviewed points', () => {
      if (!leaveDesign()) return
      view = 'points'
      paint()
    })
    const help = el('p', 'sg-help')
    const objects = el('div', 'sg-objects')
    const panel = el('aside')
    panel.setAttribute('aria-label', 'Room guide')
    const remount = el('div', 'sg-work')
    canvas.setAttribute('aria-label', 'Scan editor. Drag to orbit, scroll or pinch to zoom.')
    const scene = el('section', 'sg-scene')
    scene.setAttribute('aria-label', 'Visit preview')
    const footer = el('div', 'sg-camera-bar')
    viewport.replaceChildren(canvas, objects)
    records.append(a, b)
    views.append(plan, marks, model, whatIf)
    actions.append(records, views, info)
    help.setAttribute('role', 'status')
    scene.append(viewport, footer)
    remount.append(scene, panel)
    app.replaceChildren(toolbar, actions, remount)
    let stage3d: ReturnType<typeof stage> | undefined
    try {
      stage3d = stage(canvas, root)
    } catch {
      canvas.hidden = true
    }
    const flat = stage3d ? undefined : flatView(viewport)
    function showCamera(mode: 'meet' | 'home' | 'overhead') {
      // Short landscape displays scroll the viewport and panel together.
      remount.scrollTop = 0
      stage3d?.[mode]()
    }
    const follow = button('Face guide', () => showCamera('meet'))
    const reset = button('Fit room', () => showCamera('home'))
    const move = button('Move guide', () => {
      if (setup?.savedSpot()) {
        setup.move()
        return
      }
      moving = !moving
      move.setAttribute('aria-pressed', String(moving))
      advice()
    })
    const overhead = button('Top view', () => showCamera('overhead'))
    const controls = group('Camera and guide', 'sg-controls')
    controls.append(reset, overhead, follow, move)
    footer.append(help)
    if (stage3d) footer.append(controls)
    let press: { x: number; y: number; id: number } | undefined
    canvas.onpointerdown = (e) => {
      press = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : undefined
    }
    canvas.onpointercancel = () => {
      press = undefined
    }
    canvas.onpointerup = (e) => {
      const down = press
      press = undefined
      if (!down || down.id !== e.pointerId || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return
      if (design?.placing() && stage3d) {
        design.pick(stage3d.groundPoint(e))
        return
      }
      if (setup?.picking() && stage3d) {
        setup.pick(stage3d.groundPoint(e))
        drawPins()
        return
      }
      if (!moving) return
      stage3d?.place(e)
      moving = false
      move.setAttribute('aria-pressed', 'false')
      advice()
    }
    function pick(next: Turn['record']) {
      if (next === record || setup?.locked() || guide.arPending()) return
      const resume = !!design?.active()
      if (!leaveDesign()) return
      record = next
      if (resume) {
        guide.designing(true)
        design?.start()
      }
      view = 'plan'
      setup?.change()
      paint()
    }
    function advice() {
      if (design?.active()) {
        help.textContent =
          design.anchor?.prompt() ||
          (design.placing()
            ? 'Tap the plan to move the selected item.'
            : design.furnished()
              ? 'What if · Illustrative finishes. Orange marks conflicts. Gold panels show clearance.'
              : 'What if · Proposed only. Orange highlights possible conflicts.')
        return
      }
      help.textContent =
        tip ||
        (view === 'model'
          ? setup?.mesh()?.origin === 'headset'
            ? 'Headset capture · separate from the original upload.'
            : 'Imported room · independent of reviewed points.'
          : !stage3d
            ? 'Top view · 3D unavailable on this device.'
            : moving
              ? 'Tap a place on the grid for the guide.'
              : plans && view === 'plan'
                ? 'Saved scan outline · wall heights are illustrative.'
                : 'Reviewed points · separate from the floor sketch.')
    }
    function drawPins() {
      if (design?.active()) {
        stage3d?.mark(design.anchor?.pins() ?? [], design.anchor?.spot() ?? null, true)
        return
      }
      const r = setup?.frame()
      if (!stage3d || !setup || view === 'points' || (view === 'plan' && setup.mesh())) return
      stage3d.mark(setup.marks(), r?.position ?? null)
    }
    function block() {
      const locked = !!setup?.locked()
      const editing = !!design?.active()
      whatIf.hidden = !plans || !design
      if (attachment) attachment.launch.disabled = locked || editing || inAR()
      whatIf.disabled = locked
      whatIf.setAttribute('aria-pressed', String(editing))
      if (setup) setup.box.hidden = editing
      a.disabled = b.disabled = locked
      model.disabled = marks.disabled = locked
      plan.disabled = locked || !plans
      move.hidden = editing
      overhead.hidden = !editing
      move.disabled = locked || editing
      move.textContent = setup?.savedSpot() ? 'Move saved guide' : 'Move guide'
      controls.hidden = !!setup?.editing() || !!design?.anchor?.picking()
      shortTime.hidden = info.hidden = !!setup?.picking() || !!design?.anchor?.picking()
    }
    function paint() {
      moving = false
      move.setAttribute('aria-pressed', 'false')
      const mesh = view === 'model' ? setup?.mesh() : undefined
      if (view === 'model' && !mesh) view = 'plan'
      model.hidden = !setup?.mesh()
      const visit = record === 'a' ? pair.before : pair.after
      const planHere = view === 'plan' ? selectedPlan() : undefined
      shortTime.textContent = info.textContent =
        (isUploadTime(visit) ? 'Uploaded ' : 'Captured ') + new Date(visit.observedAt).toLocaleString()
      for (const [btn, on] of [
        [a, record === 'a'],
        [b, record === 'b'],
        [plan, !!planHere && !design?.active()],
        [marks, !planHere && !mesh],
        [model, !!mesh],
      ] as const)
        btn.setAttribute('aria-pressed', String(on))
      block()
      objects.replaceChildren()
      if (!planHere && !mesh)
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
      stage3d?.show(visit, planHere, point, mesh ?? undefined)
      if (!design?.active()) drawPins()
      drawProposal()
    }
    function drawProposal() {
      const snapshot = view === 'plan' ? design?.snapshot() : undefined
      if (design?.active()) {
        drawPins()
        if (!inAR()) root.visible = !design.anchor?.picking()
      }
      stage3d?.propose(snapshot)
      if (flat && view === 'plan' && plans)
        flat.show(
          record === 'a' ? pair.before : pair.after,
          selectedPlan(),
          point,
          snapshot,
          design?.anchor?.pins(),
          design?.anchor?.spot(),
        )
      block()
      advice()
    }
    let inAR: () => boolean = () => false
    paint()
    let planStamp = ''
    if (selection.dialogue?.room && stage3d) {
      setup = roomTools({
        source: source!,
        api: selection.dialogue.room,
        current: selection.current,
        record: () => record,
        plan: selectedPlan,
        guideVisible: (on) => {
          root.visible = on
        },
        overhead: () => showCamera('overhead'),
        hint: (value) => {
          tip = value ?? ''
          block()
          advice()
        },
        draw: (mode) => {
          if (mode && !design?.active()) view = mode
          if (mode) design?.refreshPlacement()
          paint()
        },
        capture: (c, end) => guide.capture(c, end),
      })
    }
    const guide = mountGuide({
      ...(setup && {
        room: () => (design?.active() ? design.enter() : setup?.binding()),
        roomAccess: () =>
          design?.active() ? !!design.anchor && !design.anchor.issue() : !!setup?.canEnterAR(),
        roomWarning: () => (design?.active() ? design.anchor?.issue() : undefined),
        roomActive: (on: boolean) => {
          if (design?.active()) design.setActive(on)
          setup?.setActive(on)
          if (!on && design?.active()) drawProposal()
        },
        roomSupport: (ok: boolean) => {
          available = ok
          setup?.setXR(ok)
          design?.refreshPlacement()
        },
      }),
      panel,
      root,
      selection,
      exit,
      current: selection.current,
      portrait: flat?.frame,
      designAnswer: (guide, q) => (design?.active() ? design.answer(guide, q) : undefined),
      focus: () => ({ record, objectId: point }),
      saved(next, last, ready) {
        if (attachment) {
          attachment.launch.hidden = !ready
          attachment.launch.textContent = next ? 'Replace floor plans' : 'Add floor plans'
        }
        if (!ready) return
        const stamp = JSON.stringify(next ?? null)
        const changed = stamp !== planStamp
        if (changed && design?.active()) leaveDesign(true)
        planStamp = stamp
        if (changed) plans = next
        const followTurn = last && last.id !== previous
        if (followTurn) previous = last.id
        if (design?.active()) return
        if (last && followTurn && !setup?.locked() && !inAR()) {
          if (record !== last.record) view = 'plan'
          record = last.record
          point = last.objectId
        }
        if (changed || followTurn) {
          setup?.change()
          paint()
        }
      },
    })
    inAR = guide.arPending
    if (setup) {
      panel.querySelector('.sg-head')?.after(setup.box)
    } else if (selection.dialogue?.room) {
      panel.prepend(
        el(
          'p',
          'sg-helper',
          'Room models and anchoring need WebGL. You can still review plans and use voice.',
        ),
      )
    }
    if (attachment) panel.querySelector('.sg-head')?.after(attachment.launch)
    if (selection.dialogue?.design) {
      design = designPanel({
        webgl: !!stage3d,
        api: selection.dialogue.design,
        visit: () => record === 'a' ? pair.before : pair.after,
        ...(selection.dialogue.room && {
          placement: {
            source: source!,
            available: () => available,
            open: () => guide.capture(),
            overhead: () => showCamera('overhead'),
            fromRoom: () => {
              const room = setup?.frame()
              if (!room?.marks || room.mesh || !setup?.canEnterAR()) return
              return { marks: room.marks, position: room.position }
            },
          },
        }),
        current: selection.current,
        plan: selectedPlan,
        record: () => record,
        update: () => {
          // A reply may quote a private decision note or a now-obsolete measurement.
          guide.clearDesignAnswer()
          drawProposal()
        },
      })
      panel.querySelector('[role=group]')?.after(design.box)
      if (!design.box.parentNode) panel.prepend(design.box)
      canEnd = () => !design?.active() || design.abandon()
      flat?.onPick((p) => {
        if (design?.placing()) design.pick(p)
      })
    }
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
      attachment?.dispose()
      design?.close()
      setup?.dispose()
      guide.dispose()
      stage3d?.dispose()
      canvas.onpointercancel = canvas.onpointerup = canvas.onpointerdown = null
      toolbar.replaceChildren(logo, el('strong', '', 'Scan Editor'))
      remount.replaceChildren()
      viewport.replaceChildren()
    }
  }
}
