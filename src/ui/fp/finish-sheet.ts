/**
 * Finish (the design's A15) and saving and sending (A17): one sheet over the running camera. It opens on the walk's
 * footprint grown into the room's picture, the verdict, the room's name and the place, with Save room pinned. Save room
 * swaps its body for the save's progress, in bytes, under the same picture, and then for how the save ended.
 *
 * The page decides everything here (src/main.ts): what the walk found, the room a name saves into, the save itself. The
 * sheet only shows it and hands the person's answers back.
 */
import { viewHint, type PhotoGuide } from '../../capture/room-photo-views.ts'
import type { MissingSweep } from '../../capture/room-sweep.ts'
import type { CaptureGuidanceCode } from '../../shared/capture-guidance.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton, setButtonUnavailable } from './button.ts'
import { namingDevice } from './device-word.ts'
import { h, iconEl } from './dom.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import {
  FINISH_COPY,
  goesLater,
  noCopyTitle,
  openRoom,
  photosBeingRead,
  placeChangedLine,
  refusedTitle,
  savingTitle,
  sendingLine,
  threeDLine,
  tooBigLine,
  troubleLines,
  verdictLine,
} from './finish-copy.ts'
import { planLabel } from './footprint.ts'
import { fpRoomField } from './room-field.ts'
import { startingName, type WalkKind } from './room-name.ts'

/** What the walk came to, as the sheet opens. */
export interface FinishFacts {
  /** Today's verdict is Ready. */
  ready: boolean
  sweep?: MissingSweep | null
  photos?: PhotoGuide | null
  headset?: boolean
  /** The tracking preview only collected a path, without images or room content. */
  pathOnly?: boolean
  /** Local room without enough observed geometry for a room model. Saving is still available. */
  partialRoom?: boolean
  cameraTimedOut?: boolean
  /** User left immersive AR. The existing walk can still be saved, but cannot resume. */
  xrEnded?: boolean
  /** That AR was on a phone's own screen, so the sheet says phone. */
  handheld?: boolean
  things: number
  walkMs: number
  frameShifts: number
  guidanceCodes?: readonly CaptureGuidanceCode[]
  lowLightFrames: number
  kind: WalkKind
  /** The labels of the walk's things, for the suggested name. */
  labels: readonly string[]
  /** The room the walk was started for (the Room page's Scan again): the field starts with its name. */
  roomName?: string | null
  /** The place the walk saves into, or null when the save creates Home. */
  place: string | null
  /** The place can't be changed: a helper's walk goes to the place its link names (0015). */
  fixedPlace?: boolean
  /** The place whose marks the walk is lined up with, or null when it isn't lined up. */
  linedUpWith: string | null
  /** The Scan server's name, or null with none. */
  server: string | null
  /** Photos for 3D sent on this walk. */
  photosSent: number
  /** The server can build 3D now. */
  canBuild: boolean
  /** A tab that only shows the scan: it has nothing to name or save. */
  readOnly: boolean
  /**
   * What the LiDAR layer kept and where it goes (`lidarStopLine`, src/ar/lidar-layer.ts), said where the scan is saved
   * as PRIVACY.md section 10 says. Null with no LiDAR points. Not in the design, which has no LiDAR layer.
   */
  lidarLine?: string | null
}

export interface FinishAnswer {
  name: string
  includeSync?: boolean
  partialRoom?: boolean
}

/** What the person had on the sheet when it went without a save, for the next Finish of the same walk. */
export interface FinishDraft {
  /** The name in the field, or null while it is still the suggested one. */
  name: string | null
}

export interface FinishDeps {
  /** Recheck the exact mark the exporter will take, including a deleted tag or a changed floor. */
  sync?: {
    status(): 'ready' | 'unchecked' | 'missing' | 'lost'
    place?(draftName: string): void
  }
  /** Draws the walk's footprint into the hero. */
  drawHero(into: HTMLElement): void
  /** Where the camera's footprint panel is: the hero grows out of it. Null or absent, it fades in. */
  from?: () => DOMRect | null
  /** Photos still being read, now. */
  unread(): number
  /** Nothing to save yet, now. */
  empty(): boolean
  /** Called when either may have changed. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void
  /** Change: the place switcher. Resolves with the place picked, or null to keep the one shown. */
  changePlace(): Promise<string | null>
  save(answer: FinishAnswer): void
  discard(): void
  /** A read-only tab's Stop. */
  stop(): void
  /** The sheet has gone, however it went: Keep scanning, Back, or the page's own close. A walk's sheet passes its draft. */
  closed?: (draft?: FinishDraft) => void
}

