/**
 * The editor's two panels and the space they leave the 3D view.
 *
 * The view runs the full width of the window with the panels lying over it, so opening or closing one resizes nothing. What
 * stays put over the view (the tools, the compass) is in `#view-frame`, between the panels.
 *
 *  - The left panel, `#sidebar`, is open, closed to a rail, or open over the view from the rail. Its button in the top bar
 *    stays where it is, and Ctrl+B does the same. Closed is remembered (`EDITOR_PANELS_KEY`).
 *  - The right panel, `#details-drawer`, is there for what is picked, so it starts closed each time.
 *  - Each is dragged by its whole edge, or moved with the arrow keys. They stop while the view still has VIEW_MIN_PX. The
 *    left one dragged nearly shut becomes the rail.
 *  - In a window under 1100 px the left panel starts as the rail. On a phone both are sheets over
 *    the foot of the view, one at a time, and start closed.
 */

import { EDITOR_PANELS_KEY } from '../shared/storage-keys.ts'
import type { LucideName } from '../ui/icons.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { TAB_ICONS, type PanelTab } from './home-panel.ts'

/** How long a sheet takes to come up, before the view is told of it, in ms (app.css). */
export const DRAWER_TRANSITION_MS = 250

/** Where the panels are sheets over the view. */
export const SHEET_LAYOUT_QUERY = '(max-width: 720px)'
/**
 * Where a place opens in its simple views (Home in 3D, a room's 3D view, Line up) and not in the editor: a phone's width,
 * or any screen worked with a finger, so a tablet has what a phone has. A computer keeps the editor for them.
 */
export const SIMPLE_VIEW_QUERY = '(max-width: 720px), (pointer: coarse)'
/** A screen too short to share with two open panels: a phone held sideways. */
export const SHORT_LAYOUT_QUERY = '(max-height: 500px)'
/** A window where the left panel starts as the rail. */
export const NARROW_LAYOUT_QUERY = '(max-width: 1099px)'

/** The narrowest the view between the panels gets: what its tools need. */
export const VIEW_MIN_PX = 380
export const RAIL_PX = 64
interface Side { least: number; most: number; first: number }
const LEFT: Side = { least: 280, most: 420, first: 336 }
const RIGHT: Side = { least: 280, most: 520, first: 354 }
/** Dragged under this, the left panel is the rail. */
const RAIL_UNDER_PX = 200
/** How far an arrow key moves an edge. */
const EDGE_STEP_PX = 16

export type LeftPanel = 'open' | 'rail' | 'over'

/** What the panels need of the window. A test stands in for it. */
type PanelsWindow = Pick<Window, 'dispatchEvent' | 'setTimeout' | 'addEventListener' | 'innerWidth'> & Partial<Pick<Window, 'matchMedia' | 'localStorage'>>

/** How the panels were left: by panel id, their widths, and the left one's tab. */
interface KeptPanels {
  drawers?: Record<string, 'open' | 'closed'>
  widths?: Record<string, number>
  tab?: string
}

function keptPanels(win: Partial<Pick<Window, 'localStorage'>>): KeptPanels {
  try {
    const kept: unknown = JSON.parse(win.localStorage?.getItem(EDITOR_PANELS_KEY) ?? '{}')
    return kept !== null && typeof kept === 'object' ? kept : {}
  } catch {
    return {}
  }
}

function keepPanels(win: Partial<Pick<Window, 'localStorage'>>, change: KeptPanels): void {
  const kept = keptPanels(win)
  try {
    win.localStorage?.setItem(EDITOR_PANELS_KEY, JSON.stringify({
      ...kept, ...change, drawers: { ...kept.drawers, ...change.drawers }, widths: { ...kept.widths, ...change.widths },
    }))
  } catch { /* A browser that keeps nothing starts the same each time. */ }
}

/** A sheet, and a panel of a window too short for both, start closed each time, so neither is kept. */
function keepsPanels(win: Partial<Pick<Window, 'matchMedia'>>): boolean {
  const is = (query: string): boolean => win.matchMedia?.(query).matches === true
  return !is(SHEET_LAYOUT_QUERY) && !is(SHORT_LAYOUT_QUERY)
}

/**
 * Whether the left panel starts open: as it was left, the rail in a window under 1100 px, shut on a phone or on a screen
 * under 500 px tall. public/editor-start.js marks the page by the same rule before it is painted, so the first paint has the
 * panel where this puts it (tests/unit/node/editor_start.test.ts holds the two to the same answers).
 */
