/**
 * The small form that names an object added by hand (from the Add object tool in the 3D view or a click on the Room
 * map): a label typed or picked from a short list, then Add or Cancel. One at a time: asking again while it is open
 * answers the earlier question with null.
 */
import { escapeHtml } from './html.ts'
import { MAX_LABEL_CHARS } from '../shared/tag-limits.ts'

export interface LabelPromptOptions {
  /** Where the object goes, for the form's title ("in Living room"). */
  where: string
  /** Labels offered in the list: the editor's quick list first, then the labels already in the Place. */
  suggestions: readonly string[]
}

let pending: ((label: string | null) => void) | null = null

/** Asks for the new object's label. Resolves the trimmed label, or null when the person cancels. */
export function promptObjectLabel(options: LabelPromptOptions): Promise<string | null> {
  const prompt = document.getElementById('add-object-prompt')
  const form = document.getElementById('add-object-form') as HTMLFormElement | null
  const input = document.getElementById('add-object-label') as HTMLInputElement | null
  const list = document.getElementById('add-object-labels')
  const title = document.getElementById('add-object-title')
  const quick = document.getElementById('add-object-quick')
  const cancel = document.getElementById('add-object-cancel')
  if (!prompt || !form || !input) return Promise.resolve(null)
  pending?.(null)

  const suggestions = [...new Set(options.suggestions.map((s) => s.trim()).filter(Boolean))]
  if (title) title.textContent = `New object ${options.where}`
  list?.replaceChildren(...suggestions.map((s) => new Option(s, s)))
  if (quick) {
    quick.innerHTML = suggestions.slice(0, 12)
      .map((s) => `<button type="button" class="tag-chip" data-label="${escapeHtml(s)}">${escapeHtml(s)}</button>`)
      .join('')
  }
  input.value = ''
  prompt.hidden = false
  input.focus()

  return new Promise<string | null>((resolve) => {
    const finish = (label: string | null) => {
      if (pending !== answer) return
      pending = null
      prompt.hidden = true
      form.removeEventListener('submit', onSubmit)
      cancel?.removeEventListener('click', onCancel)
      quick?.removeEventListener('click', onQuick)
      prompt.removeEventListener('keydown', onKey)
      resolve(label)
    }
    const answer = (label: string | null) => finish(label)
    const onSubmit = (event: Event) => {
      event.preventDefault()
      const label = input.value.replace(/\s+/g, ' ').trim()
      // The server keeps a label to MAX_LABEL_CHARS (TAM-11), so a longer one would be refused, not cut.
      if (label) finish(label.slice(0, MAX_LABEL_CHARS).trim())
      else input.focus()
    }
    const onCancel = () => finish(null)
    const onQuick = (event: Event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('[data-label]')
      if (button?.dataset['label']) finish(button.dataset['label'])
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        finish(null)
      }
    }
    pending = answer
    form.addEventListener('submit', onSubmit)
    cancel?.addEventListener('click', onCancel)
    quick?.addEventListener('click', onQuick)
    prompt.addEventListener('keydown', onKey)
  })
}

/** True while the form is waiting for an answer. */
export function labelPromptOpen(): boolean {
  return pending !== null
}
