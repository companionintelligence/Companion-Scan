/**
 * Places (A08; docs/factory/29-footprint-redesign/0004), the view above every place: a page the app's icon on Home
 * opens, as a list or on a map. Each place is a card with its plan at 64 px, its rooms and things and a pill when a scan
 * waits to be sent; the open one has a check and Open. More beside a place renames it, opens its Details or deletes it.
 * Under them, Not in a place with Move to a place, and New place at the foot. Home draws the same list itself while no
 * place is chosen.
 *
 * The map is the editor's (src/viewer/geomap.ts), loaded once Map is pressed. A place with no position is listed under it.
 *
 * Finish's Change and a scan that needs a place first only pick one, so those keep a sheet with the list alone
 * ({@link openPlaceSwitcher}).
 *
 * New place asks for a name and a type, nothing else (no latitude, longitude or address: the 2026-11-02 P0). Move
 * moves the older scans into the place chosen. Both are sheets over the switcher.
 *
 * The view only: what the places are and what Open, Save place and Move do come from the caller (src/main.ts, through
 * src/project/place-list.ts). Words are ./home-copy.ts's.
 */
import { fpButton, setButtonBusy } from './button.ts'
import { fpChip, fpChips, setChipSelected } from './chip.ts'
import type { GeoMap, ProjectLocationEntry } from '../../viewer/geomap.ts'
import { h, iconEl } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { drawPlacePlan, type PlacedRoom } from './footprint.ts'
import { MOVE_COPY, moveTitle, NEW_PLACE_COPY, NEW_PLACE_FIRST_TYPE, olderScans, PLACES_COPY, placeMeta, scansWaiting } from './home-copy.ts'
import { openMenu, type MenuItem } from './menu.ts'
import { openPage } from './page.ts'
import { fpPill } from './pill.ts'
import { fpSegments } from './segmented.ts'
import { fpTopBar, type BarAction } from './topbar.ts'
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
  /** Its name can be changed by this account. */
  canEdit?: boolean
  canDelete?: boolean
}