export function startsOpen(win: Partial<Pick<Window, 'localStorage' | 'matchMedia'>>, id = 'sidebar'): boolean {
  const is = (query: string): boolean => win.matchMedia?.(query).matches === true
  if (is(SHEET_LAYOUT_QUERY) || is(SHORT_LAYOUT_QUERY)) return false
  return (keptPanels(win).drawers?.[id] ?? (is(NARROW_LAYOUT_QUERY) ? 'closed' : 'open')) !== 'closed'
}

/** The left panel's tab as it was last left, or null, as on a phone, whose sheets keep nothing. */
export function keptSidebarTab(win: Partial<Pick<Window, 'localStorage' | 'matchMedia'>> = window): string | null {
  return keepsPanels(win) ? keptPanels(win).tab ?? null : null
}

/** Keeps the left panel's tab, but not on a phone, and names it on the button that brings the sheet back on a phone. */
export function nameSidebarTab(name: string, label: string, doc: Document = document, win: Partial<Pick<Window, 'localStorage' | 'matchMedia'>> = window): void {
  if (keepsPanels(win)) keepPanels(win, { tab: name })
  const reopen = doc.getElementById('sidebar-reopen-tab')
  const word = reopen?.querySelector('span')
  if (!reopen || !word) return
  word.textContent = label
  if (Object.hasOwn(TAB_ICONS, name)) reopen.querySelector('svg')?.replaceWith(iconEl(doc, TAB_ICONS[name as PanelTab], 18))
  // It opens and shuts the list, which aria-expanded says.
  reopen.title = label
  reopen.setAttribute('aria-label', label)
}

/** The left panel's button in the top bar: what a press does next. */
const PANEL_BUTTON: Readonly<Record<LeftPanel, { word: string; icon: LucideName; next: LeftPanel }>> = {
  open: { word: 'Hide panel', icon: 'panel-left-close', next: 'rail' },
  rail: { word: 'Show panel', icon: 'panel-left-open', next: 'open' },
  over: { word: 'Keep open', icon: 'panel-left-open', next: 'open' },
}

export interface EditorPanels {
  readonly left: LeftPanel
  /** Opens, closes or lays the left panel over the view. A person's own choice is remembered, unless `keep` is false. */
  setLeft(state: LeftPanel, keep?: boolean): void
  /** `run` hears each time the left panel opens or closes, by whatever closed it. */
  whenLeft(run: () => void): void
  /** Closes the left panel when it lies over the view. True when it did. */
  letGo(): boolean
  readonly rightOpen: boolean
  setRight(open: boolean): void
  /** How much of the view each panel covers, in px. */
  cover(): { left: number; right: number }
}

