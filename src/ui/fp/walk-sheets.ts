/**
 * The sheets over the running camera (the design's A12 to A14): Things, a thing's card, What is it?, More, the
 * Sending sheet and Leave this scan?. Each is a 0002 sheet, so Back closes it and the walk keeps running under it.
 *
 * These draw and ask; src/main.ts decides. What they show comes in through the deps (the store's things, the photos
 * still being read, the server's name) and what a person chooses goes back out through them.
 */
import type { LucideName } from '../icons.ts'
import { MAX_TAG_LABEL_CHARS, cleanTagLabel } from '../../scene/manual-tag.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { fpChip, fpChips } from './chip.ts'
import { h, iconEl } from './dom.ts'
import { openMenu } from './menu.ts'
import { fpEmpty } from './notices.ts'
import { fpPill } from './pill.ts'
import { fpList, fpRow } from './row.ts'
import { fpSheetNote, openSheet, type SheetHandle } from './sheet.ts'
import { fpSwitch, setSwitchOn } from './switch.ts'
import {
  WALK_COPY,
  isItA,
  notSureLine,
  photosWaiting,
  sendingBody,
  sendingTo,
  thingTitle,
  thingsHere,
  thingsOffline,
  thingsSoFar,
} from './walk-copy.ts'
import { nameSuggestions, type WalkThingGroups, type WalkThingRow } from './walk-things.ts'

// ── Things (A13) ────────────────────────────────────────────────────────────────

