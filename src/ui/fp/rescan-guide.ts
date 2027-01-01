import { RescanGuide, type GuideSample, type GuideTarget, type GuideView } from '../../capture/rescan-guide.ts'
import type { RescanPatch } from '../../capture/rescan-patches.ts'
import type { GuideTile } from '../../capture/footprint-tiles.ts'
import { h } from './dom.ts'
import { prepareRescan, type Pointing, type RescanIntent } from '../../capture/rescan-conversation.ts'

// Keep local keys out of DOM attributes. A new HUD never inherits a previous walk's guide.
const targets = new WeakMap<HTMLElement, GuideTarget>()
export function guideTarget(card: HTMLElement) { return targets.get(card) }

/** One camera card, refreshed on the scanner's existing tick. No separate render loop. */
export function mountRescanGuide(
  hud: HTMLElement,
  read: () => GuideSample | null,
  focus: (keys: string[]) => void,
  list: (keys: string[]) => void,
  mark?: (patch?: RescanPatch, tile?: GuideTile) => void,
  /** A line for the camera's toast when the guide closes itself, so the card never just vanishes (#969). */
  ended?: (text: string) => void,
) {
  const doc = hud.ownerDocument
  const title = h(doc, 'strong', 'fp-guide-title')
  const detail = h(doc, 'span', 'fp-guide-detail')
  const proof = h(doc, 'span', 'fp-guide-proof')
  const pause = h(doc, 'span', 'fp-guide-pause', {}, ['Guide paused. Follow the camera prompt.'])
  const step = h(doc, 'button', 'fp-guide-step', { type: 'button' })
  const dismiss = h(doc, 'button', 'fp-guide-stop', { type: 'button', 'aria-label': 'Dismiss guide' }, ['×'])
  const card = h(doc, 'section', 'fp-guide', { 'aria-label': 'Companion guide' }, [
    h(doc, 'div', '', { role: 'status', 'aria-atomic': 'true' }, [proof, title, detail, pause]), step, dismiss,
  ])
  card.hidden = true
  hud.append(card)
  let guide: RescanGuide | undefined
  let selection: (() => { key: string; identity?: string } | undefined) | undefined
  let matches: string[] = []
  let next = false
  let skip = false
  function setMatches(keys: string[]) {
    // The overlay builds a focus set. Keep it across pose ticks with unchanged tags.
    if (keys.length === matches.length && keys.every((key, index) => key === matches[index])) return
    matches = keys
    focus(matches)
    card.classList.toggle('has-matches', matches.length > 0)
  }
  function close() {
    clearPress()
    mark?.()
    targets.delete(card)
    guide = undefined
    selection = undefined
    next = false
    skip = false
    card.hidden = true
    setMatches([])
  }
  function update(sample = guide && read()) {
    if (!guide) return
    if (selection && sample) {
      const target = selection()
      const tag = target && sample.tags.find(t => t.key === target.key && t.identity === target.identity)
      if (!sample.tracking || !tag || tag.unplaced) return close()
      sample = { ...sample, tags: [tag] }
    }
    const view = sample && guide.update(sample)
    if (view) {
      show(view)
      return view.progress
    }
    // An unfinished rescan says why it ended, until it is dismissed or another guide starts (#969).
    const why = sample && !next && guide.startedOver(sample)
    const said = sample && !next && !why && guide.endedBy(sample)
    close()
    if (said) ended?.(said)
    if (why) show({ title: 'Rescan stopped', detail: why, keys: [], done: false, canSkip: false, nextTip: false })
  }
  function show(view: GuideView) {
    mark?.(view.patch, view.tile)
    if (view.target) targets.set(card, view.target)
    else targets.delete(card)
    setMatches(view.keys)
    const evidence = view.evidence ?? ''
    if (card.dataset.evidence !== evidence) {
      card.dataset.evidence = evidence
      proof.hidden = !evidence
      proof.textContent = view.evidence ? ({
        depth: 'Depth verified', angles: 'Two views', image: 'Photo only', object: 'Tag confirmed', map: 'Map only',
      })[view.evidence] : ''
    }
    if (title.textContent !== view.title) title.textContent = view.title
    if (detail.textContent !== view.detail) detail.textContent = view.detail
    next = view.done || view.nextTip
    skip = view.canSkip
    card.classList.toggle('is-done', view.done)
    card.classList.toggle('has-next-tip', view.nextTip)
    card.classList.toggle('can-skip', skip)
    const caption = next ? 'Next' : skip ? 'Skip' : 'List'
    if (step.textContent !== caption) step.textContent = caption
    const hideStep = !next && !skip && !matches.length
    if (step.hidden !== hideStep) step.hidden = hideStep
    if (card.hidden) card.hidden = false
  }
  function start(kind?: string, selected?: typeof selection) {
    const sample = read()
    if (!sample) return close()
    selection = selected
    guide = new RescanGuide(sample.scope, kind, sample.walkKey)
    update(sample)
  }
  function advance() {
    guide?.next(skip)
    update()
  }
  function openList() {
    update()
    if (!matches.length || next || skip) return
    // WebKit doesn't focus a tapped button. Return here when the sheet closes.
    step.focus({ preventScroll: true })
    list(matches)
  }
  step.addEventListener('click', () => next || skip ? advance() : openList())
  // A camera reframe can move List between finger-up and WebKit's emulated
  // mouse click. Commit a single tap on release while it still hits List.
  // Keep the native click path for keyboard, mouse, Skip and Next.
  let press: { guide: RescanGuide; finger: Touch; cancelled: boolean } | undefined
  function cancelTap() {
    if (press) press.cancelled = true
  }
  function clearPress() {
    if (!press) return
    doc.removeEventListener('touchstart', cancelTap, true)
    press = undefined
  }
  step.addEventListener('touchstart', event => {
    const finger = event.touches[0]
    if (!guide || next || skip || !matches.length || event.touches.length !== 1 || !finger) return
    press = { guide, finger, cancelled: false }
    // A second finger can land and lift elsewhere while this finger stays still.
    doc.addEventListener('touchstart', cancelTap, { capture: true, passive: true, once: true })
  }, { passive: true })
  function sameTap(start: Touch, end: Touch | undefined) {
    return end && start.identifier === end.identifier &&
      Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= 10
  }
  step.addEventListener('touchmove', event => {
    if (press && (event.touches.length !== 1 || !sameTap(press.finger, event.touches[0]))) cancelTap()
  }, { passive: true })
  step.addEventListener('touchcancel', clearPress)
  step.addEventListener('touchend', event => {
    const tap = press
    clearPress()
    if (!tap || !event.cancelable || event.defaultPrevented || event.touches.length) return
    event.preventDefault() // Don't send a second click to the sheet or the camera behind it.
    const end = event.changedTouches[0]
    if (tap.cancelled || guide !== tap.guide || next || skip || !end || !sameTap(tap.finger, end)) return
    if (doc.elementFromPoint(end.clientX, end.clientY) === step) openList()
  }, { passive: false })
  dismiss.addEventListener('click', close)
  // The WebXR panel can request exactly the same local checks without opening a DOM dialog.
  card.addEventListener('scan:xr-guide', () => next || skip ? advance() : start())
  card.addEventListener('scan:xr-dismiss-guide', close)
  function talk(intent: RescanIntent, pointing: Pointing) {
    return prepareRescan(intent, pointing, read, () => guide, nextGuide => {
      if (!nextGuide) return close()
      clearPress()
      selection = undefined
      guide = nextGuide
      update()
    })
  }
  return { start, update, close, talk, guiding: () => !!guide?.subject() }
}
