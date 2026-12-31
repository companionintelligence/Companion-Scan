/**
 * Text fields: a label above, a 52 px box, help under it and, when something is wrong, an inline error (the design's
 * error card, inline form): a 16 px circle-alert in red and the message in Text colour, a 2 px red border,
 * `aria-invalid` and `aria-describedby`. Text is 17 px so iOS never zooms on focus.
 */
import { h, iconEl, uid } from './dom.ts'

export interface FieldOptions {
  label: string
  value?: string
  placeholder?: string
  help?: string
  /** Muted text inside the box before the value, as `https://`. */
  prefix?: string
  type?: 'text' | 'url' | 'search' | 'email'
  inputMode?: 'text' | 'url' | 'search' | 'email'
  autocomplete?: string
  /** A field this many lines tall, which takes a line break. */
  lines?: number
}

export interface Field {
  element: HTMLElement
  input: HTMLInputElement
}

export function fpField(doc: Document, options: FieldOptions): Field {
  const inputId = uid('fp-field')
  // A textarea has all of an input that a field uses: its value, its placeholder and its events.
  const input = (options.lines
    ? h(doc, 'textarea', 'fp-input-el', { id: inputId, rows: String(options.lines), autocapitalize: 'off', spellcheck: 'false' })
    : h(doc, 'input', 'fp-input-el', { id: inputId, type: options.type ?? 'text', autocapitalize: 'off', spellcheck: 'false' })) as HTMLInputElement
  if (options.value) input.value = options.value
  if (options.placeholder) input.placeholder = options.placeholder
  if (options.inputMode) input.setAttribute('inputmode', options.inputMode)
  if (options.autocomplete) input.setAttribute('autocomplete', options.autocomplete)
  const box = h(doc, 'div', options.lines ? 'fp-input is-lines' : 'fp-input', {}, [
    options.prefix ? h(doc, 'span', 'fp-input-prefix', { 'aria-hidden': 'true' }, [options.prefix]) : null,
    input,
  ])
  const element = h(doc, 'div', 'fp-field', {}, [
    h(doc, 'label', 'fp-field-label', { for: inputId }, [options.label]),
    box,
  ])
  if (options.help) {
    const help = h(doc, 'p', 'fp-field-help', { id: uid('fp-help') }, [options.help])
    element.append(help)
    input.setAttribute('aria-describedby', help.id)
  }
  return { element, input }
}

/** Shows `message` under the field, or clears it with null. The help line stays named after the error. */
export function setFieldError(doc: Document, field: Field, message: string | null): void {
  const old = field.element.querySelector('.fp-field-error')
  const help = field.element.querySelector('.fp-field-help')
  const box = field.element.querySelector('.fp-input')
  if (message === null) {
    old?.remove()
    box?.classList.remove('is-error')
    field.input.removeAttribute('aria-invalid')
    if (help) field.input.setAttribute('aria-describedby', help.id)
    else field.input.removeAttribute('aria-describedby')
    return
  }
  box?.classList.add('is-error')
  field.input.setAttribute('aria-invalid', 'true')
  if (old) {
    const text = old.querySelector('.fp-field-error-text')
    if (text) text.textContent = message
    return
  }
  const error = h(doc, 'p', 'fp-field-error', { id: uid('fp-error') }, [
    iconEl(doc, 'circle-alert', 16),
    h(doc, 'span', 'fp-field-error-text', {}, [message]),
  ])
  field.element.querySelector('.fp-input')?.after(error)
  field.input.setAttribute('aria-describedby', help ? `${error.id} ${help.id}` : error.id)
}
