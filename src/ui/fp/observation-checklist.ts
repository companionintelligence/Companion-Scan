import type { FieldObservation, ObservationTask } from '../../shared/field-observation.ts'
import { photoHint } from './observation-detail.ts'
import { h, uid } from './dom.ts'

export function editObservation(data: FieldObservation, patch: Partial<FieldObservation>, now = Date.now()): FieldObservation {
  const changedMedia = 'media' in patch && patch.media !== data.media
  // A new picture cannot inherit a person's review of an old one.
  return {
    ...data, ...patch,
    ...(changedMedia ? { marks: [], checklist: data.checklist.map(task => ({ ...task, review: 'needed' as const })) } : {}),
    updatedAt: Math.max(now, data.updatedAt + 1),
  }
}

/** A photo is evidence for a specific checklist row only after the user attaches it.
 * Verifying it takes a second, explicit action. A checkbox records human review. */
export function reviewTask(task: ObservationTask, media?: string): ObservationTask {
  const review = !media || task.review === 'verified' ? 'needed' : task.review === 'attached' ? 'verified' : 'attached'
  return { ...task, review }
}

export function visitChecklist(doc: Document, read: () => FieldObservation, write: (tasks: ObservationTask[]) => void) {
  const list = h(doc, 'ul', 'obs-tasks')
  const count = h(doc, 'span', 'fp-t-secondary')
  const hint = h(doc, 'p', 'fp-field-help')
  const detail = h(doc, 'p', 'fp-field-help', { role: 'status' })
  let lastMedia: string | undefined
  const text = h(doc, 'input', 'fp-input-el', {
    type: 'text', placeholder: 'e.g. Read the model number', 'aria-label': 'Required detail', maxlength: '180',
  })
  const add = h(doc, 'button', '', { type: 'submit' }, ['Add'])
  const form = h(doc, 'form', 'obs-task-form', {}, [h(doc, 'div', 'fp-input', {}, [text]), add])
  function change(items: ObservationTask[]) {
    write(items)
    refresh()
  }
  form.onsubmit = event => {
    event.preventDefault()
    if (!text.value.trim() || read().checklist.length >= 64) return
    change([...read().checklist, { id: crypto.randomUUID(), text: text.value.trim(), review: 'needed' }])
    text.value = ''
    text.focus()
  }
  function refresh() {
    const { media, checklist } = read()
    if (lastMedia !== media) {
      lastMedia = media
      detail.textContent = ''
      if (media) void photoHint(doc, media).then(message => {
        // The user may have removed or replaced the photo during decode.
        if (lastMedia === media && read().media === media) detail.textContent = message
      })
    }
    const complete = checklist.filter(item => item.review === 'verified').length
    count.textContent = checklist.length ? `${complete} of ${checklist.length} verified` : ''
    hint.textContent = media ? 'Attach this capture to each detail it shows. Verify only what you can see.' : 'List the details you need. Add a photo or video to attach evidence.'
    form.hidden = checklist.length >= 64
    list.replaceChildren(...checklist.map(t => {
      const label = t.review === 'needed' ? 'Attach' : t.review === 'attached' ? 'Verify' : 'Reopen'
      const title = h(doc, 'span', '', { id: uid('required') }, [t.text])
      const state = h(doc, 'span', 'fp-t-secondary', {}, [t.review === 'needed' ? 'Needs evidence' : t.review === 'attached' ? 'Attached' : 'Verified by you'])
      const next = h(doc, 'button', '', { type: 'button', 'aria-describedby': title.id }, [label])
      next.disabled = !media
      next.onclick = () => change(checklist.map(item => item.id === t.id ? reviewTask(item, media) : item))
      const remove = h(doc, 'button', '', { type: 'button', 'aria-label': 'Remove ' + t.text }, ['×'])
      remove.onclick = () => change(checklist.filter(item => item.id !== t.id))
      return h(doc, 'li', '', {}, [h(doc, 'div', '', {}, [title, state]), next, remove])
    }))
  }
  refresh()
  const element = h(doc, 'section', 'obs-section', {}, [
    h(doc, 'h2', 'fp-t-heading', {}, ['Visit checklist', count]), hint, detail, list, form,
  ])
  return { element, refresh }
}
