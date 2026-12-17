/**
 * Asks for one line of text in the shell's dialog (./shell-dialog.ts): a name for a room or for a thing. The dialog stays
 * open, saying why, until `save` takes it. Close and Escape leave everything as it was.
 */
import { openShellDialog } from './shell-dialog.ts'
import { uid } from './fp/dom.ts'

export interface AskTextOptions {
  title: string
  /** The field's label. */
  label: string
  value: string
  action: string
  /** Said when the field is empty. */
  missing: string
  maxLength?: number
  /** Names offered as they are typed. */
  suggestions?: readonly string[]
  /** Resolves with null once it is saved, or with why it wasn't. */
  save(text: string): Promise<string | null>
}

export function askText(options: AskTextOptions, doc: Document = document): HTMLDialogElement {
  const id = uid('ask-text')
  const form = doc.createElement('form')
  form.className = 'cs-ask-text'
  const label = doc.createElement('label')
  label.htmlFor = id
  label.textContent = options.label
  const input = doc.createElement('input')
  input.id = id
  input.type = 'text'
  input.autocomplete = 'off'
  input.maxLength = options.maxLength ?? 80
  input.value = options.value
  const why = doc.createElement('p')
  why.setAttribute('role', 'alert')
  const save = doc.createElement('button')
  save.type = 'submit'
  save.className = 'cs-btn cs-btn-primary'
  save.textContent = options.action
  form.append(label, input)
  if (options.suggestions?.length) {
    const list = doc.createElement('datalist')
    list.id = `${id}-names`
    for (const name of options.suggestions) {
      const option = doc.createElement('option')
      option.value = name
      list.append(option)
    }
    input.setAttribute('list', list.id)
    form.append(list)
  }
  form.append(why, save)
  const dialog = openShellDialog(options.title, [form], doc)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = input.value.replace(/\s+/g, ' ').trim()
    if (!text) {
      why.textContent = options.missing
      input.focus()
      return
    }
    if (text === options.value) {
      dialog.close()
      return
    }
    save.disabled = true
    void options.save(text).then((problem) => {
      save.disabled = false
      if (problem === null) dialog.close()
      else why.textContent = problem
    })
  })
  input.focus()
  input.select()
  return dialog
}