export interface ThingsSheetDeps {
  /** The walk's things in A13's groups, only the keys of `only` when it is given. */
  groups(only?: ReadonlySet<string>): WalkThingGroups
  /** Photos taken and not yet named. */
  waiting(): number
  /** The Scan server can't be reached. `sign-in`: because it wants one first. */
  offline(): boolean | 'sign-in'
  /** The server's name, as the coach says it. */
  server(): string
  /** Called when the walk's things change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void
  addThing(): void
  rescan?(key: string, label: string): void
  rename(key: string): void
  confirm(key: string): void
  remove(key: string): void
}

const smallButton = (doc: Document, label: string, run: () => void, icon?: LucideName): HTMLButtonElement => {
  const button = fpButton(doc, { label, kind: 'secondary', ...(icon ? { icon } : {}), onClick: run })
  button.classList.add('is-small')
  return button
}

const removeButton = (doc: Document, run: () => void): HTMLButtonElement => {
  const button = fpButton(doc, { label: WALK_COPY.remove, kind: 'danger-text', icon: 'trash-2', onClick: run })
  button.classList.add('is-small')
  return button
}

/** A row's 48 px photo crop, or the box icon for a thing with no photo (a tag placed by hand). */
const thumb = (doc: Document, row: WalkThingRow): HTMLElement => {
  if (!row.photo) return h(doc, 'span', 'fp-walk-thumb is-none', {}, [iconEl(doc, 'box')])
  const img = h(doc, 'img', 'fp-walk-thumb', { alt: '', src: row.photo })
  return img
}

/** Keep single-object actions tied to the exact row, even when two names match. */
const rowMenu = (doc: Document, row: WalkThingRow, deps: ThingsSheetDeps): HTMLElement => {
  const name = thingTitle(row.label)
  const button = h(doc, 'button', 'fp-bar-btn fp-walk-more', { type: 'button', 'aria-label': `More for ${name}`, 'aria-haspopup': 'menu' }, [
    iconEl(doc, 'ellipsis'),
    h(doc, 'span', 'fp-walk-more-word', { 'aria-hidden': 'true' }, [WALK_COPY.more]),
  ])
  button.addEventListener('click', () => {
    openMenu(doc, button, [
      ...(deps.rescan ? [{ label: 'Rescan this one', icon: 'scan-line' as const, run: () => deps.rescan?.(row.key, row.label) }] : []),
      { label: WALK_COPY.rename, icon: 'pencil', run: () => deps.rename(row.key) },
      { label: WALK_COPY.remove, icon: 'trash-2', danger: true, run: () => deps.remove(row.key) },
    ])
  })
  return button
}

function thingsBody(doc: Document, deps: ThingsSheetDeps, groups: WalkThingGroups, addThing: () => void): HTMLElement[] {
  const parts: HTMLElement[] = []
  const waiting = deps.waiting()
  const offline = deps.offline()
  if (offline) parts.push(fpSheetNote(doc, thingsOffline(deps.server(), offline === 'sign-in')))
  else if (waiting > 0) parts.push(fpSheetNote(doc, photosWaiting(waiting)))
  parts.push(h(doc, 'div', 'fp-walk-add', {}, [
    fpSheetNote(doc, WALK_COPY.missing),
    smallButton(doc, WALK_COPY.addThing, addThing, 'plus'),
  ]))
  if (groups.count === 0) {
    parts.push(fpEmpty(doc, { icon: 'box', what: 'Nothing found yet.', nudge: 'Things appear as you walk.' }))
    return parts
  }
  if (groups.found.length > 0) {
    parts.push(fpList(doc, groups.found.map((row) => fpRow(doc, {
      title: thingTitle(row.label),
      ...(row.description ? { secondary: row.description } : {}),
      thumb: thumb(doc, row),
      trailing: { kind: 'control', element: rowMenu(doc, row, deps) },
    }))))
  }
  if (groups.check.length > 0) {
    parts.push(h(doc, 'h3', 'fp-walk-group', {}, [WALK_COPY.checkThese]))
    parts.push(fpList(doc, groups.check.map((row) => {
      const ask = h(doc, 'span', 'fp-walk-ask', {}, [
        h(doc, 'span', 'fp-row-meta', {}, [isItA(row.label)]),
        smallButton(doc, WALK_COPY.yes, () => deps.confirm(row.key)),
        ...(deps.rescan ? [smallButton(doc, 'Rescan', () => deps.rescan?.(row.key, row.label), 'scan-line')] : []),
        smallButton(doc, WALK_COPY.rename, () => deps.rename(row.key)),
        removeButton(doc, () => deps.remove(row.key)),
      ])
      const element = fpRow(doc, {
        title: `${thingTitle(row.label)}?`,
        thumb: thumb(doc, row),
        pills: [fpPill(doc, { label: WALK_COPY.notSure, kind: 'warning', icon: 'circle-help' })],
      })
      element.classList.add('is-check')
      element.querySelector('.fp-row-main')?.append(ask)
      return element
    })))
  }
  if (groups.lost.length > 0) {
    parts.push(h(doc, 'h3', 'fp-walk-group', {}, [WALK_COPY.spotNotFound]))
    parts.push(fpList(doc, groups.lost.map((row) => fpRow(doc, {
      title: thingTitle(row.label),
      secondary: WALK_COPY.namedFromPhoto,
      thumb: thumb(doc, row),
      trailing: { kind: 'control', element: rowMenu(doc, row, deps) },
    }))))
  }
  return parts
}

/**
 * A13: what the walk has found, over the running camera, at half the screen's height. With `only` (a count bubble's
 * things, A12) it lists just those, titled "12 things here". It follows the walk while it is open.
 */
export function openThingsSheet(doc: Document, deps: ThingsSheetDeps, only?: readonly string[], stack: BackStack = backStack()): SheetHandle {
  const keys = only ? new Set(only) : undefined
  const body = h(doc, 'div', 'fp-walk-things')
  const title = (groups: WalkThingGroups): string =>
    keys ? thingsHere(groups.count) : groups.count === 0 ? 'Things' : thingsSoFar(groups.count)
  const first = deps.groups(keys)
  // Add a thing aims at the camera, so the sheet goes first.
  let opened: SheetHandle | null = null
  const addThing = (): void => {
    opened?.close()
    deps.addThing()
  }
  const actions = !deps.rescan ? deps : { ...deps, rescan(key: string, label: string) {
    if (!opened?.open) return
    opened.close()
    deps.rescan?.(key, label)
  } }
  body.replaceChildren(...thingsBody(doc, actions, first, addThing))
  let unsubscribe: () => void = () => {}
  const sheet = openSheet(doc, {
    title: title(first),
    body: [body],
    className: 'fp-things-sheet',
    onClose: () => unsubscribe(),
  }, stack)
  opened = sheet
  let shown = ''
  const draw = (): void => {
    if (!sheet.open) return
    const groups = deps.groups(keys)
    // Drawn again only when what it lists has changed, so a scroll or a focused button is not lost to a redraw.
    const key = JSON.stringify([groups, deps.waiting(), deps.offline()])
    if (key === shown) return
    shown = key
    const heading = sheet.element.querySelector('.fp-sheet-title')
    if (heading) heading.textContent = title(groups)
    body.replaceChildren(...thingsBody(doc, actions, groups, addThing))
  }
  shown = JSON.stringify([first, deps.waiting(), deps.offline()])
  unsubscribe = deps.subscribe(draw)
  return sheet
}

// ── A thing's card (A12) ────────────────────────────────────────────────────────

export interface ThingCard {
  label: string
  confidence: number
  unsure: boolean
  /** At the fallback depth: no spot, so no distance. */
  lost: boolean
  /** The live distance, as the camera's pill writes it (2.8 m), or null. */
  distance: string | null
}

export interface ThingCardActions {
  ask?(): void
  rescan?(): void
  rename(): void
  confirm(): void
  remove(): void
}

/** A12: a tap on a dot or its name. An unsure find can also be confirmed. Every tag can be renamed or removed. */
export function openThingCard(doc: Document, card: ThingCard, actions: ThingCardActions, stack: BackStack = backStack()): SheetHandle {
  const body: HTMLElement[] = []
  if (card.lost) body.push(fpSheetNote(doc, WALK_COPY.namedFromPhoto))
  else if (card.distance) body.push(h(doc, 'p', 'fp-walk-card-line', {}, [`${card.distance} away`]))
  let sheet: SheetHandle | null = null
  const run = (action: () => void) => () => {
    sheet?.close()
    action()
  }
  const buttons: HTMLElement[] = []
  let askAfterClose = false
  if (card.unsure) {
    body.push(fpPill(doc, { label: notSureLine(card.confidence), kind: 'warning', icon: 'circle-help' }))
    body.push(h(doc, 'p', 'fp-walk-card-ask', {}, [isItA(card.label)]))
    buttons.push(smallButton(doc, WALK_COPY.yes, run(actions.confirm)))
  }
  if (actions.ask) buttons.push(smallButton(doc, 'Ask about this', () => {
    if (!sheet?.open) return
    askAfterClose = true
    sheet.close()
  }))
  if (actions.rescan) buttons.push(smallButton(doc, 'Rescan', run(actions.rescan), 'scan-line'))
  buttons.push(smallButton(doc, WALK_COPY.rename, run(actions.rename)), removeButton(doc, run(actions.remove)))
  body.push(h(doc, 'div', 'fp-walk-card-actions', {}, buttons))
  sheet = openSheet(doc, { title: thingTitle(card.label), body, className: 'fp-thing-card',
    onRemoved() { if (askAfterClose) actions.ask?.() },
  }, stack)
  return sheet
}

// ── What is it? (A13) ───────────────────────────────────────────────────────────

/**
 * What is it?: a field ("Name it") over the keyboard with suggestions under it and one button. Resolves the name, or
 * null for a sheet closed without one. `value` fills the field (Rename), and `action` is the button's word.
 */
export function askThingName(
  doc: Document,
  options: { value?: string, action?: string } = {},
  stack: BackStack = backStack(),
): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null
    const input = h(doc, 'input', 'fp-input-el', {
      type: 'text',
      placeholder: WALK_COPY.nameIt,
      'aria-label': WALK_COPY.whatIsIt,
      maxlength: String(MAX_TAG_LABEL_CHARS),
      autocomplete: 'off',
      enterkeyhint: 'done',
    })
    if (options.value) input.value = options.value
    const box = h(doc, 'div', 'fp-input', {}, [input])
    const chips = h(doc, 'div', 'fp-walk-suggest')
    const add = fpButton(doc, { label: options.action ?? WALK_COPY.add, kind: 'primary', block: true })
    const fill = (): void => {
      const labels = nameSuggestions(input.value).filter((label) => label !== input.value.trim().toLowerCase())
      chips.replaceChildren(...(labels.length > 0
        ? [fpChips(doc, labels.map((label) => fpChip(doc, {
          label: thingTitle(label),
          onClick: () => {
            input.value = thingTitle(label)
            fill()
            input.focus()
          },
        })), 'Suggestions')]
        : []))
    }
    fill()
    const sheet = openSheet(doc, {
      title: WALK_COPY.whatIsIt,
      body: [box, chips],
      actions: [add],
      className: 'fp-name-sheet',
      initialFocus: input,
      onClose: () => resolve(answer),
    }, stack)
    const submit = (): void => {
      const name = cleanTagLabel(input.value)
      if (!name) {
        input.focus()
        return
      }
      answer = name
      sheet.close()
    }
    add.addEventListener('click', submit)
    input.addEventListener('input', fill)
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit()
    })
  })
}

