import { RescanGuide, type GuideSample } from '../../capture/rescan-guide.ts'
import { h } from './dom.ts'

/** One camera card, refreshed on the scanner's existing tick. No separate render loop. */
export function mountRescanGuide(
  hud: HTMLElement,
  read: () => GuideSample | null,
  focus: (keys: string[]) => void,
  list: (keys: string[]) => void,
) {
  const doc = hud.ownerDocument
  const title = h(doc, 'strong', 'fp-guide-title')
  const detail = h(doc, 'span', 'fp-guide-detail')
  const pause = h(doc, 'span', 'fp-guide-pause', {}, ['Guide paused. Follow the camera prompt.'])
  const step = h(doc, 'button', 'fp-guide-step', { type: 'button' })
  const dismiss = h(doc, 'button', 'fp-guide-stop', { type: 'button', 'aria-label': 'Dismiss guide' }, ['×'])
  const card = h(doc, 'section', 'fp-guide', { 'aria-label': 'Companion guide' }, [
    h(doc, 'div', '', { role: 'status', 'aria-atomic': 'true' }, [title, detail, pause]), step, dismiss,
  ])
  card.hidden = true
  hud.append(card)
  let guide: RescanGuide | undefined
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
    guide = undefined
    next = false
    skip = false
    card.hidden = true
    setMatches([])
  }
  function update(sample = guide && read()) {
    if (!guide) return
    const view = sample && guide.update(sample)
    if (!view) return close()
    setMatches(view.keys)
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
  function start(kind?: string) {
    const sample = read()
    if (!sample) return close()
    guide = new RescanGuide(sample.scope, kind, sample.walkKey)
    update(sample)
  }
  function advance() {
    guide?.next(skip)
    update()
  }
  step.addEventListener('click', () => {
    if (next || skip) return advance()
    update()
    if (matches.length) list(matches)
  })
  dismiss.addEventListener('click', close)
  // The WebXR panel can request exactly the same local checks without opening a DOM dialog.
  card.addEventListener('scan:xr-guide', () => next || skip ? advance() : start())
  card.addEventListener('scan:xr-dismiss-guide', close)
  return { start, update, close }
}
