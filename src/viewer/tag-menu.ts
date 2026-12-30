/**
 * What a thing is filed under: its name and its Companion Memory category, from the one tag menu every scanner offers
 * (TAG_MENU, src/shared/thing-categories.ts; wave 25 ticket 0004, wave 27 ticket 0004). It is in the picked thing's
 * panel, under More details.
 *
 * The thing's current tag is above the groups. A group's chip files the thing under that category and opens the group. A
 * label in the open group renames it and files it under the group, in one save. Every change goes through the host's
 * `save`, the editor's one write path.
 */
import { h } from '../ui/fp/dom.ts'
import { OTHER_LABEL, TAG_MENU, thingCategoryFor, type TagMenuGroup, type ThingCategory } from '../shared/thing-categories.ts'
import { categoryOf, categoryWhose, openTagGroup, type PhotoObject } from './photo-inventory.ts'
import type { ObjectFieldsPatch } from './object-edits.ts'

/** A thing as the menu reads it. */
export type TaggedThing = Pick<PhotoObject, 'id' | 'label' | 'category' | 'categorySource'> & {
  /** The category is the vision model's, kept by a person from Fill with AI (keptVisionValues): it can be taken back out too. */
  categoryKept?: boolean
}

/** Whose the category is, in words: a person's, one they kept from Fill with AI, or the scan's. */
const whoseCategory = (thing: TaggedThing): string => (thing.categoryKept ? 'Kept from Fill with AI' : categoryWhose(thing))

export interface TagMenu {
  /** Shows the menu for a thing, or nothing with null. */
  show(thing: TaggedThing | null): void
}

export function createTagMenu(box: HTMLElement, save: (fields: ObjectFieldsPatch) => Promise<boolean>): TagMenu {
  const doc = box.ownerDocument
  let thing: TaggedThing | null = null
  /** The group a person opened, kept while the menu is drawn again after a save. */
  let chosen: { id: string; group: number } | null = null
  const status = h(doc, 'p', 'ed-say pv-status', { 'aria-live': 'polite' })

  const keep = (fields: ObjectFieldsPatch, what: string): void => {
    status.textContent = 'Saving…'
    void save(fields).then((saved) => { status.textContent = saved ? `${what} saved` : `${what} not saved. It is tried again.` })
  }
  const chip = (word: string, look: string, title: string, run: () => void): HTMLButtonElement => {
    const el = h(doc, 'button', `tag-chip${look}`, { type: 'button', ...(title ? { title } : {}) }, [word])
    el.addEventListener('click', run)
    return el
  }

  const draw = (): void => {
    const shown = thing
    if (!shown) {
      box.replaceChildren()
      return
    }
    const current: ThingCategory | null = thingCategoryFor(shown.category)
    // With none set, the category the name implies is outlined: one click sets it.
    const suggested = current ? null : categoryOf(shown)?.category ?? null
    const openGroup = TAG_MENU[openTagGroup(shown, chosen?.id === shown.id ? chosen.group : null)]!
    const choose = (group: TagMenuGroup): void => {
      chosen = { id: shown.id, group: TAG_MENU.indexOf(group) }
      if (group.category && group.category !== current) keep({ facts: { category: group.category } }, 'Category')
      else draw()
    }

    const now = h(doc, 'p', 'pv-current', {}, [
      h(doc, 'strong', '', {}, [shown.label]), ' ',
      h(doc, 'span', '', {}, [current ?? (suggested ? `${suggested}?` : 'No category')]), ' ',
      // Whose the category is: a person's (or one they kept from Fill with AI) can be taken back out, the scan's cannot.
      h(doc, 'span', 'pv-category-source', {}, [current ? whoseCategory(shown) : 'No category set']),
    ])
    const groups = h(doc, 'div', 'pv-chips', { role: 'group', 'aria-label': 'Companion Memory category' })
    for (const group of TAG_MENU.filter((candidate) => candidate.quick)) {
      const set = group.category !== null && current === group.category
      const guess = group.category !== null && group.category === suggested
      const el = chip(
        group.name, `${set ? ' active' : ''}${group === openGroup ? ' open' : ''}${guess ? ' suggested' : ''}`,
        set ? whoseCategory(shown) : guess ? 'Suggested from its name' : group.category ? '' : 'Labels Companion Memory has no category for',
        () => choose(group),
      )
      el.setAttribute('aria-expanded', String(group === openGroup))
      groups.append(el)
    }
    const more = h(doc, 'select', 'ci-select', { 'aria-label': 'More Companion Memory categories' })
    more.append(new Option(suggested && !TAG_MENU.some((group) => group.quick && group.category === suggested) ? `More groups… (suggested: ${suggested})` : 'More groups…', ''))
    for (const group of TAG_MENU.filter((candidate) => !candidate.quick)) {
      more.append(new Option(group.name, group.name, false, group === openGroup || (group.category !== null && current === group.category)))
    }
    more.addEventListener('change', () => {
      const group = TAG_MENU.find((candidate) => !candidate.quick && candidate.name === more.value)
      if (group) choose(group)
    })
    groups.append(more)
    // Only a person's category, or one they kept from Fill with AI, can be taken back out; a category the scan gave is the
    // scan's own.
    if (shown.category && (shown.categorySource === 'user' || shown.categoryKept)) {
      groups.append(chip('Scan’s category', '', 'Take your category back out: the scan’s own shows again', () => keep({ facts: { category: null } }, 'Category')))
    }

    // The open group's labels. `other` is left out: Rename takes its place.
    const named = openGroup.labels.filter((label) => label !== OTHER_LABEL)
    const labels = h(doc, 'div', 'pv-chips', { role: 'group', 'aria-label': 'Quick tags' }, named.length > 0
      ? named.map((label) => chip(label, shown.label === label ? ' active' : '', '', () => {
        const fields: ObjectFieldsPatch = {}
        if (shown.label !== label) fields.label = label
        if (openGroup.category && openGroup.category !== current) fields.facts = { category: openGroup.category }
        if (fields.label !== undefined || fields.facts) keep(fields, fields.label !== undefined ? (fields.facts ? 'Tag' : 'Name') : 'Category')
      }))
      : [h(doc, 'span', 'ed-say', {}, [`No names in ${openGroup.name} yet. Rename it instead.`])])

    const head = (words: string): HTMLElement => h(doc, 'h4', 'pv-head', {}, [words])
    box.replaceChildren(head('Category'), now, groups, head(openGroup.name), labels, status)
  }

  return {
    show(next) {
      if (next?.id !== thing?.id) status.textContent = ''
      thing = next
      draw()
    },
  }
}
