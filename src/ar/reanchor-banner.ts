/**
 * The screen half of the re-anchor flow (./reanchor-flow.ts): one banner that asks, and one control that starts a
 * drift check.
 *
 * The flow decides what is asked and what the words are; this file draws it and reports presses and canvas taps. It
 * keeps to the standard DOM (`createElement`, `appendChild`, `addEventListener`) so a small stand-in document can drive
 * it in a Node test, and the Playwright spec (tests/mock-reanchor.spec.ts) drives the real one.
 *
 * ## Where it sits, and why its styles are here
 *
 * The banner sits low on the screen, above the capture button, where the calibration card already asks its questions
 * (#project-calibration, index.html): a decision belongs where the person is already looking for one, and the HUD at the
 * top is sized against an occlusion budget that a second card would break. On a screen too short to leave room there, a
 * phone on its side, it goes down over the capture button, which turns a capture away while a choice is open. Its words
 * scroll when they are longer than the room it has, and its buttons stay in view. It takes pointer events itself and
 * nothing around it, so the camera behind stays tappable. Its rules, and the Check drift control's, are written into the page
 * by this file the first time it is used, instead of into index.html, which several packages are editing at once and
 * whose copy is held to a word budget (tests/unit/node/startup_word_budget.test.ts). Nothing here is part of the start
 * screen.
 *
 * ## Taps
 *
 * The flow asks for canvas taps only while a check is waiting for one and ignores the rest, so this file reports every
 * single-finger tap on the camera canvas and does not decide. A real touch fires `touchstart` and then `pointerdown`
 * for one tap, so `pointerdown` skips touch, as the calibration card's does (src/ar/project-calibration.ts). Neither
 * calls `preventDefault`: the tap is for whoever else is listening too.
 */
import type { Prompt, ReanchorView } from './reanchor-flow.ts'
import { CHECK_DRIFT_LABEL, CHECK_DRIFT_TITLE } from './reanchor-copy.ts'
import { listenForCanvasTaps } from './canvas-taps.ts'

export const BANNER_ID = 'reanchor-banner'
export const CHECK_BUTTON_ID = 'check-drift-btn'


export interface ReanchorViewOptions {
  /** The camera canvas the person taps. */
  canvas: HTMLCanvasElement
  /** Defaults to the page's document. A test passes a stand-in. */
  doc?: Document
}

interface Parts {
  banner: HTMLElement
  text: HTMLElement
  detail: HTMLElement
  actions: HTMLElement
  check: HTMLElement
}

/**
 * The view the flow draws with. Nothing is added to the page until the flow first has something to show: a scan that is
 * never calibrated against a Place, which is most of them, pays no markup and no stylesheet for a flow it never uses.
 */
export function createReanchorView(options: ReanchorViewOptions): ReanchorView {
  const doc = options.doc ?? document
  const { canvas } = options
  let handlers: { check(): void; tap(x: number, y: number): void } | null = null
  let parts: Parts | null = null
  let buttons: HTMLElement[] = []

  const tapAt = (clientX: number, clientY: number): void => {
    const rect = canvas.getBoundingClientRect()
    // A zero-size canvas (mid-layout) would divide to NaN, which the flow's reader would take for a coordinate.
    if (!(rect.width > 0) || !(rect.height > 0)) return
    handlers?.tap((clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height)
  }

  function ensure(): Parts {
    if (parts) return parts
    const banner = doc.createElement('div')
    banner.id = BANNER_ID
    banner.setAttribute('role', 'alert')
    banner.hidden = true
    const text = doc.createElement('p')
    text.className = 'reanchor-text'
    const detail = doc.createElement('p')
    detail.className = 'reanchor-detail'
    detail.hidden = true
    const actions = doc.createElement('div')
    actions.className = 'reanchor-actions'
    banner.appendChild(text)
    banner.appendChild(detail)
    banner.appendChild(actions)
    doc.body.appendChild(banner)

    const check = doc.createElement('button')
    check.id = CHECK_BUTTON_ID
    check.setAttribute('type', 'button')
    check.setAttribute('title', CHECK_DRIFT_TITLE)
    check.setAttribute('aria-label', `${CHECK_DRIFT_LABEL}: ${CHECK_DRIFT_TITLE}`)
    check.textContent = CHECK_DRIFT_LABEL
    check.hidden = true
    check.addEventListener('click', () => handlers?.check())
    doc.body.appendChild(check)

    // One single-finger tap is `touchstart` and then `pointerdown`, so `pointerdown` skips touch, as the calibration
    // card's does: both read a tap through ./canvas-taps.ts. Neither calls `preventDefault`: the tap is for whoever else
    // listens. The banner lives as long as the page, so its listeners are never removed.
    listenForCanvasTaps(canvas, tapAt)

    parts = { banner, text, detail, actions, check }
    return parts
  }

  const clearActions = (): void => {
    for (const button of buttons) button.remove()
    buttons = []
  }

  return {
    showPrompt(prompt: Prompt): void {
      const { banner, text, detail, actions } = ensure()
      banner.setAttribute('data-kind', prompt.kind)
      banner.setAttribute('aria-busy', prompt.busy ? 'true' : 'false')
      text.textContent = prompt.text
      detail.textContent = prompt.detail ?? ''
      detail.hidden = !prompt.detail
      clearActions()
      for (const action of prompt.actions) {
        const button = doc.createElement('button')
        button.setAttribute('type', 'button')
        button.setAttribute('data-action', action.id)
        button.setAttribute('data-primary', action.primary ? 'true' : 'false')
        button.textContent = action.label
        button.addEventListener('click', () => action.run())
        actions.appendChild(button)
        buttons.push(button)
      }
      banner.hidden = false
    },
    hidePrompt(): void {
      if (!parts) return
      parts.banner.hidden = true
      clearActions()
    },
    setCheckButton(state: { visible: boolean }): void {
      if (!parts && !state.visible) return
      ensure().check.hidden = !state.visible
    },
    bind(next: { check(): void; tap(x: number, y: number): void }): void {
      handlers = next
    },
  }
}