/** How a save ended, when it didn't end on the server. */
export type SaveEnding =
  | { kind: 'offline', name: string, server: string, signIn: boolean, hold?: string | null, open(): void }
  | { kind: 'kept-model', partialRoom?: boolean, name: string, open(): void }
  | { kind: 'refused', server: string, tooBig: boolean, details: string | null, tryAgain: (() => void) | null, scans(): void }
  | { kind: 'no-copy', failure?: 'storage' | 'preparing', server: string | null, tryAgain(): void, keepOpen(): void }

export interface FinishSheet {
  readonly open: boolean
  readonly element: HTMLDialogElement
  close(): void
  /** A17: the form goes, the picture stays and the save shows under it. */
  saving(name: string, server: string | null): void
  /** Let the person review findings while the queued recognition work finishes. */
  processing(pending: number, labels: string[], back: (() => void) | null): void
  /** The upload's bytes so far. */
  progress(sent: number, total: number): void
  /** A17b: still sending after 20 s. */
  slow(goHome: () => void): void
  /** A17d to A17e, and the save that kept nothing. */
  ended(ending: SaveEnding): void
  /** Back, the scrim and Close leave the ended sheet through here. */
  onLeave(leave: () => void): void
}

const note = (doc: Document, text: string, extra = ''): HTMLParagraphElement =>
  h(doc, 'p', `fp-sheet-note ${extra}`.trim(), {}, [text])

/** The hero's grow, the app's one orchestrated motion (A15). */
export const HERO_GROW_MS = 320

/**
 * The footprint grows out of the camera's 136 px panel into the hero, in 320 ms; under reduced motion it crossfades.
 * The sheet itself fades in under it (app.css), so the picture is what moves.
 */
