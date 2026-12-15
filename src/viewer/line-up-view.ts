/**
 * Line up by hand (A26 and A26b, docs/factory/29-footprint-redesign/0013): on a phone, Line up opens this page over the
 * editor, which loads every scan of the place. The plan shows the lined-up rooms and the room being lined up where it is
 * now, dashed. One finger drags it, two fingers turn it, and Turn and Nudge do the same without dragging. Each is the
 * editor's unsaved move of the scan. Done saves it as the editor's scan patch; Cancel and Back put it back. Match lines
 * it up with the lined-up room it overlaps through the server's match, which waits for Accept match.
 *
 * The page draws and listens. viewer.ts owns the scene, the saves and the match (`LineUpHost`). Every id here is
 * `line-up` or starts with `line-up-`. The words are in src/ui/fp/view-copy.ts, the arithmetic in ./line-up-model.ts.
 */
import { backStack, type BackStack } from '../ui/fp/back-stack.ts'
import { fpButton, setButtonBusy } from '../ui/fp/button.ts'
import { h } from '../ui/fp/dom.ts'
import { drawPlacePlan, type PlacedRoom } from '../ui/fp/footprint.ts'
import { openSheet, type SheetHandle } from '../ui/fp/sheet.ts'
import { showToast } from '../ui/fp/toast.ts'
import { notChanged } from '../ui/fp/room-copy.ts'
import { dragInto, LINE_UP_COPY, lineUpTitle, matchBusy, matchingTo, matchTo } from '../ui/fp/view-copy.ts'
import { angleStep, fingerAngle, nudgeStep, planShift, planTurn, turnStep, type NudgeWay } from './line-up-model.ts'

/** The plan as it is now: the lined-up rooms, the room being lined up (dragged) and, while a match shows, where it was dragged to. */
export interface LineUpPlan {
  rooms: PlacedRoom[]
  bounds: { minX: number, minY: number, maxX: number, maxY: number }
}

/** What a match came back with, in the page's words. */
export type LineUpAnswer =
  | { kind: 'match', move: string | null, fit: string | null }
  | { kind: 'none', text: string }
  | { kind: 'busy' }
  | { kind: 'failed' }

export interface LineUpHost {
  roomName(): string
  placeName(): string
  serverName(): string
  plan(): LineUpPlan | null
  /** A drag: the room moved across the floor, in metres. */
  shift(x: number, z: number): void
  /** A turn about the room's middle, in degrees: positive is counter-clockwise on the plan. */
  turn(yawDeg: number): void
  /** The lined-up room a match would line it up with, while the room overlaps one; else null. */
  neighbour(): string | null
  /** Asks the server. A match is drawn at once and waits for accept() or discard(). */
  match(): Promise<LineUpAnswer>
  /** Saves the match shown. False when the server didn't take it. */
  accept(): Promise<boolean>
  /** The match shown goes: the room is back where it was dragged. */
  discard(): void
  /** Saves the move, when there is one, and leaves. False when the server didn't take it. */
  done(): Promise<boolean>
  /** Puts the room back where it was and leaves. */
  cancel(): void
}

export interface LineUpView {
  readonly element: HTMLElement
  /** The scans are drawn: the plan and the match button can be read. */
  ready(): void
  /** Redraw the plan, after the host moved the room. */
  redraw(): void
}

const NUDGES: ReadonlyArray<[NudgeWay, string]> = [
  ['left', LINE_UP_COPY.left],
  ['right', LINE_UP_COPY.right],
  ['up', LINE_UP_COPY.up],
  ['down', LINE_UP_COPY.down],
]

