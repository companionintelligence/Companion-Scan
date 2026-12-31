/**
 * The place switcher (A08; docs/factory/29-footprint-redesign/0004): Your places as a full sheet over Home, each place
 * a card with its plan at 64 px, its rooms and things and a pill when a scan waits to be sent; the open one has a check
 * and Open. Under them, Not in a place with Move to a place, and New place at the foot.
 *
 * New place asks for a name and a type, nothing else (no latitude, longitude or address: the 2026-11-02 P0). Move
 * moves the older scans into the place chosen. Both are sheets over the switcher.
 *
 * The view only: what the places are and what Open, Save place and Move do come from the caller (src/main.ts, through
 * src/project/place-list.ts). Words are ./home-copy.ts's.
 */
import { fpButton, setButtonBusy } from './button.ts'
import { fpChip, fpChips, setChipSelected } from './chip.ts'
import { h, iconEl } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { drawPlacePlan, type PlacedRoom } from './footprint.ts'
import { MOVE_COPY, moveTitle, NEW_PLACE_COPY, NEW_PLACE_FIRST_TYPE, olderScans, PLACES_COPY, placeMeta, scansWaiting } from './home-copy.ts'
import { fpPill } from './pill.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'

/** One place as its card shows it. */
export interface PlaceCard {
  projectId: string
  name: string
  /** 4 rooms. 44 things. / No rooms yet */
  meta: string
  /** Scans of this place this phone hasn't sent. */
  waiting: number
  /** No rooms yet: the plan tile is a dashed outline. */
  empty: boolean
  /** Shared with this account by someone else: its role's words (Can look). Listed under Shared with you. */
  role?: string
  /** Its rooms as Home's plan has them (src/project/home-plan.ts). Left out until they are read. */
  plan?: readonly PlacedRoom[]
}

export interface PlacesView {
  cards: PlaceCard[]
  /** The place Home shows, or null for the Home a first save will create. */
  current: string | null
  /**
   * That Home's name while `current` is null. Home's page names it, so Your places lists it first and open, with no
   * rooms yet; a phone with no place yet would otherwise open an empty sheet.
   */
  firstPlace?: string
  /** Scans with no place. */
  older: number
}

export interface PlaceSwitcher {
  readonly sheet: SheetHandle
  update(view: PlacesView): void
  /** The places' plans as their floors are read, by project id, with the cards left as they are. */
  drawPlans(planOf: (projectId: string) => readonly PlacedRoom[]): void
}

export interface PlaceSwitcherOptions {
  doc?: Document
  view: PlacesView
  onOpen(projectId: string): void
  onNewPlace(): void
  onMove(): void
  onClose?: () => void
}

/**
 * A place's plan at 64 px, with no names and no dots, or a location icon when there is nothing to draw. The tile is hidden
 * from a screen reader, so the drawing isn't named: the card says its place.
 */
function drawCardPlan(doc: Document, tile: Element, plan: readonly PlacedRoom[]): void {
  tile.replaceChildren(plan.length
    ? drawPlacePlan(doc, plan, { place: '', alt: '', width: 64, height: 64, thumb: true }).svg
    : iconEl(doc, 'map-pin', 24))
}

function placeCard(doc: Document, card: PlaceCard, current: boolean, onOpen: () => void): HTMLButtonElement {
  const classes = ['fp-place']
  if (card.empty) classes.push('is-empty')
  const button = h(doc, 'button', classes.join(' '), { type: 'button' }, [
    h(doc, 'span', 'fp-place-plan', { 'aria-hidden': 'true' }),
    h(doc, 'span', 'fp-place-main', {}, [
      // A space before the pill, so the card's name reads Corner shop Can look and not Corner shopCan look.
      h(doc, 'span', 'fp-place-name', {}, card.role ? [card.name, ' ', fpPill(doc, { label: card.role, kind: 'neutral' })] : [card.name]),
      h(doc, 'span', 'fp-place-meta', {}, [card.meta]),
      card.waiting > 0
        ? h(doc, 'span', 'fp-row-pills', {}, [fpPill(doc, { label: scansWaiting(card.waiting), kind: 'warning' })])
        : null,
    ]),
    current ? h(doc, 'span', 'fp-row-check', {}, [iconEl(doc, 'check', 16), PLACES_COPY.open]) : null,
  ])
  button.dataset.place = card.projectId
  drawCardPlan(doc, button.querySelector('.fp-place-plan')!, card.plan ?? [])
  if (current) button.setAttribute('aria-current', 'true')
  button.addEventListener('click', onOpen)
  return button
}

