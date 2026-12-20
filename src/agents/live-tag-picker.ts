import { tagCounts } from './walk-context.ts'
import { lucideIcon } from '../ui/icons.ts'

/** The filter lives outside the question form. Searches and custom names stay on the device. */
export function liveTagPicker(element: HTMLElement, labels: () => string[], choose: (label: string) => void) {
  const bar = document.createElement('label')
  bar.innerHTML = lucideIcon('search', { size: '18' })
  const filter = document.createElement('input')
  filter.type = 'search'
  filter.placeholder = 'Filter tags locally'
  filter.setAttribute('aria-label', 'Filter tags on this device')
  filter.autocomplete = 'off'
  filter.autocapitalize = 'off'
  filter.spellcheck = false
  bar.append(filter)
  const result = document.createElement('p')
  result.setAttribute('role', 'status')
  const list = document.createElement('div')
  const rows = new Map<string, HTMLButtonElement>()
  let stale = false

  function applyFilter() {
    const query = filter.value.trim().toLowerCase()
    let visible = 0
    for (const [name, row] of rows) {
      const hidden = !name.includes(query)
      if (row.hidden !== hidden) row.hidden = hidden
      if (!hidden) visible++
    }
    const message = !rows.size ? 'No named tags yet. Scan an object or add one in Things.'
      : !visible ? 'No matching tags. Try a shorter name.'
      : stale ? 'That tag is gone. Choose another to highlight.'
      : 'Tap a tag to highlight it.'
    if (message !== result.textContent) result.textContent = message
  }
  filter.oninput = () => {
    stale = false
    applyFilter()
    element.scrollTop = 0
  }

  function refresh() {
    if (element.hidden) return
    const counts = tagCounts(labels())
    counts.delete('object')
    // Keep existing rows in place under the user's finger as new sightings arrive.
    for (const [name, row] of rows) {
      if (counts.has(name)) continue
      if (document.activeElement === row) filter.focus({ preventScroll: true })
      row.remove()
      rows.delete(name)
    }
    const additions: string[] = []
    for (const [name, count] of counts) {
      const number = rows.get(name)?.lastElementChild
      if (!number) additions.push(name)
      else if (number.textContent !== String(count)) number.textContent = String(count)
    }
    for (const name of additions.sort((a, b) => a.localeCompare(b))) {
      const row = document.createElement('button')
      row.type = 'button'
      row.textContent = name
      const number = document.createElement('span')
      number.textContent = String(counts.get(name))
      row.append(number)
      row.onclick = () => choose(name)
      rows.set(name, row)
      list.append(row)
    }
    applyFilter()
  }

  return {
    refresh,
    show(missing: boolean) {
      stale = missing
      filter.value = ''
      element.replaceChildren(bar, result, list)
      element.hidden = false
      element.scrollTop = 0
      refresh()
    },
    hide() {
      element.hidden = true
      filter.value = ''
      rows.clear()
      list.replaceChildren()
      element.replaceChildren()
    },
  }
}