export function mountLineUpView(doc: Document, host: LineUpHost, stack: BackStack = backStack()): LineUpView {
  const room = (): string => host.roomName()
  const title = h(doc, 'h1', 'line-up-title', { id: 'line-up-title', tabindex: '-1' }, [lineUpTitle(room())])
  const cancel = h(doc, 'button', 'fp-bar-btn line-up-cancel', { type: 'button', id: 'line-up-cancel' }, [LINE_UP_COPY.cancel])
  const done = fpButton(doc, { label: LINE_UP_COPY.done, kind: 'text', onClick: () => void finish() })
  done.id = 'line-up-done'
  done.classList.add('line-up-done')
  const bar = h(doc, 'header', 'fp-topbar is-page line-up-bar', {}, [cancel, title, done])

  const hint = h(doc, 'p', 'fp-t-body line-up-hint', { id: 'line-up-hint' }, [dragInto(room())])
  const plan = h(doc, 'div', 'fp-plan line-up-plan', { id: 'line-up-plan', 'aria-describedby': 'line-up-hint' })
  const body = h(doc, 'div', 'fp-page-body line-up-body', {}, [hint, plan])

  const control = (id: string, label: string, buttons: HTMLElement[]): HTMLElement =>
    h(doc, 'div', 'line-up-ctl', { role: 'group', 'aria-labelledby': `line-up-${id}-label` }, [
      h(doc, 'span', 'line-up-ctl-label', { id: `line-up-${id}-label` }, [label]),
      ...buttons,
    ])
  const small = (id: string, label: string, onClick: () => void, icon?: 'rotate-ccw' | 'rotate-cw'): HTMLButtonElement => {
    const button = fpButton(doc, { label, kind: 'secondary', onClick, ...(icon ? { icon } : {}) })
    button.id = id
    button.classList.add('is-small')
    return button
  }
  const turnLeft = small('line-up-turn-left', LINE_UP_COPY.turnLeft, () => turnBy(turnStep('left')), 'rotate-ccw')
  const turnRight = small('line-up-turn-right', LINE_UP_COPY.turnRight, () => turnBy(turnStep('right')), 'rotate-cw')
  const nudges = NUDGES.map(([way, label]) => small(`line-up-nudge-${way}`, label, () => {
    const step = nudgeStep(way)
    shiftBy(step.x, step.z)
  }))
  const matchButton = fpButton(doc, { label: '', kind: 'secondary', block: true, icon: 'magnet', onClick: () => void runMatch() })
  matchButton.id = 'line-up-match'
  matchButton.hidden = true
  const tools = h(doc, 'div', 'fp-pinned line-up-tools', {}, [
    control('turn', LINE_UP_COPY.turn, [turnLeft, turnRight]),
    control('nudge', LINE_UP_COPY.nudge, nudges),
    matchButton,
  ])
  const root = h(doc, 'div', 'fp-page line-up', { id: 'line-up', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'line-up-title' }, [bar, body, tools])
  doc.body.append(root)

  let isReady = false
  let busy = false
  let tile = 0
  let matchSheet: SheetHandle | null = null
  // Back is Cancel. The page is the bottom layer, so with the match sheet closed Back leaves.
  let left = false
  stack.push({ close: () => leave() })
  const leave = (): void => {
    if (left) return
    left = true
    host.cancel()
  }
  // Cancel leaves at once. Dismissing the layer would step the history back too, and that step stops the page's own
  // navigation away.
  cancel.addEventListener('click', () => leave())

  // ── The plan ───────────────────────────────────────────────────────────────
  function drawPlan(): void {
    const view = host.plan()
    // Match shows or goes first: the plan takes the height it leaves.
    const neighbour = matchSheet?.open || busy ? null : host.neighbour()
    if (!busy) {
      matchButton.hidden = neighbour === null
      if (neighbour) setMatchLabel(matchTo(neighbour))
    }
    plan.replaceChildren()
    if (!view) return
    const width = Math.max(200, plan.clientWidth || doc.documentElement.clientWidth - 32)
    const height = Math.max(200, plan.clientHeight || 360)
    const drawn = drawPlacePlan(doc, view.rooms, { place: host.placeName(), width, height, bounds: view.bounds })
    tile = drawn.tile
    plan.append(h(doc, 'div', 'fp-footprint is-place', {}, [drawn.svg]))
  }
  // A turned phone or a resized window draws the plan at its new size.
  doc.defaultView?.addEventListener('resize', () => {
    if (isReady && !left) drawPlan()
  })

  function setMatchLabel(text: string): void {
    matchButton.dataset['label'] = text
    const label = matchButton.querySelector('.fp-btn-label')
    if (label) label.textContent = text
  }

  function shiftBy(x: number, z: number): void {
    if (!isReady || busy || matchSheet?.open) return
    host.shift(x, z)
    drawPlan()
  }

  function turnBy(yawDeg: number): void {
    if (!isReady || busy || matchSheet?.open) return
    host.turn(yawDeg)
    drawPlan()
  }

  // One finger drags the room; two turn it about its middle and drag it with their midpoint.
  const fingers = new Map<number, { x: number, y: number }>()
  let frame = 0
  let pendingShift = { x: 0, z: 0 }
  let pendingTurn = 0
  const flush = (): void => {
    frame = 0
    const { x, z } = pendingShift
    const yaw = pendingTurn
    pendingShift = { x: 0, z: 0 }
    pendingTurn = 0
    if (yaw) host.turn(yaw)
    if (x || z) host.shift(x, z)
    drawPlan()
  }
  const later = (): void => {
    if (!frame) frame = requestAnimationFrame(flush)
  }
  plan.addEventListener('pointerdown', (event) => {
    if (!isReady || busy || matchSheet?.open) return
    plan.setPointerCapture?.(event.pointerId)
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    event.preventDefault()
  })
  plan.addEventListener('pointermove', (event) => {
    const was = fingers.get(event.pointerId)
    if (!was) return
    const now = { x: event.clientX, y: event.clientY }
    const others = [...fingers.entries()].filter(([id]) => id !== event.pointerId)
    if (others.length === 0) {
      const step = planShift(now.x - was.x, now.y - was.y, tile)
      pendingShift = { x: pendingShift.x + step.x, z: pendingShift.z + step.z }
    } else {
      const other = others[0]![1]
      pendingTurn += planTurn(angleStep(fingerAngle(other, was), fingerAngle(other, now)))
      // The midpoint moves half as far as the finger that moved.
      const step = planShift((now.x - was.x) / 2, (now.y - was.y) / 2, tile)
      pendingShift = { x: pendingShift.x + step.x, z: pendingShift.z + step.z }
    }
    fingers.set(event.pointerId, now)
    later()
  })
  const lift = (event: PointerEvent): void => {
    fingers.delete(event.pointerId)
  }
  plan.addEventListener('pointerup', lift)
  plan.addEventListener('pointercancel', lift)

  // ── Match (A26b) ───────────────────────────────────────────────────────────
  async function runMatch(): Promise<void> {
    const neighbour = host.neighbour()
    if (!isReady || busy || !neighbour) return
    busy = true
    setButtonBusy(doc, matchButton, matchingTo(neighbour))
    let answer: LineUpAnswer
    try {
      answer = await host.match()
    } catch {
      answer = { kind: 'failed' }
    }
    busy = false
    setButtonBusy(doc, matchButton, null)
    if (answer.kind === 'match') {
      openMatchSheet(neighbour, answer)
      return
    }
    drawPlan()
    const message = answer.kind === 'none' ? answer.text : answer.kind === 'busy' ? matchBusy(host.serverName()) : notChanged(host.serverName())
    showToast(doc, { message, kind: answer.kind === 'none' ? 'plain' : 'err' })
  }

  function openMatchSheet(neighbour: string, answer: { move: string | null, fit: string | null }): void {
    let accepted = false
    const accept = fpButton(doc, {
      label: LINE_UP_COPY.accept,
      kind: 'primary',
      block: true,
      onClick: async () => {
        if (busy) return
        busy = true
        const saved = await host.accept().catch(() => false)
        busy = false
        // Saved, the page is on its way back: the sheet stays until it goes, as closing it would step the history
        // back and stop that.
        if (saved) {
          accepted = true
          left = true
          return
        }
        showToast(doc, { message: notChanged(host.serverName()), kind: 'err' })
      },
    })
    accept.id = 'line-up-accept'
    const discard = fpButton(doc, { label: LINE_UP_COPY.discard, kind: 'secondary', block: true, onClick: () => matchSheet?.close() })
    discard.id = 'line-up-discard'
    matchSheet = openSheet(doc, {
      title: matchTo(neighbour),
      body: [
        ...(answer.move ? [h(doc, 'p', 'fp-t-body', { id: 'line-up-match-move' }, [answer.move])] : []),
        ...(answer.fit ? [h(doc, 'p', 'fp-sheet-note line-up-match-fit', { id: 'line-up-match-fit' }, [answer.fit])] : []),
      ],
      actions: [accept, discard],
      className: 'line-up-match-sheet',
      // Any way the sheet closes short of Accept discards the match.
      onClose: () => {
        matchSheet = null
        if (!accepted) host.discard()
        if (left) return
        root.classList.remove('is-matching')
        drawPlan()
      },
    }, stack)
    matchSheet.element.id = 'line-up-match-sheet'
    // The plan stays above the scrim (A26b): the sheet's backdrop is clear, the bar and the hint dim, Turn and Nudge go
    // under the sheet and the plan takes the height above it, so the match is seen where it puts the room.
    root.style.setProperty('--line-up-sheet-h', `${Math.ceil(matchSheet.element.getBoundingClientRect().height)}px`)
    root.classList.add('is-matching')
    drawPlan()
  }

  // ── Done ───────────────────────────────────────────────────────────────────
  async function finish(): Promise<void> {
    if (!isReady || busy || left) return
    busy = true
    done.setAttribute('aria-disabled', 'true')
    const saved = await host.done().catch(() => false)
    busy = false
    done.removeAttribute('aria-disabled')
    if (saved) {
      left = true
      return
    }
    showToast(doc, { message: notChanged(host.serverName()), kind: 'err' })
  }

  title.focus()
  return {
    element: root,
    ready() {
      isReady = true
      title.textContent = lineUpTitle(room())
      hint.textContent = dragInto(room())
      drawPlan()
    },
    redraw: drawPlan,
  }
}