/**
 * The places as cards, the open one checked, then the ones shared with this account under their heading. For Your places
 * and for Home's Places list.
 */
export function placeLists(doc: Document, view: PlacesView, onOpen: (projectId: string) => void, onFirst: () => void): HTMLElement[] {
  const item = (card: PlaceCard): HTMLElement =>
    h(doc, 'li', 'fp-list-item', {}, [placeCard(doc, card, card.projectId === view.current, () => onOpen(card.projectId))])
  const cards = view.cards.filter((card) => !card.role).map(item)
  const shared = view.cards.filter((card) => card.role).map(item)
  if (view.current === null && view.firstPlace) {
    const first: PlaceCard = { projectId: '', name: view.firstPlace, meta: placeMeta(0, null), waiting: 0, empty: true }
    cards.unshift(h(doc, 'li', 'fp-list-item', {}, [placeCard(doc, first, true, onFirst)]))
  }
  return [
    h(doc, 'ul', 'fp-list fp-place-list', { 'aria-label': PLACES_COPY.title }, cards),
    ...(shared.length > 0 ? [
      h(doc, 'h3', 'fp-t-heading fp-h-section', {}, [PLACES_COPY.shared]),
      h(doc, 'ul', 'fp-list fp-place-list fp-places-shared', { 'aria-label': PLACES_COPY.shared }, shared),
    ] : []),
  ]
}

export function newPlaceButton(doc: Document, id: string, onClick: () => void): HTMLButtonElement {
  const button = fpButton(doc, { label: PLACES_COPY.newPlace, kind: 'secondary', icon: 'plus', block: true, onClick })
  button.id = id
  return button
}

/** Opens Your places. */
export function openPlaceSwitcher(options: PlaceSwitcherOptions): PlaceSwitcher {
  const doc = options.doc ?? document
  const content = h(doc, 'div', 'fp-places')
  const newPlace = newPlaceButton(doc, 'places-new', () => options.onNewPlace())

  const draw = (view: PlacesView): void => {
    content.replaceChildren(...placeLists(doc, view, options.onOpen, () => sheet.close()))
    if (view.older > 0) {
      const move = fpButton(doc, { label: PLACES_COPY.moveToPlace, kind: 'text', onClick: () => options.onMove() })
      move.append(iconEl(doc, 'chevron-right'))
      move.id = 'places-move'
      content.append(
        h(doc, 'h3', 'fp-t-heading fp-h-section', {}, [PLACES_COPY.notInPlace]),
        h(doc, 'div', 'fp-row no-lead fp-places-older', {}, [
          h(doc, 'span', 'fp-row-main fp-row-title', {}, [olderScans(view.older)]),
          move,
        ]),
      )
    }
  }
  draw(options.view)

  const sheet = openSheet(doc, {
    title: PLACES_COPY.title,
    body: [content],
    actions: [newPlace],
    full: true,
    className: 'fp-places-sheet',
    onClose: options.onClose,
  })
  return {
    sheet,
    update: (view) => {
      if (sheet.open) draw(view)
    },
    drawPlans: (planOf) => {
      for (const card of Array.from(content.querySelectorAll<HTMLElement>('.fp-place[data-place]'))) {
        const tile = card.querySelector('.fp-place-plan')
        if (tile) drawCardPlan(doc, tile, planOf(card.dataset['place'] ?? ''))
      }
    },
  }
}

export interface NewPlaceOptions {
  doc?: Document
  /** Makes the place. Answers null when it was made, else the words that say why it wasn't. */
  save(name: string, type: string): Promise<string | null>
  onClose?: () => void
}