export function createEditorPanels(
  moved: () => void = () => {}, doc: Document = document, win: PanelsWindow = window,
): EditorPanels {
  const area = doc.getElementById('main-area')!
  const left = doc.getElementById('sidebar')!
  const right = doc.getElementById('details-drawer')!
  const rail = doc.getElementById('home-rail')!
  const button = doc.getElementById('btn-panel') as HTMLButtonElement
  const leftReopen = doc.getElementById('sidebar-reopen-tab')!
  const rightReopen = doc.getElementById('details-reopen-tab')!
  const rightClose = doc.getElementById('details-collapse-btn')!
  const is = (query: string): boolean => win.matchMedia?.(query).matches === true
  const sheets = (): boolean => is(SHEET_LAYOUT_QUERY)
  const keeps = (): boolean => keepsPanels(win)

  const kept = keptPanels(win)
  const width = (side: Side, id: string): number => Math.min(side.most, Math.max(side.least, kept.widths?.[id] ?? side.first))
  let leftWide = width(LEFT, left.id)
  let rightWide = width(RIGHT, right.id)
  let state: LeftPanel = 'open'
  let rightOpen = false

  const cover = (): { left: number; right: number } => (sheets()
    ? { left: 0, right: 0 }
    : { left: state === 'open' ? leftWide : RAIL_PX, right: rightOpen ? rightWide : 0 })

  const draw = (): void => {
    const onSheets = sheets()
    left.classList.toggle('collapsed', state === 'rail')
    left.classList.toggle('is-over', state === 'over')
    rail.hidden = state !== 'rail' || onSheets
    right.classList.toggle('collapsed', !rightOpen)
    leftReopen.setAttribute('aria-expanded', String(state !== 'rail'))
    rightReopen.setAttribute('aria-expanded', String(rightOpen))
    const { word, icon } = PANEL_BUTTON[state]
    // On a phone the button closes the sheet it is in front of.
    if (button.textContent !== word) button.replaceChildren(iconEl(doc, icon, 18), h(doc, 'span', '', {}, [word]))
    button.setAttribute('aria-expanded', String(state !== 'rail'))
    const { left: coverLeft, right: coverRight } = cover()
    area.style.setProperty('--ed-left', `${leftWide}px`)
    area.style.setProperty('--ed-right', `${rightWide}px`)
    area.style.setProperty('--ed-cover-left', `${coverLeft}px`)
    area.style.setProperty('--ed-cover-right', `${coverRight}px`)
    for (const [grip, side, value] of [[leftGrip, LEFT, leftWide], [rightGrip, RIGHT, rightWide]] as const) {
      grip.setAttribute('aria-valuemin', String(side.least))
      grip.setAttribute('aria-valuemax', String(side.most))
      grip.setAttribute('aria-valuenow', String(Math.round(value)))
    }
  }
  let onLeft: () => void = () => {}
  let was: LeftPanel = state
  const change = (): void => {
    draw()
    if (was !== state) {
      was = state
      onLeft()
    }
    // A sheet takes height from the view once it is up. A panel beside it takes nothing from the canvas.
    if (sheets()) win.setTimeout(() => win.dispatchEvent(new Event('resize')), DRAWER_TRANSITION_MS)
    else moved()
  }
  const setLeft = (next: LeftPanel, keep = true): void => {
    if (state === next) return
    state = next
    if (sheets() && state !== 'rail') rightOpen = false
    if (keep && keeps() && next !== 'over') keepPanels(win, { drawers: { [left.id]: next === 'rail' ? 'closed' : 'open' } })
    change()
  }
  const setRight = (open: boolean): void => {
    if (rightOpen === open) return
    rightOpen = open
    // One sheet at a time: the right one would lie over the left one.
    if (sheets() && open) state = 'rail'
    change()
  }

  /** An edge being dragged or moved with the arrow keys. `wide` is how wide the panel would be. */
  const resize = (side: Side, wide: number, done: boolean): void => {
    const other = side === LEFT ? cover().right : cover().left
    const most = Math.max(side.least, Math.min(side.most, area.clientWidth - other - VIEW_MIN_PX))
    const next = Math.min(most, Math.max(side.least, wide))
    if (side === LEFT) leftWide = next
    else rightWide = next
    draw()
    if (done && keeps()) keepPanels(win, { widths: { [side === LEFT ? left.id : right.id]: next } })
    moved()
  }
  const edge = (grip: HTMLElement, side: Side): void => {
    const at = (event: PointerEvent): number => {
      const box = area.getBoundingClientRect()
      return side === LEFT ? event.clientX - box.left : box.right - event.clientX
    }
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      grip.setPointerCapture(event.pointerId)
      const drag = (to: PointerEvent): void => resize(side, at(to), false)
      const end = (to: PointerEvent): void => {
        grip.removeEventListener('pointermove', drag)
        grip.removeEventListener('pointerup', end)
        grip.removeEventListener('pointercancel', end)
        if (side === LEFT && at(to) < RAIL_UNDER_PX) setLeft('rail')
        else resize(side, at(to), true)
      }
      grip.addEventListener('pointermove', drag)
      grip.addEventListener('pointerup', end)
      grip.addEventListener('pointercancel', end)
    })
    grip.addEventListener('keydown', (event) => {
      const wider = side === LEFT ? 'ArrowRight' : 'ArrowLeft'
      const narrower = side === LEFT ? 'ArrowLeft' : 'ArrowRight'
      if (event.key !== wider && event.key !== narrower) return
      event.preventDefault()
      event.stopPropagation()
      const now = side === LEFT ? leftWide : rightWide
      if (side === LEFT && event.key === narrower && now <= side.least) {
        setLeft('rail')
        rail.querySelector('button')?.focus()
      } else resize(side, now + (event.key === wider ? EDGE_STEP_PX : -EDGE_STEP_PX), true)
    })
  }
  const leftGrip = doc.getElementById('sidebar-grip')!
  const rightGrip = doc.getElementById('details-grip')!
  edge(leftGrip, LEFT)
  edge(rightGrip, RIGHT)

  button.addEventListener('click', () => setLeft(PANEL_BUTTON[state].next))
  // In the row of tools over its own sheet, so a second press puts the sheet down again. On a phone on its side Show lies
  // over an open sheet and hides it (editor-chrome.css): a press then brings the sheet back.
  leftReopen.addEventListener('click', () => {
    const show = doc.getElementById('show-menu') as HTMLDetailsElement | null
    const covered = show?.open === true && sheets() && is(SHORT_LAYOUT_QUERY)
    if (show) show.open = false
    setLeft(state === 'rail' || covered ? 'open' : 'rail')
  })
  doc.getElementById('sidebar-close')!.addEventListener('click', () => setLeft('rail'))
  rightReopen.addEventListener('click', () => setRight(true))
  // Beside the view the panel is there for as long as something is picked: closing it lets go of that (viewer.ts).
  rightClose.addEventListener('click', () => { if (sheets()) setRight(false) })
  doc.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() !== 'b' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
    event.preventDefault()
    setLeft(state === 'rail' ? 'open' : 'rail')
  })

  // How they start.
  if (!startsOpen(win, left.id)) was = state = 'rail'
  draw()
  // public/editor-start.js drew the page by the same rule before this ran. From here the panels are drawn here.
  const root = doc.documentElement as HTMLElement | null
  root?.removeAttribute('data-left')
  root?.style?.removeProperty('--ed-left')
  // A phone turned upright with both panels open would get two sheets, one over the other.
  win.matchMedia?.(SHEET_LAYOUT_QUERY).addEventListener?.('change', (event) => {
    if (event.matches) {
      state = 'rail'
      rightOpen = false
    }
    change()
  })
  // A window made narrow keeps its view: the left panel gives way to the rail.
  win.addEventListener('resize', () => {
    if (sheets() || state !== 'open') return
    if (area.clientWidth - leftWide - (rightOpen ? rightWide : 0) >= VIEW_MIN_PX) return
    state = 'rail'
    change()
  })

  return {
    get left() { return state },
    setLeft,
    whenLeft(run) { onLeft = run },
    letGo() {
      if (state !== 'over') return false
      setLeft('rail')
      return true
    },
    get rightOpen() { return rightOpen },
    setRight,
    cover,
  }
}