export interface PlacesView {
  cards: PlaceCard[]
  /** The place Home shows, or null for the Home a first save will create. */
  current: string | null
  /**
   * That Home's name while `current` is null. Home's page names it, so Places lists it first and open, with no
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
  // Said in full: WebKit runs the parts' words together (4 roomsOpen).
  button.setAttribute('aria-label', [card.name, card.role, card.meta, card.waiting > 0 ? scansWaiting(card.waiting) : '', current ? PLACES_COPY.open : ''].filter(Boolean).join(' '))
  button.dataset.place = card.projectId
  drawCardPlan(doc, button.querySelector('.fp-place-plan')!, card.plan ?? [])
  if (current) button.setAttribute('aria-current', 'true')
  button.addEventListener('click', onOpen)
  return button
}

/**
 * The places as cards, the open one checked, then the ones shared with this account under their heading. `more` is each
 * card's own button beside it.
 */
export function placeLists(doc: Document, view: PlacesView, onOpen: (projectId: string) => void, onFirst: () => void, more?: (card: PlaceCard) => HTMLElement): HTMLElement[] {
  const item = (card: PlaceCard): HTMLElement =>
    h(doc, 'li', more ? 'fp-list-item has-more' : 'fp-list-item', {}, [
      placeCard(doc, card, card.projectId === view.current, () => onOpen(card.projectId)),
      more?.(card) ?? null,
    ])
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

/** What Places does with a place. */
export interface PlacesHandlers {
  open(projectId: string): void
  /** The place, on its Details tab. */
  details(projectId: string): void
  rename(projectId: string): void
  remove(projectId: string): void
  /** Move to a place, for the scans with none. */
  move(): void
  /** Where the places are; one with no position has null for it. */
  locations(): Promise<readonly ProjectLocationEntry[]>
}

export interface PlacesPane {
  readonly element: HTMLElement
  update(view: PlacesView): void
  drawPlans(planOf: (projectId: string) => readonly PlacedRoom[]): void
  /** Lets the map go. */
  dispose(): void
}

function drawPlansIn(doc: Document, content: HTMLElement, planOf: (projectId: string) => readonly PlacedRoom[]): void {
  for (const card of Array.from(content.querySelectorAll<HTMLElement>('.fp-place[data-place]'))) {
    const tile = card.querySelector('.fp-place-plan')
    if (tile) drawCardPlan(doc, tile, planOf(card.dataset['place'] ?? ''))
  }
}

/** The scans with no place and Move to a place, or nothing with none. */
function olderRow(doc: Document, older: number, onMove: () => void): HTMLElement[] {
  if (older <= 0) return []
  const move = fpButton(doc, { label: PLACES_COPY.moveToPlace, kind: 'text', onClick: onMove })
  move.append(iconEl(doc, 'chevron-right'))
  move.id = 'places-move'
  return [
    h(doc, 'h3', 'fp-t-heading fp-h-section', {}, [PLACES_COPY.notInPlace]),
    h(doc, 'div', 'fp-row no-lead fp-places-older', {}, [
      h(doc, 'span', 'fp-row-main fp-row-title', {}, [olderScans(older)]),
      move,
    ]),
  ]
}

const located = (entry: ProjectLocationEntry): boolean =>
  typeof entry.lat === 'number' && typeof entry.lng === 'number' && (entry.lat !== 0 || entry.lng !== 0)

/** The places, as a list or on a map: Places' page and, with no place chosen, Home itself. */
export function placesPane(doc: Document, handlers: PlacesHandlers): PlacesPane {
  let view: PlacesView = { cards: [], current: null, older: 0 }
  let onMap = false
  let picked: string | null = null
  let locations: readonly ProjectLocationEntry[] | null = null
  let locatedFor = ''
  let map: GeoMap | null = null
  let disposed = false

  const segments = fpSegments(doc, {
    label: `${PLACES_COPY.list} or ${PLACES_COPY.map}`,
    options: [{ label: PLACES_COPY.list, icon: 'list' }, { label: PLACES_COPY.map, icon: 'map' }],
    selected: 0,
    onChange: (index) => {
      onMap = index === 1
      draw()
    },
  })
  segments.element.classList.add('fp-places-as')
  const list = h(doc, 'div', 'fp-places-list')
  const mapEl = h(doc, 'div', 'fp-places-map')
  const underMap = h(doc, 'div', 'fp-places-under')
  const mapPart = h(doc, 'div', 'fp-places-on-map', { hidden: '' }, [mapEl, underMap])
  const element = h(doc, 'div', 'fp-places', {}, [segments.element, list, mapPart])

  const more = (card: PlaceCard): HTMLElement => {
    const button = h(doc, 'button', 'fp-place-more', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `${PLACES_COPY.more}, ${card.name}` }, [iconEl(doc, 'ellipsis')])
    button.addEventListener('click', () => {
      const items: MenuItem[] = [
        ...(card.canEdit ? [{ label: PLACES_COPY.rename, icon: 'pencil' as const, run: () => handlers.rename(card.projectId) }] : []),
        { label: PLACES_COPY.details, icon: 'info' as const, run: () => handlers.details(card.projectId) },
        ...(card.canDelete ? [{ label: PLACES_COPY.remove, icon: 'trash-2' as const, danger: true, separated: true, run: () => handlers.remove(card.projectId) }] : []),
      ]
      openMenu(doc, button, items)
    })
    return button
  }

  const cardOf = (projectId: string): PlaceCard | undefined => view.cards.find((card) => card.projectId === projectId)
  const listOf = (cards: readonly PlaceCard[], label: string): HTMLElement => h(doc, 'ul', 'fp-list fp-place-list', { 'aria-label': label }, cards.map((card) =>
    h(doc, 'li', 'fp-list-item has-more', {}, [placeCard(doc, card, card.projectId === view.current, () => handlers.open(card.projectId)), more(card)])))

  /** The pressed place (the open one until a pin is pressed), then the places with no pin. */
  const drawUnderMap = (): void => {
    if (!locations) {
      underMap.replaceChildren()
      return
    }
    const pinned = new Set(locations.filter(located).map((entry) => entry.projectId))
    const at = picked ?? view.current
    const shown = at !== null && pinned.has(at) ? cardOf(at) : undefined
    const without = view.cards.filter((card) => !pinned.has(card.projectId))
    underMap.replaceChildren(
      ...(shown ? [listOf([shown], shown.name)] : pinned.size === 0 ? [h(doc, 'p', 'fp-plan-hint', {}, [PLACES_COPY.noneOnMap])] : []),
      ...(without.length > 0 ? [h(doc, 'h3', 'fp-t-heading fp-h-section', {}, [PLACES_COPY.notOnMap]), listOf(without, PLACES_COPY.notOnMap)] : []),
    )
  }

  const drawMap = async (): Promise<void> => {
    // Asked for again when a place was made, renamed or deleted: the pins carry their names.
    const key = view.cards.map((card) => `${card.projectId} ${card.name}`).join('|')
    if (locatedFor === key) return
    locatedFor = key
    const [{ GeoMap: Map }, read] = await Promise.all([import('../../viewer/geomap.ts'), handlers.locations()])
    if (disposed || locatedFor !== key) return
    const listed = new Set(view.cards.map((card) => card.projectId))
    locations = read.filter((entry) => listed.has(entry.projectId)).map((entry) => ({ ...entry, name: cardOf(entry.projectId)?.name ?? entry.name }))
    if (!map) {
      map = new Map()
      map.embed(mapEl)
      map.onProjectSelect = (projectId) => {
        picked = projectId
        map?.markActive(projectId)
        drawUnderMap()
      }
    }
    // With no pin there is no map to show: only the places to put on one.
    mapEl.hidden = !locations.some(located)
    drawUnderMap()
    if (!mapEl.hidden) await map.updatePins([...locations], picked ?? view.current)
  }

  let drawn = ''
  const draw = (): void => {
    // Keep a focused card and its menu trigger attached during an unchanged background refresh.
    const next = JSON.stringify([onMap, view])
    if (next === drawn) return
    drawn = next
    segments.select(onMap ? 1 : 0)
    list.hidden = onMap
    mapPart.hidden = !onMap
    list.replaceChildren(...(onMap ? [] : [
      ...placeLists(doc, view, handlers.open, () => handlers.open(''), more),
      ...olderRow(doc, view.older, () => handlers.move()),
    ]))
    if (!onMap) return
    drawUnderMap()
    void drawMap()
  }

  return {
    element,
    update: (next) => {
      view = next
      // A phone with no place yet has nothing to put on a map.
      segments.element.hidden = view.cards.length === 0
      draw()
    },
    drawPlans: (planOf) => drawPlansIn(doc, element, planOf),
    dispose: () => {
      disposed = true
      map?.dispose()
    },
  }
}

export interface PlacesPageOptions {
  doc?: Document
  view: PlacesView
  handlers: PlacesHandlers
  onNewPlace(): void
  /** The bar's buttons: Settings. */
  actions?: readonly BarAction[]
  onClose?: () => void
}

export interface PlacesPage {
  readonly open: boolean
  close(): void
  update(view: PlacesView): void
  drawPlans(planOf: (projectId: string) => readonly PlacedRoom[]): void
}

/** Opens Places. The app's icon that opened it closes it again, as Back does. */
export function openPlacesPage(options: PlacesPageOptions): PlacesPage {
  const doc = options.doc ?? document
  const pane = placesPane(doc, {
    ...options.handlers,
    open: (projectId) => {
      // The Home a first save will make has no id: it is the one behind this page.
      if (projectId) options.handlers.open(projectId)
      page.close()
    },
  })
  pane.update(options.view)
  const heading = h(doc, 'h1', 'fp-bar-title', {}, [PLACES_COPY.title])
  const page = openPage(doc, {
    heading,
    bar: (dismiss) => fpTopBar(doc, { kind: 'home', brand: { label: PLACES_COPY.backToPlace, onClick: dismiss }, title: heading, ...(options.actions ? { actions: options.actions } : {}) }),
    className: 'fp-places-page',
    body: [newPlaceButton(doc, 'places-new', () => options.onNewPlace()), pane.element],
    onClose: () => {
      pane.dispose()
      options.onClose?.()
    },
  })
  return {
    get open() {
      return page.open
    },
    close: () => page.close(),
    update: (view) => {
      if (page.open) pane.update(view)
    },
    drawPlans: (planOf) => pane.drawPlans(planOf),
  }
}

/** Opens Places as a sheet, to pick one. */
export function openPlaceSwitcher(options: PlaceSwitcherOptions): PlaceSwitcher {
  const doc = options.doc ?? document
  const content = h(doc, 'div', 'fp-places')
  const newPlace = newPlaceButton(doc, 'places-new', () => options.onNewPlace())

  let drawn = ''
  const draw = (view: PlacesView): void => {
    // The same cards stay as they are: one made again under a finger or with the focus on it would lose the tap or the focus.
    const next = JSON.stringify(view)
    if (next === drawn) return
    drawn = next
    content.replaceChildren(...placeLists(doc, view, options.onOpen, () => sheet.close()), ...olderRow(doc, view.older, () => options.onMove()))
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
    drawPlans: (planOf) => drawPlansIn(doc, content, planOf),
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