/** Opens New place: a name, a type and Save place. */
export function openNewPlace(options: NewPlaceOptions): SheetHandle {
  const doc = options.doc ?? document
  const field = fpField(doc, { label: NEW_PLACE_COPY.name, placeholder: NEW_PLACE_COPY.placeholder, autocomplete: 'off' })
  field.input.setAttribute('autocapitalize', 'words')
  field.input.setAttribute('spellcheck', 'true')
  field.input.setAttribute('enterkeyhint', 'done')
  let type: string = NEW_PLACE_FIRST_TYPE
  const chips = NEW_PLACE_COPY.types.map((word) => {
    const chip = fpChip(doc, { label: word, selected: word === type })
    chip.addEventListener('click', () => {
      type = word
      for (const other of chips) setChipSelected(other, other === chip)
    })
    return chip
  })
  const typeLabel = h(doc, 'p', 'fp-field-label fp-new-place-type', {}, [NEW_PLACE_COPY.type])
  const save = fpButton(doc, { label: NEW_PLACE_COPY.save, kind: 'primary', block: true })
  save.id = 'new-place-save'
  let busy = false
  const sheet = openSheet(doc, {
    title: NEW_PLACE_COPY.title,
    body: [field.element, typeLabel, fpChips(doc, chips, NEW_PLACE_COPY.type)],
    actions: [save],
    className: 'fp-new-place',
    initialFocus: field.input,
    onClose: options.onClose,
  })
  field.input.addEventListener('input', () => {
    if (field.input.getAttribute('aria-invalid') === 'true' && field.input.value.trim()) setFieldError(doc, field, null)
  })
  const submit = async (): Promise<void> => {
    if (busy) return
    const name = field.input.value.trim()
    if (!name) {
      setFieldError(doc, field, NEW_PLACE_COPY.nameMissing)
      field.input.focus()
      return
    }
    busy = true
    setButtonBusy(doc, save, NEW_PLACE_COPY.save)
    setSheetBusy(sheet, true)
    const problem = await options.save(name, type)
    busy = false
    if (!sheet.open) return
    setButtonBusy(doc, save, null)
    setSheetBusy(sheet, false)
    if (problem) {
      setFieldError(doc, field, problem)
      return
    }
    sheet.close()
  }
  save.addEventListener('click', () => { void submit() })
  field.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  })
  return sheet
}

export interface MoveOlderOptions {
  doc?: Document
  count: number
  cards: PlaceCard[]
  /** The place picked first: the one Home shows. */
  current: string | null
  /** Moves the older scans into the place. */
  move(projectId: string): Promise<void>
  onClose?: () => void
}

/** Opens Move N older scans: the places as rows to pick one from, and Move. */
export function openMoveOlder(options: MoveOlderOptions): SheetHandle {
  const doc = options.doc ?? document
  let chosen = options.cards.some((card) => card.projectId === options.current) ? options.current : options.cards[0]?.projectId ?? null
  const move = fpButton(doc, { label: MOVE_COPY.move, kind: 'primary', block: true })
  move.id = 'move-older'
  const rows = options.cards.map((card) => {
    const row = h(doc, 'button', 'fp-row no-lead fp-move-choice', { type: 'button', role: 'radio' }, [
      h(doc, 'span', 'fp-row-main', {}, [h(doc, 'span', 'fp-row-title', {}, [card.name])]),
      h(doc, 'span', 'fp-row-check', {}, [iconEl(doc, 'check', 16)]),
    ])
    row.dataset.place = card.projectId
    return row
  })
  const mark = (): void => {
    for (const row of rows) {
      const on = row.dataset.place === chosen
      row.setAttribute('aria-checked', String(on))
      row.classList.toggle('is-selected', on)
    }
    move.disabled = chosen === null
  }
  for (const row of rows) {
    row.addEventListener('click', () => {
      chosen = row.dataset.place ?? null
      mark()
    })
  }
  mark()
  const sheet = openSheet(doc, {
    title: moveTitle(options.count),
    body: [
      h(doc, 'p', 'fp-sheet-text', {}, [MOVE_COPY.body]),
      h(doc, 'div', 'fp-list fp-move-list', { role: 'radiogroup', 'aria-label': MOVE_COPY.body }, rows),
    ],
    actions: [move],
    full: options.cards.length > 4,
    className: 'fp-move',
    onClose: options.onClose,
  })
  move.addEventListener('click', () => {
    if (!chosen || move.getAttribute('aria-busy') === 'true') return
    setButtonBusy(doc, move, MOVE_COPY.move)
    setSheetBusy(sheet, true)
    void options.move(chosen).finally(() => {
      if (!sheet.open) return
      setSheetBusy(sheet, false)
      sheet.close()
    })
  })
  return sheet
}