// ── More (A14) ──────────────────────────────────────────────────────────────────

export interface WalkMoreDeps {
  syncPoint?(): { placed: boolean; start(): void } | null
  server(): string
  /** The walk is sending photos for 3D now. */
  sending(): boolean
  /** Photos for 3D: on asks first when it was never answered (src/main.ts). */
  setSending(on: boolean): void
  paused(): boolean
  setPaused(on: boolean): void
  addThing(): void
  /** Why nothing can be captured on this page (AR did not start, a read-only tab), or null. */
  captureOff(): string | null
  /** Whether this build offers the experimental clip recorder. */
  personOffered: boolean
  /** Why a person can't be recorded now (decision 16), or null. */
  personBlocked(): string | null
  /** The recording's length while one runs (12s), or null. */
  personRecording(): string | null
  person(): void
  /** Room outline is available for room and whole-home walks on a LiDAR iPhone. */
  roomOffered(): boolean
  roomOn(): boolean
  room(): void
  /** Check it lines up is on offer: a lined-up walk, watching. */
  checkOffered(): boolean
  check(): void
  /**
   * Share live, only in a build with the live stream on (VITE_ENABLE_WEBRTC_LIVE): whether the walk streams to the
   * editor's Live view and the way to start or stop it. Left out of every other build, so More has no such row there.
   */
  live?: { on(): boolean; set(on: boolean): void }
  tips(): void
  discard(): void
}

