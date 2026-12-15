/**
 * The screen half of the re-anchor flow (./reanchor-flow.ts), in wave 29's design (docs/factory/29-footprint-redesign/0010).
 * A drift check starts from More's Check it lines up row during a walk (A14, src/ui/fp/walk-sheets.ts), which reads
 * `ReanchorFlow.checkOffered` when More opens, so this view draws no control for it.
 *
 * The flow decides what is asked and what the words are; this file draws it and reports presses and canvas taps. It
 * keeps to the standard DOM (`createElement`, `appendChild`, `addEventListener`) so a small stand-in document can drive
 * it in a Node test, and the Playwright spec (tests/mock-reanchor.spec.ts) drives the real one.
 *
 * ## Two shapes
 *
 * The frame-shift question (A25c1), and saving the part it leads to, are a bottom sheet over the dimmed camera: a grab
 * handle, the title, its line, a hairline and the two choices the same size. The check (A25c2, A25c3) is a glass card
 * under the coach, with the stored photo of the mark it is about (`loadPhoto`) beside its words, so the camera below it
 * stays free for the tap. Both are one element, `#reanchor-banner`, whose `data-kind` says which (public/styles/app.css).
 * Neither is a modal: the camera behind stays tappable, and recording is held by the flow, not by the page.
 *
 * ## Taps
 *
 * The flow asks for canvas taps only while a check is waiting for one and ignores the rest, so this file reports every
 * single-finger tap on the camera canvas and does not decide. A real touch fires `touchstart` and then `pointerdown`
 * for one tap, so `pointerdown` skips touch, as the calibration card's does (src/ar/project-calibration.ts). Neither
 * calls `preventDefault`: the tap is for whoever else is listening too.
 */
import type { Prompt, ReanchorView } from './reanchor-flow.ts'
import { listenForCanvasTaps } from './canvas-taps.ts'

export const BANNER_ID = 'reanchor-banner'


export interface ReanchorViewOptions {
  /** The camera canvas the person taps. */
  canvas: HTMLCanvasElement
  /** Defaults to the page's document. A test passes a stand-in. */
  doc?: Document
  /** The stored photo of a mark, as a URL (a blob URL is released when it is replaced), or null when there is none. */
  loadPhoto?: (mark: 'landmark' | 'heading') => Promise<string | null>
}

interface Parts {
  banner: HTMLElement
  photo: HTMLElement
  img: HTMLImageElement
  text: HTMLElement
  detail: HTMLElement
  actions: HTMLElement
}

/** The prompts drawn as a bottom sheet (A25c1); the rest are the card under the coach. */
const SHEET_KINDS: ReadonlySet<Prompt['kind']> = new Set(['interruption', 'save-failed', 'saving'])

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
  /** The mark whose photo is shown, and its URL, so a prompt about the same mark does not load it again. */
  let shownPhoto: { mark: 'landmark' | 'heading'; url: string } | null = null
  let photoAsk = 0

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
    banner.className = 'fp-reanchor'
    banner.setAttribute('role', 'alert')
    banner.hidden = true
    const grab = doc.createElement('div')
    grab.className = 'fp-sheet-grab reanchor-grab'
    grab.setAttribute('aria-hidden', 'true')
    const photo = doc.createElement('figure')
    photo.className = 'reanchor-photo'
    photo.hidden = true
    const img = doc.createElement('img')
    img.setAttribute('alt', 'The camera view when this mark was left')
    photo.appendChild(img)
    const words = doc.createElement('div')
    words.className = 'reanchor-words'
    const text = doc.createElement('p')
    text.className = 'reanchor-text'
    const detail = doc.createElement('p')
    detail.className = 'reanchor-detail'
    detail.hidden = true
    words.appendChild(text)
    words.appendChild(detail)
    const ask = doc.createElement('div')
    ask.className = 'reanchor-ask'
    ask.appendChild(photo)
    ask.appendChild(words)
    const actions = doc.createElement('div')
    actions.className = 'reanchor-actions'
    banner.appendChild(grab)
    banner.appendChild(ask)
    banner.appendChild(actions)
    doc.body.appendChild(banner)

    // One single-finger tap is `touchstart` and then `pointerdown`, so `pointerdown` skips touch, as the calibration
    // card's does: both read a tap through ./canvas-taps.ts. Neither calls `preventDefault`: the tap is for whoever else
    // listens. The banner lives as long as the page, so its listeners are never removed.
    listenForCanvasTaps(canvas, tapAt)

    parts = { banner, photo, img, text, detail, actions }
    return parts
  }

  /** Show the stored photo of `mark`, or none. A photo that answers after another prompt asked for another is dropped. */
  const showPhoto = (mark: 'landmark' | 'heading' | undefined): void => {
    const { photo, img } = ensure()
    const ask = ++photoAsk
    if (!mark || !options.loadPhoto) {
      photo.hidden = true
      return
    }
    if (shownPhoto?.mark === mark) {
      photo.hidden = false
      return
    }
    photo.hidden = true
    void options.loadPhoto(mark).catch(() => null).then((url) => {
      if (ask !== photoAsk || !url) {
        if (url && url.startsWith('blob:')) URL.revokeObjectURL(url)
        return
      }
      if (shownPhoto?.url.startsWith('blob:')) URL.revokeObjectURL(shownPhoto.url)
      shownPhoto = { mark, url }
      img.src = url
      photo.hidden = false
    })
  }

  const clearActions = (): void => {
    for (const button of buttons) button.remove()
    buttons = []
  }

  return {
    showPrompt(prompt: Prompt): void {
      const { banner, text, detail, actions } = ensure()
      banner.setAttribute('data-kind', prompt.kind)
      banner.setAttribute('data-shape', SHEET_KINDS.has(prompt.kind) ? 'sheet' : 'card')
      banner.setAttribute('aria-busy', prompt.busy ? 'true' : 'false')
      text.textContent = prompt.text
      detail.textContent = prompt.detail ?? ''
      detail.hidden = !prompt.detail
      showPhoto(prompt.photo)
      clearActions()
      for (const action of prompt.actions) {
        const button = doc.createElement('button')
        button.setAttribute('type', 'button')
        button.className = `fp-btn is-block is-camera ${action.primary ? 'is-primary' : 'is-secondary'}`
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
    // Whether a check is on offer is read by More's row when it opens (ReanchorFlow.checkOffered): nothing to draw here.
    setCheckButton(): void {},
    bind(next: { check(): void; tap(x: number, y: number): void }): void {
      handlers = next
    },
  }
}
