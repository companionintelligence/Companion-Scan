/**
 * Find a thing, in the editor's top bar: what is typed is looked for in every room. The answers are listed under it and the
 * view marks them where they are. Picking one goes there and empties the box (wave 30, docs/factory/30-editor-redesign/0006).
 *
 * The words are the ones the phone's search takes (`parseObjectFilter`, ./object-filter.ts): several with commas or spaces,
 * and a minus in front of one to leave it out, as in `-wall -floor`.
 */
import type { RoomPhoto } from '../project/room-model.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { findThingIn, inRoomsThatOpened, nothingCalled, thingsCalled } from '../ui/fp/home-copy.ts'
import { roomsDidntOpen } from '../ui/fp/view-copy.ts'
import { thingThumbs } from '../ui/fp/thing-rows.ts'
import type { PanelThing } from './home-panel-model.ts'

const THUMB_PX = 40

export interface FoundThing extends PanelThing {
  /** Living room. Seen today. */
  where: string
}

export interface FindBoxHost {
  placeName(): string
  /** The rooms that didn't open, whose things search can't know: their names. Absent or empty, every room opened. */
  missing?(): readonly string[]
  /** The place's things these words leave. */
  find(words: string): readonly FoundThing[]
  /** What is looked for now, for the view to mark. Empty when nothing is. */
  typed(words: string): void
  open(thing: FoundThing): void
  photo(photo: RoomPhoto): Promise<string | null>
}

export interface FindBox {
  /** What the place holds changed, or it is another place. */
  refresh(): void
  /** Empties the box and puts the view back. True when there was something in it. */
  clear(): boolean
  focus(): void
  search(words: string): void
}

export function createFindBox(host: FindBoxHost, doc: Document = document): FindBox {
  const input = doc.getElementById('find-thing') as HTMLInputElement
  const pop = doc.getElementById('find-results')!
  const box = doc.getElementById('find-box')!
  const thumbs = thingThumbs(doc, (photo) => host.photo(photo), THUMB_PX)
  let found: readonly FoundThing[] = []
  /** The answer the arrow keys are on. */
  let at = 0

  const words = (): string => input.value.trim()
  const open = (on: boolean): void => {
    pop.hidden = !on
    input.setAttribute('aria-expanded', String(on))
    if (!on) input.removeAttribute('aria-activedescendant')
  }
  const mark = (): void => {
    const rows = [...pop.querySelectorAll<HTMLElement>('[role="option"]')]
    for (const [index, row] of rows.entries()) {
      row.classList.toggle('is-on', index === at)
      row.setAttribute('aria-selected', String(index === at))
    }
    const row = rows[at]
    if (!row) return input.removeAttribute('aria-activedescendant')
    input.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  }
  const draw = (): void => {
    const asked = words()
    if (!asked) return open(false)
    found = host.find(asked)
    at = Math.min(at, Math.max(0, found.length - 1))
    // "2 things called lamp", or with words left out only how many are left.
    const counted = /(^|[\s,])-|(?:^|\s)in\s/i.test(asked) ? `${found.length} ${found.length === 1 ? 'thing' : 'things'}` : thingsCalled(found.length, asked)
    // Search knows only the rooms that opened, so it says which it couldn't look in (docs/factory/31-editor-opening/0001).
    const missing = host.missing?.() ?? []
    const answer = missing.length > 0
      ? inRoomsThatOpened(found.length > 0 ? counted : null, asked, roomsDidntOpen(missing))
      : found.length > 0 ? counted : nothingCalled(asked, host.placeName())
    const say = h(doc, 'p', 'ed-say', { role: 'status' }, [answer])
    const rows = found.map((thing, index) => {
      const row = h(doc, 'div', 'ed-row is-link', { role: 'option', id: `find-answer-${index}`, 'data-thing': thing.id }, [
        h(doc, 'span', 'ed-thumb', {}, [thumbs.thumb({ photo: thing.photo, label: thing.name })]),
        h(doc, 'span', 'ed-row-words', {}, [h(doc, 'span', 'ed-row-title', {}, [thing.unsure ? `${thing.name}?` : thing.name]), h(doc, 'span', 'ed-row-sub', {}, [thing.where])]),
      ])
      row.addEventListener('click', () => pick(thing))
      return row
    })
    pop.replaceChildren(say, h(doc, 'div', '', { role: 'listbox', id: 'find-answers', 'aria-label': findThingIn(host.placeName()) }, rows))
    open(true)
    mark()
  }
  const clear = (): boolean => {
    const had = input.value !== ''
    input.value = ''
    at = 0
    open(false)
    if (had) host.typed('')
    return had
  }
  const pick = (thing: FoundThing): void => {
    clear()
    input.blur()
    host.open(thing)
  }

  input.addEventListener('input', () => {
    at = 0
    host.typed(words())
    draw()
  })
  input.addEventListener('focus', () => { if (words()) draw() })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (found.length === 0 || !words()) return
      event.preventDefault()
      at = (at + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length
      mark()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const thing = words() ? found[at] : undefined
      if (thing) pick(thing)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (!clear()) input.blur()
    }
  })
  // The answers go with the box. What is typed stays and the view stays on it, until it is emptied.
  box.addEventListener('focusout', (event) => {
    const to = event.relatedTarget as Node | null
    if (!to || (!box.contains(to) && !pop.contains(to))) open(false)
  })
  // A press on an answer keeps the box's focus, or the answers would be gone before the click.
  pop.addEventListener('pointerdown', (event) => event.preventDefault())
  // On a phone Find is an icon, and used it takes the whole bar with Cancel beside it (docs/factory/31-editor-opening/0002).
  // Cancel empties the box and lets it go, as Esc does twice. A click focuses the button in Chrome, which is in the box too.
  const cancel = doc.getElementById('find-cancel')
  cancel?.addEventListener('click', () => {
    clear()
    input.blur()
    cancel.blur()
  })
  doc.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
    if ((event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="dialog"], dialog')) return
    event.preventDefault()
    input.focus()
    input.select()
  })

  // viewer.html draws the icon for the first paint.
  const label = box.querySelector('label')
  if (label && !label.querySelector('svg')) label.prepend(iconEl(doc, 'search', 18))
  const refresh = (): void => {
    const asks = findThingIn(host.placeName())
    if (input.placeholder !== asks) {
      input.placeholder = asks
      input.setAttribute('aria-label', asks)
    }
    if (!pop.hidden) draw()
  }
  refresh()
  return {
    refresh, clear, focus: () => input.focus(),
    search(value) {
      input.value = value
      input.focus()
      input.dispatchEvent(new Event('input', { bubbles: true }))
    },
  }
}