function growHero(doc: Document, hero: HTMLElement, from: DOMRect | null): void {
  if (typeof hero.animate !== 'function') return
  const reduced = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  const to = hero.getBoundingClientRect()
  if (reduced || !from || from.width <= 0 || to.width <= 0) {
    hero.animate([{ opacity: 0 }, { opacity: 1 }], { duration: HERO_GROW_MS, easing: 'linear' })
    return
  }
  const scale = from.width / to.width
  hero.animate([
    { transformOrigin: '0 0', transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${scale})` },
    { transformOrigin: '0 0', transform: 'none' },
  ], { duration: HERO_GROW_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
}

/** Shared by Finish and the read-only, on-device Ask review. */
export function finishTitle(facts: Pick<FinishFacts, 'pathOnly' | 'partialRoom' | 'cameraTimedOut' | 'xrEnded' | 'guidanceCodes' |
  'kind' | 'photos' | 'headset' | 'sweep' | 'ready' | 'things' | 'walkMs'>): string {
  if (facts.pathOnly) return 'Review tracking preview'
  if (facts.cameraTimedOut) return 'Camera timed out. Review what was captured.'
  if (facts.xrEnded) return 'AR ended. Review your scan.'
  if (facts.partialRoom) return 'Move around the room to capture its shape, or save a partial scan.'
  const codes = facts.guidanceCodes
  if (codes?.includes('tracking-not-started')) return 'Wait for tracking to start before scanning.'
  if (codes?.includes('tracking-lost')) return 'Hold still until tracking returns, or save as it is.'
  const object = facts.kind === 'object'
  const hint = facts.photos && (!object || facts.photos.object) ? viewHint(facts.photos, !!facts.headset) : null
  if (hint) return `${hint} Or save as it is.`
  if (codes?.includes('too-dark')) return 'Add light and rescan the dark areas, or save as it is.'
  // Room coverage cannot tell us whether every side of a single object was captured.
  if (object) return FINISH_COPY.checkObject
  if (facts.sweep) {
    const missing = facts.sweep === 'both' ? 'floor and ceiling' : facts.sweep
    return `Keep scanning to include the ${missing}, or save as it is.`
  }
  return verdictLine(facts.ready, facts.things, facts.walkMs, codes)
}

export function openFinishSheet(doc: Document, facts: FinishFacts, deps: FinishDeps, stack: BackStack = backStack()): FinishSheet {
  const hero = h(doc, 'div', 'fp-finish-hero')
  if (facts.pathOnly || facts.partialRoom) hero.hidden = true
  else deps.drawHero(hero)
  const object = facts.kind === 'object'
  const verdict = finishTitle(facts)
  const warnings = facts.pathOnly
    ? (facts.frameShifts > 0 ? ['Tracking was interrupted. The path may have gaps.'] : [])
    : troubleLines(facts.frameShifts, facts.lowLightFrames, facts.headset)
  const trouble = warnings.map((line) => note(doc, line, 'fp-finish-trouble'))

  // Once saving begins the sheet is left only by its own buttons or by leave().
  let saving = false
  let leave: (() => void) | null = null

  if (facts.readOnly) {
    // In read-only mode Back can go straight home after XR exits. There is no local scan to lose.
    let stopping = !!facts.xrEnded
    const stop = fpButton(doc, { label: FINISH_COPY.stop, kind: 'primary', block: true, onClick: () => { stopping = true; sheet.close() } })
    const keep = fpButton(doc, { label: FINISH_COPY.keepScanning, kind: 'secondary', block: true, onClick: () => sheet.close() })
    const sheet = openSheet(doc, {
      title: verdict,
      body: [hero, note(doc, FINISH_COPY.readOnly)],
      actions: facts.xrEnded ? [stop] : [stop, keep],
      className: 'fp-finish-sheet',
      onClose: () => {
        deps.closed?.()
        if (stopping) deps.stop()
      },
    }, stack)
    growHero(doc, hero, deps.from?.() ?? null)
    return handle(doc, sheet, hero, () => {}, (l) => { leave = l })
  }

  // Only rooms have suggested names and chips.
  const start = facts.roomName && facts.kind !== 'object' ? { name: facts.roomName, suggested: false } : startingName(facts.kind, facts.labels)
  const hint = h(doc, 'p', 'fp-field-help fp-finish-hint', {}, [FINISH_COPY.suggested])
  hint.hidden = !start.suggested
  // The plan was drawn with no name: its screen-reader name follows the field.
  const namePlan = (name: string): void => {
    hero.querySelector('.fp-footprint-svg')?.setAttribute('aria-label', planLabel(name, object ? 'this object' : 'this room'))
  }
  namePlan(start.name)
  const field = fpRoomField(doc, {
    label: object ? FINISH_COPY.objectName : FINISH_COPY.roomName,
    value: start.name,
    chips: !object,
    onEdit: (name) => {
      hint.hidden = true
      namePlan(name)
    },
  })
  field.element.classList.add('fp-finish-name')
  const chips = field.chips

  // The place it saves into.
  const placeValue = h(doc, 'span', 'fp-row-main fp-row-title', {}, [facts.place ?? FINISH_COPY.newHome])
  const change = fpButton(doc, { label: FINISH_COPY.change, kind: 'text' })
  change.append(iconEl(doc, 'chevron-right', 20))
  const placeRow = h(doc, 'div', 'fp-row no-lead fp-finish-place', {}, [
    h(doc, 'span', 'fp-row-label', {}, [FINISH_COPY.place]),
    placeValue,
    facts.fixedPlace ? null : change,
  ])
  const moved = note(doc, '', 'fp-finish-moved')
  moved.hidden = true
  change.addEventListener('click', () => {
    void deps.changePlace().then((picked) => {
      if (picked === null) return
      placeValue.textContent = picked
      const away = facts.linedUpWith !== null && picked !== facts.linedUpWith
      moved.hidden = !away
      if (away) moved.textContent = placeChangedLine(facts.linedUpWith!, picked)
    })
  })

  const body: HTMLElement[] = [hero]
  const sync = !object && deps.sync
  let lastSync = ''
  let placeOnClose = false
  const syncLine = h(doc, 'div', 'fp-finish-sync', { role: 'status', 'aria-live': 'polite' })
  const drawSync = () => {
    if (!sync) return
    const status = sync.status()
    if (lastSync === status) return
    lastSync = status
    syncLine.dataset['state'] = status
    const ready = status === 'ready'
    const canMark = !!sync.place && !facts.xrEnded
    const label = ready ? 'Save with sync point' : 'Save without sync'
    save.dataset['label'] = label
    save.querySelector('.fp-btn-label')!.textContent = label
    save.classList.toggle('is-secondary', !ready && canMark)
    save.classList.toggle('is-primary', ready || !canMark)
    const heading = ready ? 'Sync point ready'
      : status === 'lost' ? 'Tracking changed'
      : status === 'unchecked' ? 'Floor marks unverified' : 'No sync point'
    const detail = ready ? 'Save to include your floor point and direction.'
      : !canMark ? 'This walk can only be saved separately.'
      : status === 'lost' ? 'Mark the same two spots again to combine walks, or save this walk separately.'
      : status === 'unchecked' ? 'The floor could not be verified. Mark the same two spots again to combine walks.'
      : 'To combine walks, mark the same two floor spots in order on each device. You’ll return here to save.'
    const copy = h(doc, 'div', 'fp-finish-sync-copy', {}, [
      h(doc, 'strong', 'fp-finish-sync-heading', {}, [heading]),
      h(doc, 'span', '', {}, [detail]),
    ])
    syncLine.replaceChildren(copy)
    if (canMark) {
      syncLine.append(fpButton(doc, {
        label: ready ? 'Change spots' : 'Mark two floor spots', kind: ready ? 'text' : 'primary', block: !ready, icon: 'map-pin',
        onClick: () => {
          if (saving) return
          placeOnClose = true
          sheet.close()
        },
      }))
    }
  }
  if (sync) body.push(syncLine)
  if (facts.pathOnly) body.push(note(doc, 'Only the headset path is available. No photos, room surfaces or tags were captured.', 'fp-finish-trouble'))
  if (facts.cameraTimedOut) body.push(note(doc, 'Save what you have before restarting the scan to retry the camera.', 'fp-finish-trouble'))
  body.push(...trouble, field.element)
  if (!object) body.push(chips)
  body.push(hint, placeRow, moved)
  if (!facts.pathOnly && facts.server !== null) body.push(note(doc, threeDLine(facts.server, facts.photosSent, facts.canBuild), 'fp-finish-3d'))
  if (!facts.pathOnly && facts.xrEnded && facts.server === null && !facts.photosSent) body.push(note(doc, FINISH_COPY.noPhotos))
  if (facts.lidarLine) body.push(note(doc, facts.lidarLine, 'fp-finish-3d fp-finish-lidar'))
  const form = h(doc, 'div', 'fp-finish-form', {}, body.slice(1))

  // One save action. Pending recognition stays in the same walk until export.
  const save = fpButton(doc, {
    label: facts.pathOnly ? 'Save preview' : facts.partialRoom ? 'Save partial scan' : object ? FINISH_COPY.saveObject : FINISH_COPY.saveRoom, kind: 'primary', block: true,
    onClick: () => {
      if (saving) return
      // Do not silently save after a last-moment tracking reset.
      const before = lastSync
      drawSync()
      if (before !== lastSync) return
      saving = true
      deps.save({
        name: field.input.value.trim(),
        ...(lastSync === 'ready' ? { includeSync: true } : {}),
        ...(facts.partialRoom ? { partialRoom: true } : {}),
      })
    },
  })
  const keep = fpButton(doc, { label: FINISH_COPY.keepScanning, kind: 'secondary', block: true, onClick: () => sheet.close() })
  const discard = fpButton(doc, { label: FINISH_COPY.discard, kind: 'danger-text', onClick: () => deps.discard() })
  const exitActions = facts.xrEnded ? [discard] : [keep, discard]
  const reading = note(doc, '', 'fp-finish-reading')
  const actions = h(doc, 'div', 'fp-finish-actions')

  // Redrawn only when what it shows changes: moving a focused button out and back in would take the focus off it.
  let shown = ''
  const drawActions = (): void => {
    if (saving) return
    drawSync()
    const unread = deps.unread()
    if (unread > 0) {
      reading.textContent = photosBeingRead(unread)
      if (shown === 'reading') return
      shown = 'reading'
      setButtonUnavailable(doc, save, null)
      actions.replaceChildren(reading, save, ...exitActions)
      return
    }
    const empty = deps.empty()
    const state = empty ? 'empty' : 'ready'
    if (shown === state) return
    const refocus = doc.activeElement === save
    shown = state
    const emptyReason = facts.xrEnded ? 'No scan to save. Discard this walk to return Home.' : FINISH_COPY.nothingYet
    const reason = setButtonUnavailable(doc, save, empty ? emptyReason : null)
    actions.replaceChildren(...[save, reason, ...exitActions].filter((part): part is HTMLElement => part !== null))
    // The photos were read while one of their two buttons had the focus: Save room takes it.
    if (refocus) save.focus()
  }
  drawActions()

  let unsubscribe = (): void => {}
  const sheet = openSheet(doc, {
    title: verdict,
    body: [hero, form],
    actions: [actions],
    className: sync ? 'fp-finish-sheet has-sync' : 'fp-finish-sheet',
    initialFocus: lastSync !== 'ready' ? syncLine.querySelector('button') ?? save : save,
    ask: () => {
      if (!saving) {
        if (!facts.xrEnded) return true
        // Back must not strand someone in a camera HUD that has no session.
        deps.discard()
        return false
      }
      leave?.()
      return false
    },
    onClose: () => {
      unsubscribe()
      // The hint goes once the name is typed or a chip is tapped: a name still suggested is not kept.
      deps.closed?.({ name: hint.hidden ? field.input.value.trim() : null })
      if (placeOnClose && sync) sync.place?.(field.input.value.trim())
    },
  }, stack)
  unsubscribe = deps.subscribe(drawActions)
  growHero(doc, hero, deps.from?.() ?? null)
  // The name field with the keyboard up: the sheet rises with the visual viewport (A15c), and the field stays in view.
  field.input.addEventListener('focus', () => {
    field.element.scrollIntoView?.({ block: 'center' })
  })
  field.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') field.input.blur()
  })

  return handle(doc, sheet, hero, () => {
    saving = true
    unsubscribe()
  }, (l) => { leave = l }, !!(facts.headset || (facts.xrEnded && !facts.handheld)), facts.pathOnly)
}

/** The handle, with A17's states drawn into the same sheet. */
function handle(
  doc: Document,
  sheet: SheetHandle,
  hero: HTMLElement,
  startSaving: () => void,
  setLeave: (leave: () => void) => void,
  headset = false,
  pathOnly = false,
): FinishSheet {
  const dialog = sheet.element
  const title = dialog.querySelector('.fp-sheet-title') as HTMLElement
  const body = dialog.querySelector('.fp-sheet-body') as HTMLElement
  const pinned = dialog.querySelector('.fp-sheet-actions') as HTMLElement | null
  // The design draws the picture first, then the verdict (A15) or the save's title (A17): the title moves under the
  // hero, in the body, and still names the sheet. With the keyboard up both scroll away (A15c).
  hero.after(title)
  /** The body after the picture and the title. */
  const show = (...parts: HTMLElement[]): void => body.replaceChildren(hero, title, ...parts)
  let bar: HTMLElement | null = null
  let fill: HTMLElement | null = null
  let line: HTMLElement | null = null
  let server = ''

  const setPinned = (buttons: readonly HTMLElement[]): void => {
    if (!pinned) return
    pinned.replaceChildren(...buttons)
    pinned.hidden = buttons.length === 0
  }

  let queueStatus: HTMLElement | null = null
  let queueLabels: HTMLElement | null = null
  return {
    get open() { return sheet.open },
    element: dialog,
    close: () => sheet.close(),
    saving(name, serverName) {
      startSaving()
      queueStatus = null
      queueLabels = null
      server = serverName ?? ''
      // Try again after an ending saves once more, in the same sheet.
      dialog.classList.remove('is-ended', 'is-refused', 'is-processing')
      dialog.classList.add('is-saving')
      title.textContent = savingTitle(name)
      fill = h(doc, 'i', '')
      fill.style.width = '0%'
      bar = h(doc, 'div', 'fp-progress', {
        role: 'progressbar',
        'aria-labelledby': title.id,
        'aria-valuemin': '0',
      }, [fill])
      line = h(doc, 'p', 'fp-progress-meta', {}, [serverName ? sendingLine(serverName, null, null) : ''])
      show(bar, line)
      setPinned([])
    },
    processing(pending, labels, back) {
      if (!queueStatus) {
        dialog.classList.add('is-processing')
        queueStatus = note(doc, '', 'fp-finish-queue')
        queueStatus.setAttribute('role', 'status')
        queueLabels = note(doc, '', 'fp-finish-labels')
        show(queueStatus, note(doc, 'Keep Scan open. Your room will save automatically.'), queueLabels)
        setPinned(back ? [fpButton(doc, { label: 'Return to scan', kind: 'secondary', block: true, onClick: back })] : [])
      }
      const text = pending > 0 ? `Finding objects · ${pending} ${pending === 1 ? 'photo' : 'photos'} left` : 'Preparing your scan…'
      if (queueStatus.textContent !== text) queueStatus.textContent = text
      const names = [...new Set(labels)].slice(0, 12).join(', ')
      if (queueLabels && queueLabels.textContent !== names) queueLabels.textContent = names
    },
    progress(sent, total) {
      if (!bar || !fill || !line || total <= 0) return
      const at = Math.max(0, Math.min(sent, total))
      fill.style.width = `${(at / total) * 100}%`
      const words = sendingLine(server, at, total)
      bar.setAttribute('aria-valuemax', String(total))
      bar.setAttribute('aria-valuenow', String(at))
      // Uploaded bytes are not proof of acceptance. Keep the scan out of the
      // saved state until the server confirms or the outbox reports an outcome.
      const receipt = at === total ? 'Waiting for ' + server + ' to confirm the save.' : null
      bar.setAttribute('aria-valuetext', receipt ?? words.slice(words.indexOf('. ') + 2))
      line.textContent = receipt ? words + ' Waiting for confirmation.' : words
    },
    slow(goHome) {
      if (body.querySelector('.fp-finish-slow')) return
      body.append(h(doc, 'p', 'fp-sheet-note fp-finish-slow', {}, [FINISH_COPY.stillSending]))
      setPinned([fpButton(doc, { label: FINISH_COPY.goHome, kind: 'secondary', block: true, onClick: goHome })])
    },
    ended(ending) {
      dialog.classList.add('is-ended')
      switch (ending.kind) {
        case 'offline':
        case 'kept-model': {
          const partial = ending.kind === 'kept-model' && ending.partialRoom
          title.textContent = namingDevice(partial ? 'Partial scan saved on this phone' : headset ? 'Saved on this headset' : FINISH_COPY.savedOnPhone)
          show(note(doc, ending.kind === 'offline'
            ? ending.hold ?? goesLater(ending.server, ending.signIn)
            : partial ? 'The room shape is incomplete. Find this partial scan on Home.'
            : pathOnly ? 'Saved your tracking preview without room images.'
            : 'Find your saved model on Home.', 'fp-finish-state-line'))
          title.prepend(iconEl(doc, 'cloud-off', 20))
          setPinned([fpButton(doc, { label: openRoom(ending.name), kind: 'primary', block: true, onClick: ending.open })])
          setLeave(ending.open)
          return
        }
        case 'refused': {
          title.textContent = refusedTitle(ending.server)
          title.prepend(iconEl(doc, 'circle-alert', 20))
          dialog.classList.add('is-refused')
          const kept = headset ? (ending.tooBig ? 'This scan is too large to send. ' : '') + 'A copy is kept on this headset.'
            : ending.tooBig ? tooBigLine(ending.server) : FINISH_COPY.keptLine
          const parts: HTMLElement[] = [note(doc, namingDevice(kept), 'fp-finish-state-line')]
          const details = ending.details
          const buttons: HTMLElement[] = []
          if (ending.tryAgain && !ending.tooBig) buttons.push(fpButton(doc, { label: FINISH_COPY.tryAgain, kind: 'primary', block: true, onClick: ending.tryAgain }))
          buttons.push(fpButton(doc, { label: headset ? 'Scans on this headset' : namingDevice(FINISH_COPY.scansOnPhone), kind: ending.tooBig ? 'primary' : 'secondary', block: true, onClick: ending.scans }))
          if (details) {
            const more = h(doc, 'p', 'fp-sheet-note fp-finish-details', {}, [details])
            more.hidden = true
            const toggle = fpButton(doc, { label: FINISH_COPY.details, kind: 'text' })
            toggle.classList.add('fp-finish-details-btn')
            toggle.setAttribute('aria-expanded', 'false')
            toggle.addEventListener('click', () => {
              more.hidden = !more.hidden
              toggle.setAttribute('aria-expanded', String(!more.hidden))
            })
            buttons.push(toggle)
            parts.push(more)
          }
          show(...parts)
          setPinned(buttons)
          return
        }
        case 'no-copy': {
          title.textContent = ending.failure === 'storage' ? 'Could not save on this device' : noCopyTitle(ending.failure ? null : ending.server)
          title.prepend(iconEl(doc, 'circle-alert', 20))
          dialog.classList.add('is-refused')
          show(note(doc, ending.failure === 'storage'
            ? 'Check free space and try again. Keep this scan open until it saves.'
            : FINISH_COPY.noCopyLine, 'fp-finish-state-line'))
          setPinned([
            fpButton(doc, { label: FINISH_COPY.tryAgain, kind: 'primary', block: true, onClick: ending.tryAgain }),
            fpButton(doc, { label: FINISH_COPY.keepOpen, kind: 'secondary', block: true, onClick: ending.keepOpen }),
          ])
          setLeave(ending.keepOpen)
          return
        }
      }
    },
    onLeave(leave) {
      setLeave(leave)
    },
  }
}