/** The top bar's menus and Show. Each is a <details>, which stays open until its own summary is pressed again. */
const MENUS = ['place-menu', 'jobs-menu', 'help-menu', 'account-menu', 'rest-menu', 'show-menu']

/** The ? button's one entry, when Help is all it holds: a press goes straight there. Null when Account is behind it too. */
function onlyBehindHelp(doc: Document): HTMLDetailsElement | null {
  const shown = Array.from(doc.querySelectorAll<HTMLElement>('[data-opens]')).filter((entry) => !entry.hidden)
  return shown.length === 1 ? doc.getElementById(shown[0]!.dataset['opens']!) as HTMLDetailsElement | null : null
}

/**
 * A press outside an open menu closes it, and so does Escape, which then does nothing else. A tap on the 3D view that
 * closes a menu selects nothing there.
 */
export function wireMenuDismiss(doc: Document = document): void {
  const open = (): HTMLDetailsElement[] => MENUS
    .map((id) => doc.getElementById(id) as HTMLDetailsElement | null)
    .filter((menu): menu is HTMLDetailsElement => menu?.open === true)
  /** The view a closing press landed on, whose click is then dropped. */
  let spent: EventTarget | null = null
  doc.addEventListener('pointerdown', (event) => {
    let closed = false
    const button = doc.getElementById('rest-menu')
    // The ? button shuts what it opened itself, or its click would open it again.
    const own = button?.contains(event.target as Node) ? onlyBehindHelp(doc) : null
    for (const menu of open()) {
      // The list's button shuts Show itself, once it has seen whether Show was over the list.
      if (menu.id === 'show-menu' && doc.getElementById('sidebar-reopen-tab')?.contains(event.target as Node)) continue
      if (menu !== own && !menu.contains(event.target as Node)) { menu.open = false; closed = true }
    }
    spent = closed && (event.target as Element | null)?.tagName === 'CANVAS' ? event.target : null
  }, { capture: true })
  doc.addEventListener('click', (event) => {
    if (!spent || event.target !== spent) return
    spent = null
    // Stopped here, before the view's own listener picks what is under it.
    event.stopPropagation()
  }, { capture: true })
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    const menus = open()
    if (menus.length === 0) return
    // The menu is what is on top: Move mode and the measure tools also listen for Escape.
    event.stopPropagation()
    for (const menu of menus) {
      const held = menu.contains(doc.activeElement)
      menu.open = false
      if (held) {
        const behindMore = (menu.id === 'account-menu' || menu.id === 'help-menu')
          && doc.defaultView?.matchMedia?.(NARROW_LAYOUT_QUERY).matches
        const trigger = behindMore ? doc.getElementById('rest-menu') : menu
        trigger?.querySelector('summary')?.focus()
      }
    }
  }, { capture: true })
}