export interface WalkMore {
  /** Photos for 3D's switch, `#stream-btn`: on the page while the sheet is shut, for the headset panel, which presses it. */
  readonly streamSwitch: HTMLButtonElement
  open(): SheetHandle
  /** The switch and its line follow the stream. */
  refresh(): void
}

/**
 * More during the walk (A14), at most 70% of the height. The rows the walk can use, in the design's order; Discard
 * scan apart under the pinned hairline. Photos for 3D's switch is built once and parked in a hidden holder between
 * openings, with `#stream-count` beside it, so the headset panel can read and press it with the sheet shut.
 */
export function mountWalkMore(doc: Document, deps: WalkMoreDeps, stack: BackStack = backStack()): WalkMore {
  const holder = h(doc, 'div', 'fp-walk-more-holder', { hidden: '' })
  doc.body.append(holder)
  // The switch's look (./switch.ts), but it shows the stream rather than flipping on a tap: a start that is refused or
  // fails leaves it Off.
  const streamSwitch = h(doc, 'button', 'fp-switch', { id: 'stream-btn', type: 'button', role: 'switch', 'aria-label': WALK_COPY.photos3d }, [
    h(doc, 'span', 'fp-switch-thumb', { 'aria-hidden': 'true' }),
  ])
  streamSwitch.addEventListener('click', () => deps.setSending(!deps.sending()))
  const streamCount = h(doc, 'span', '', { id: 'stream-count', hidden: '' })
  holder.append(streamSwitch, streamCount)
  let sheet: SheetHandle | null = null
  let line: HTMLElement | null = null
  /** Share live's switch while the sheet is open: it follows the stream, which can stop without it (the camera's LIVE badge). */
  let liveSwitch: HTMLButtonElement | null = null

  const refresh = (): void => {
    const on = deps.sending()
    setSwitchOn(streamSwitch, on)
    streamSwitch.disabled = deps.captureOff() !== null
    // The headset panel reads the stream's state from this class.
    streamSwitch.classList.toggle('active', on)
    if (line) line.textContent = on ? sendingTo(deps.server()) : WALK_COPY.offForWalk
    if (liveSwitch && deps.live) setSwitchOn(liveSwitch, deps.live.on())
  }

  const rows = (): HTMLElement[] => {
    const list: HTMLElement[] = []
    line = h(doc, 'span', 'fp-row-meta', {}, [])
    const photos = fpRow(doc, { title: WALK_COPY.photos3d, icon: 'cloud-upload', trailing: { kind: 'control', element: streamSwitch } })
    // With no Scan server there is nothing to send photos to, and no one to make a person's model (html.scan-no-server).
    photos.classList.add('is-top', 'needs-server')
    photos.querySelector('.fp-row-main')?.append(line, streamCount)
    list.push(photos)
    const pause = fpSwitch(doc, { label: WALK_COPY.pausePhotos, on: deps.paused(), onChange: (on) => deps.setPaused(on) })
    pause.id = 'pause-photos-btn'
    const paused = fpRow(doc, { title: WALK_COPY.pausePhotos, secondary: WALK_COPY.pauseLine, icon: 'pause', trailing: { kind: 'control', element: pause } })
    paused.classList.add('is-top')
    list.push(paused)
    const go = (run: () => void) => () => {
      sheet?.close()
      run()
    }
    const off = deps.captureOff()
    const add = off
      ? fpRow(doc, { title: WALK_COPY.addThing, icon: 'plus', unavailable: off })
      : fpRow(doc, { title: WALK_COPY.addThing, icon: 'plus', trailing: { kind: 'chevron' }, onClick: go(deps.addThing) })
    add.id = 'add-thing-btn'
    list.push(add)
    const sync = deps.syncPoint?.()
    if (sync) {
      const title = sync.placed ? 'Replace sync point' : 'Set sync point'
      const row = off
        ? fpRow(doc, { title, icon: 'map-pin', unavailable: off })
        : fpRow(doc, {
          title, icon: 'map-pin', secondary: 'Line up two walks using the same floor spot and direction.',
          trailing: { kind: 'chevron' }, onClick: go(sync.start),
        })
      row.id = 'sync-point-btn'
      list.push(row)
    }
    if (deps.personOffered) {
      const blocked = off ?? deps.personBlocked()
      const recording = deps.personRecording()
      const person = blocked && recording === null
        ? fpRow(doc, { title: WALK_COPY.recordPerson, icon: 'person-standing', unavailable: off ?? WALK_COPY.personUnavailable })
        : fpRow(doc, {
          title: WALK_COPY.recordPerson,
          icon: 'person-standing',
          trailing: recording === null ? { kind: 'chevron' } : { kind: 'value', text: recording },
          onClick: go(deps.person),
        })
      person.id = 'person-capture-btn'
      person.classList.add('needs-server')
      list.push(person)
    }
    if (deps.roomOffered()) {
      const on = deps.roomOn()
      const room = fpRow(doc, {
        title: WALK_COPY.roomOutline, secondary: WALK_COPY.roomOutlineLine, icon: 'square-dashed',
        trailing: { kind: 'value', text: on ? 'On' : 'Off' }, onClick: go(deps.room),
      })
      room.id = 'room-model-btn'
      room.setAttribute('aria-pressed', String(on))
      list.push(room)
    }
    if (deps.checkOffered()) {
      const check = fpRow(doc, { title: WALK_COPY.checkLinesUp, icon: 'map-pin', trailing: { kind: 'chevron' }, onClick: go(deps.check) })
      check.id = 'check-lines-up-btn'
      list.push(check)
    }
    const live = deps.live
    if (live) {
      liveSwitch = fpSwitch(doc, { label: WALK_COPY.shareLive, on: live.on(), onChange: (on) => live.set(on) })
      liveSwitch.id = 'share-live-btn'
      const row = fpRow(doc, { title: WALK_COPY.shareLive, secondary: WALK_COPY.shareLiveLine, icon: 'video', trailing: { kind: 'control', element: liveSwitch } })
      // The editor is reached through the Scan server's relay, so a phone app with no server has no row (html.scan-no-server).
      row.classList.add('needs-server')
      list.push(row)
    }
    list.push(fpRow(doc, { title: WALK_COPY.tips, icon: 'circle-help', trailing: { kind: 'chevron' }, onClick: go(deps.tips) }))
    return list
  }

  const open = (): SheetHandle => {
    if (sheet?.open) return sheet
    const discard = fpButton(doc, { label: WALK_COPY.discard, kind: 'danger-text', icon: 'trash-2' })
    discard.id = 'discard-scan-btn'
    const list = fpList(doc, rows())
    refresh()
    const opened = openSheet(doc, {
      title: WALK_COPY.more,
      body: [list],
      actions: [discard],
      closeWord: true,
      className: 'fp-more-sheet',
      onClose: () => {
        sheet = null
        line = null
        liveSwitch = null
      },
      // Back to its holder once the sheet has gone, so the headset panel still finds it.
      onRemoved: () => holder.append(streamSwitch, streamCount),
    }, stack)
    sheet = opened
    discard.addEventListener('click', () => {
      opened.close()
      deps.discard()
    })
    return opened
  }

  refresh()
  return { streamSwitch, open, refresh }
}

