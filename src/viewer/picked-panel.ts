/**
 * The editor's right panel (wave 30, docs/factory/30-editor-redesign/0005). It is there while something is picked and says
 * what that is: a thing, a scan, a photo, the place's settings, or the move being made.
 *
 * It draws a page's head, the parts above its forms and the buttons at its foot, from a `PickedView`
 * (./picked-panel-model.ts). The forms are in viewer.html, one `.ed-page` for each page, bound by the modules that own them.
 */
import { h, iconEl } from '../ui/fp/dom.ts'
import type { PanelAction, PanelPart, PhotoAim, PickedPage, PickedView } from './picked-panel-model.ts'

const LOOKS: Readonly<Record<NonNullable<PanelAction['look']>, string>> = { fill: 'is-fill', line: 'is-line', text: 'is-text', danger: 'is-danger' }

export interface PickedPanel {
  /** Draws the page for what is picked, or none. */
  show(view: PickedView | null): void
  readonly page: PickedPage | null
}

export function createPickedPanel(doc: Document = document): PickedPanel {
  const at = <T extends HTMLElement>(id: string): T => doc.getElementById(id) as T
  const title = at('picked-title')
  const where = at('picked-where')
  const close = at<HTMLButtonElement>('details-collapse-btn')
  const foot = at('picked-foot')
  const scroll = at('details-panel-host')
  const pages = [...doc.querySelectorAll<HTMLElement>('#details-panel-host > .ed-page')]
  let shown: PickedView | null = null
  /** A picture once read, by what it is of: drawing the panel again doesn't read it again. */
  const pictures = new Map<string, HTMLElement>()

  const button = (action: PanelAction, small: boolean): HTMLButtonElement => {
    const el = h(doc, 'button', `ed-btn ${LOOKS[action.look ?? 'line']}${small ? ' is-small' : ''}`, { type: 'button', id: action.id }, [action.icon ? iconEl(doc, action.icon, 18) : null, action.word])
    el.disabled = action.disabled === true
    el.addEventListener('click', () => action.run())
    return el
  }
  /** A picture that fills in once it is read. One that can't be leaves the box's mark. */
  const picture = (key: string, read: () => Promise<string | null>): HTMLElement => {
    const kept = pictures.get(key)
    if (kept) return kept
    const box = h(doc, 'span', 'ed-picture', { 'aria-hidden': 'true' }, [iconEl(doc, 'images', 20)])
    pictures.set(key, box)
    void read().catch(() => null).then((url) => { if (url) box.replaceChildren(h(doc, 'img', '', { src: url, alt: '' })) })
    return box
  }

  /** Keeps what a whole photo is of in its box. A crop is of its thing already and stays in the middle. */
  const aim = (box: HTMLElement, at: PhotoAim | undefined): void => {
    box.classList.toggle('is-aimed', at !== undefined)
    if (!at) return
    box.style.setProperty('--photo-ratio', String(at.width / at.height))
    box.style.setProperty('--photo-u', String(at.u / at.width))
    box.style.setProperty('--photo-v', String(at.v / at.height))
  }

  const draw = (part: PanelPart): HTMLElement => {
    switch (part.kind) {
      case 'photo': {
        // The scan's own crop of a thing, which can come after a whole photo of it, is another picture.
        const box = picture(`${part.at ? 'photo' : 'crop'} ${part.key}`, part.read)
        aim(box, part.at)
        if (!part.open) return h(doc, 'div', 'ed-photo', { role: 'img', 'aria-label': part.label }, [box])
        const el = h(doc, 'button', 'ed-photo', { type: 'button', id: 'thing-photo', 'aria-label': part.label }, [box])
        el.addEventListener('click', part.open)
        return el
      }
      case 'ask': return h(doc, 'div', 'ed-ask', {}, [
        h(doc, 'p', '', {}, [`${part.lead} `, h(doc, 'strong', '', {}, [part.question])]),
        h(doc, 'div', 'ed-pair', {}, part.actions.map((action) => button(action, true))),
      ])
      case 'facts': return h(doc, 'dl', 'ed-facts', {}, part.rows.map((row) => h(doc, 'div', '', {}, [
        h(doc, 'dt', '', {}, [row.label]),
        h(doc, 'dd', '', {}, [row.value ?? null, row.note ? h(doc, 'span', 'ed-fact-note', {}, [` ${row.note}`]) : null, row.action && (row.value || row.note) ? ' ' : null, row.action ? button(row.action, true) : null]),
      ])))
      case 'pills': return h(doc, 'div', 'ed-pills', {}, part.pills.map((pill) => {
        const el = h(doc, pill.run ? 'button' : 'span', `ed-pill is-${pill.look}`, pill.run ? { type: 'button' } : {}, [pill.word])
        if (pill.run) el.addEventListener('click', pill.run)
        return el
      }))
      case 'group': return h(doc, 'h3', 'ed-group', {}, [h(doc, 'span', '', {}, [part.title])])
      case 'text': return part.action
        // Laid out as the question is, with its button under it.
        ? h(doc, 'div', 'ed-ask', {}, [h(doc, 'p', '', {}, [part.text]), h(doc, 'div', 'ed-pair', {}, [button(part.action, true)])])
        : h(doc, 'p', 'ed-say', {}, [part.text])
      case 'fade': {
        const input = h(doc, 'input', '', { type: 'range', id: 'photo-fade', min: '0', max: '90', step: '5' })
        input.value = String(Math.round(part.value * 100))
        input.addEventListener('input', () => part.set(Number(input.value) / 100))
        return h(doc, 'label', 'ed-line', {}, [h(doc, 'span', '', {}, [part.label]), input])
      }
      default: {
        const words = h(doc, 'span', 'ed-row-words', {}, [h(doc, 'span', 'ed-row-title', {}, [part.title]), part.sub ? h(doc, 'span', 'ed-row-sub', {}, [part.sub]) : null])
        const lead = part.photo ? h(doc, 'span', 'ed-thumb', {}, [picture(part.key, part.photo)]) : null
        const main = h(doc, part.run ? 'button' : 'div', 'ed-row-main', part.run ? { type: 'button', id: `row-${part.key}` } : {}, [lead, words])
        if (part.run) main.addEventListener('click', part.run)
        return h(doc, 'div', 'ed-row', { 'data-part': part.key }, [
          main, part.pill ? h(doc, 'span', 'ed-pill is-info', {}, [h(doc, 'span', 'dot'), part.pill]) : null, part.action ? button(part.action, true) : null,
        ])
      }
    }
  }

  return {
    get page() { return shown?.page ?? null },
    show(view) {
      const same = view !== null && shown?.page === view.page && shown.key === view.key
      const focused = doc.activeElement?.id
      const here = doc.activeElement !== null && at('details-drawer').contains(doc.activeElement)
      shown = view
      for (const page of pages) {
        page.hidden = page.id !== `picked-${view?.page}`
        // Another thing's folds are closed again: they say what is known of this one. A page that goes closes its own, so
        // what one runs while it is open (Spatial authoring, under a thing's Advanced) doesn't run on unseen.
        if (!same) for (const fold of page.children) if (fold.classList.contains('ed-fold')) fold.removeAttribute('open')
      }
      if (!view) {
        foot.replaceChildren()
        pictures.clear()
        return
      }
      title.textContent = view.title
      where.textContent = view.where
      where.hidden = !view.where
      close.hidden = view.held === true
      at(`picked-${view.page}`).querySelector('.ed-page-top')?.replaceChildren(...view.top.map(draw))
      foot.replaceChildren(...view.foot.map((action) => button(action, false)))
      foot.hidden = view.foot.length === 0
      if (!same) scroll.scrollTop = 0
      // Drawn again under somebody: the keyboard stays on the button it was on.
      if (here && focused && doc.activeElement?.id !== focused) at(focused)?.focus({ preventScroll: true })
    },
  }
}