/** The part of a window the menu panels ask for: its look, its width, and when that changes. */
type PanelWindow = Pick<Window, 'getComputedStyle' | 'addEventListener' | 'innerWidth'>

/**
 * On a phone a menu's panel is fixed under the top bar, which scrolls sideways for want of room. Chrome draws a fixed panel
 * whatever the bar around it does, but iOS Safari clips it to the bar that scrolls: the menu was open and nothing showed.
 * A popover is drawn in the browser's top layer, which no ancestor clips, so the panel is one for as long as its menu is
 * open and the panel is fixed. Where the browser has no popovers the panel is as it was, and on a wide screen, where it is
 * placed under its button, it is not one.
 */
export function wireMenuPanels(doc: Document = document, win: PanelWindow = window): void {
  const panels: Array<{ menu: HTMLDetailsElement, panel: HTMLElement }> = []
  for (const id of MENUS) {
    const menu = doc.getElementById(id) as HTMLDetailsElement | null
    const panel = menu?.querySelector<HTMLElement>(':scope > :not(summary)') ?? null
    if (!menu || !panel || typeof panel.showPopover !== 'function') continue
    panels.push({ menu, panel })
    const place = (): void => {
      if (!menu.open) return releasePanel(panel)
      if (panel.hasAttribute('popover') || win.getComputedStyle(panel).position !== 'fixed') return
      panel.setAttribute('popover', 'manual')
      try {
        panel.showPopover()
      } catch {
        panel.removeAttribute('popover')
      }
    }
    menu.addEventListener('toggle', place)
    // Opened before this ran, on a page still starting: its toggle has been and gone.
    if (menu.open) place()
  }
  // A phone turned on its side is another layout: the panel is placed another way, so the menu is closed, not moved. A
  // browser bar sliding away changes the height only.
  let width = win.innerWidth
  win.addEventListener('resize', () => {
    if (win.innerWidth === width) return
    width = win.innerWidth
    for (const { menu, panel } of panels) {
      if (!panel.hasAttribute('popover')) continue
      menu.open = false
      releasePanel(panel)
    }
  })
}

function releasePanel(panel: HTMLElement): void {
  if (!panel.hasAttribute('popover')) return
  try {
    if (panel.matches(':popover-open')) panel.hidePopover()
  } catch { /* already hidden */ }
  panel.removeAttribute('popover')
}

/** The whole layout. `moved` hears that a panel opened, closed or changed width. */
export function arrangeEditorLayout(moved: () => void = () => {}, doc: Document = document): EditorPanels {
  for (const slot of doc.querySelectorAll<HTMLElement>('[data-icon]')) slot.replaceWith(iconEl(doc, slot.dataset['icon'] as LucideName, 18))
  wireMenuDismiss(doc)
  wireMenuPanels(doc)
  // In a narrow window Help and Account are behind one ? button, which opens them in its own place.
  for (const entry of doc.querySelectorAll<HTMLElement>('[data-opens]')) {
    entry.addEventListener('click', () => {
      ;(doc.getElementById('rest-menu') as HTMLDetailsElement).open = false
      const menu = doc.getElementById(entry.dataset['opens']!) as HTMLDetailsElement | null
      if (!menu) return
      // Help and Account have hidden summaries in this layout. Wait for the
      // phone popover to open before handing focus to its heading.
      menu.addEventListener('toggle', () => {
        const heading = menu.querySelector<HTMLElement>('.ed-pop-title')
        if (heading && menu.open) {
          heading.tabIndex = -1
          heading.focus({ preventScroll: true })
        }
      }, { once: true })
      menu.open = true
    })
  }
  doc.querySelector('#rest-menu > summary')?.addEventListener('click', (event) => {
    const only = onlyBehindHelp(doc)
    if (!only) return
    event.preventDefault()
    if (only.open) only.open = false
    else doc.querySelector<HTMLElement>(`[data-opens="${only.id}"]`)?.click()
  })
  // Help open from the ? button is that button's own state, though the menu in it never opened.
  const help = doc.getElementById('help-menu') as HTMLDetailsElement | null
  help?.addEventListener('toggle', () => {
    const button = doc.querySelector('#rest-menu > summary')
    if (onlyBehindHelp(doc) === help) button?.setAttribute('aria-expanded', String(help.open))
    else button?.removeAttribute('aria-expanded')
  })
  return createEditorPanels(moved, doc)
}
