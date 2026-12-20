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
  const step = h(doc, 'button', 'fp-guide-step', { type: 'button' })
  const dismiss = h(doc, 'button', 'fp-guide-stop', { type: 'button', 'aria-label': 'Dismiss guide' }, ['×'])
  const card = h(doc, 'section', 'fp-guide', { 'aria-label': 'Companion guide' }, [
    h(doc, 'div', '', { role: 'status', 'aria-atomic': 'true' }, [title, detail]), step, dismiss,
  ])
  card.hidden = true
  hud.append(card)
  let guide: RescanGuide | undefined
  let matches: string[] = []
  let next = false
  function close() {
    guide = undefined
    next = false
    card.hidden = true
    matches = []
    focus(matches)
  }
  function update(sample = guide && read()) {
    if (!guide) return
    const view = sample && guide.update(sample)
    if (!view) return close()
    matches = view.keys
    focus(matches)
    if (title.textContent !== view.title) title.textContent = view.title
    if (detail.textContent !== view.detail) detail.textContent = view.detail
    next = view.done
    card.classList.toggle('is-done', next)
    const caption = next ? 'Next' : 'List'
    if (step.textContent !== caption) step.textContent = caption
    step.hidden = !view.done && !matches.length
    card.hidden = false
  }
  function start(kind?: string) {
    const sample = read()
    if (!sample) return close()
    guide = new RescanGuide(sample.scope, kind)
    update(sample)
  }
  function advance() {
    guide?.next()
    update()
  }
  step.addEventListener('click', () => {
    if (next) return advance()
    update()
    if (matches.length) list(matches)
  })
  dismiss.addEventListener('click', close)
  // The WebXR panel can request exactly the same local checks without opening a DOM dialog.
  card.addEventListener('scan:xr-guide', () => next ? advance() : start())
  card.addEventListener('scan:xr-dismiss-guide', close)
  return { start, update, close }
}