// ── The Sending sheet, from the camera's pill ──────────────────────────────────

export interface SendingSheetDeps {
  server(): string
  sent(): number
  stop(): void
  /** Called when the stream's count changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void
}

export function openSendingSheet(doc: Document, deps: SendingSheetDeps, stack: BackStack = backStack()): SheetHandle {
  const text = h(doc, 'p', 'fp-confirm-body', {}, [sendingBody(deps.server(), deps.sent())])
  const stop = fpButton(doc, { label: WALK_COPY.stopSending, kind: 'secondary', block: true })
  const keep = fpButton(doc, { label: WALK_COPY.keepSending, kind: 'primary', block: true })
  let unsubscribe: () => void = () => {}
  const sheet = openSheet(doc, {
    title: WALK_COPY.photos3d,
    body: [text],
    actions: [keep, stop],
    className: 'fp-confirm fp-sending-sheet',
    describedBy: text,
    initialFocus: keep,
    onClose: () => unsubscribe(),
  }, stack)
  unsubscribe = deps.subscribe(() => {
    text.textContent = sendingBody(deps.server(), deps.sent())
  })
  keep.addEventListener('click', () => sheet.close())
  stop.addEventListener('click', () => {
    sheet.close()
    deps.stop()
  })
  return sheet
}

// ── Leave this scan? (A14c1) ────────────────────────────────────────────────────

export type LeaveAnswer = 'save' | 'keep' | 'discard'

/** Back during a walk: save it as a room, keep scanning or discard. Every other way out keeps scanning. */
export function askLeaveScan(doc: Document, stack: BackStack = backStack()): Promise<LeaveAnswer> {
  return new Promise((resolve) => {
    let answer: LeaveAnswer = 'keep'
    const text = h(doc, 'p', 'fp-confirm-body', {}, [WALK_COPY.leaveBody])
    const save = fpButton(doc, { label: WALK_COPY.saveRoom, kind: 'primary', block: true })
    const keep = fpButton(doc, { label: WALK_COPY.keepScanning, kind: 'secondary', block: true })
    const discard = fpButton(doc, { label: WALK_COPY.discard, kind: 'danger-text' })
    const sheet = openSheet(doc, {
      title: WALK_COPY.leaveTitle,
      body: [text],
      actions: [save, keep, discard],
      className: 'fp-confirm fp-leave-sheet',
      role: 'alertdialog',
      describedBy: text,
      initialFocus: keep,
      onClose: () => resolve(answer),
    }, stack)
    const choose = (value: LeaveAnswer) => () => {
      answer = value
      sheet.close()
    }
    save.addEventListener('click', choose('save'))
    keep.addEventListener('click', choose('keep'))
    discard.addEventListener('click', choose('discard'))
  })
}
