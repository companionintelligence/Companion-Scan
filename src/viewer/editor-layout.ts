/**
 * The editor's drawer layout (FN-064): which panels the right drawer holds, and the two collapse buttons.
 *
 * This was two inline scripts in viewer.html, a third that repeated what `switchSidebarTab` (./viewer.ts) already does
 * on a tab click, and viewer.ts's own layout rules beside them. It is code now, run by viewer.ts before anything reads
 * the panels.
 *
 *  - The Project, Layers and Edit panels move from the left rail into the right drawer (`#details-panel-host`), and the
 *    Map Quality headline and the Scene layers list move to `#sidebar-layer-info` beside the navigation. Where the
 *    drawers are sheets, one at a time, they head the Layers panel instead, and the left rail's Place hierarchy heads the
 *    Project panel. The panels move as they are: the same nodes, so ids and every listener stay.
 *  - Each drawer's collapse button and its reopen tab (outside the clipped drawer, so a collapsed drawer can always be
 *    reopened) toggle `collapsed`, keep `aria-expanded` and the chevron in step, and then fire `resize`, which the
 *    renderer listens to once the width transition has finished.
 *  - On a phone, where the drawers are sheets over the foot of the 3D view, both start closed. So they do on a short
 *    screen (a phone held sideways), where the two drawers would leave a strip of the view between them. On a narrow
 *    one (a tablet held upright) the right drawer starts closed, so the view gets the room.
 *  - Anywhere else a drawer somebody closed is still closed the next time, and the left one's reopen tab names the list
 *    it opens (`EDITOR_PANELS_KEY`).
 *
 * Which panel shows for which tab, `#sidebar-layer-info` included, is `switchSidebarTab`'s alone.
 */

import { EDITOR_PANELS_KEY } from '../shared/storage-keys.ts'

/** How long the drawers' width transition runs before the renderer is told to resize, in ms (viewer.html's CSS). */
export const DRAWER_TRANSITION_MS = 250

/** Where viewer.html's phone rules make the drawers sheets over the view. */
export const SHEET_LAYOUT_QUERY = '(max-width: 720px)'
/** A screen too short to share with two open drawers: a phone held sideways. */
export const SHORT_LAYOUT_QUERY = '(max-height: 500px)'
/** A screen where two open drawers (280 and 340 px) would leave the view less than they take: a tablet held upright. */
export const NARROW_LAYOUT_QUERY = '(max-width: 1100px)'

/** Move the Project, Layers and Edit panels into the right drawer, and the read-most-used layer controls to the rail. */
export function arrangeDrawerPanels(doc: Document = document, win?: Partial<Pick<Window, 'matchMedia'>>): void {
  const host = doc.getElementById('details-panel-host')
  if (!host) return
  for (const name of ['world', 'layers', 'edit']) {
    const panel = doc.getElementById(`tab-${name}`)
    if (!panel) continue
    panel.classList.remove('sidebar-panel', 'active')
    panel.classList.add('details-panel')
    host.appendChild(panel)
  }

  const layerInfo = doc.getElementById('sidebar-layer-info')
  const layersPanel = doc.getElementById('layers-panel-content')
  // The left rail's sections of the Project and Layers tabs sit beside the navigation: the active scan's most-read
  // visual controls, and the Place hierarchy. A phone's sheets are shown one at a time, and the left one closes as a
  // right one opens, so there each section heads its tab's panel instead.
  const layerControls = [doc.getElementById('quality-section'), layersPanel?.querySelector<HTMLElement>(':scope > details.layer-tool') ?? null]
    .filter((node): node is HTMLElement => node !== null)
  const placeSection = doc.getElementById('project-hierarchy-editor')
  const projectPanel = doc.getElementById('tab-world')
  const rail = layerInfo?.parentElement
  const sheetQuery = win?.matchMedia?.(SHEET_LAYOUT_QUERY)
  const place = (sheets: boolean): void => {
    if (layerInfo && layersPanel) {
      if (sheets) layersPanel.prepend(...layerControls)
      else for (const node of layerControls) layerInfo.appendChild(node)
    }
    if (projectPanel && rail && placeSection) {
      if (sheets) projectPanel.prepend(placeSection)
      else rail.insertBefore(placeSection, layerInfo)
    }
  }
  place(sheetQuery?.matches === true)
  sheetQuery?.addEventListener?.('change', (event) => place(event.matches))
}

/** One drawer's collapse wiring: the button inside it, the reopen tab outside it, and the chevrons each shows. */
interface DrawerControls {
  drawer: string
  collapse: string
  reopen: string
  /** The collapse button's chevron while the drawer is open, and while it is collapsed. */
  openGlyph: string
  collapsedGlyph: string
}

const DRAWERS: readonly DrawerControls[] = [
  { drawer: 'sidebar', collapse: 'sidebar-collapse-btn', reopen: 'sidebar-reopen-tab', openGlyph: '◀', collapsedGlyph: '▶' },
  { drawer: 'details-drawer', collapse: 'details-collapse-btn', reopen: 'details-reopen-tab', openGlyph: '▶', collapsedGlyph: '◀' },
]

/** What the drawers need of the window: where the resize is fired, and how wide it is. A test stands in for both. */
type DrawerWindow = Pick<Window, 'dispatchEvent' | 'setTimeout'> & Partial<Pick<Window, 'matchMedia' | 'localStorage'>>

/** How the side panels were left: by drawer id, and the left one's tab. */
interface KeptPanels {
  drawers?: Record<string, 'open' | 'closed'>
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
    win.localStorage?.setItem(EDITOR_PANELS_KEY, JSON.stringify({ ...kept, ...change, drawers: { ...kept.drawers, ...change.drawers } }))
  } catch { /* A browser that keeps nothing opens both panels next time. */ }
}

/** The left panel's tab as it was last left, or null. */
export function keptSidebarTab(win: Partial<Pick<Window, 'localStorage'>> = window): string | null {
  return keptPanels(win).tab ?? null
}

/** Keeps the left panel's tab, and names it on the tab that reopens the panel. */
export function nameSidebarTab(name: string, label: string, doc: Document = document, win: Partial<Pick<Window, 'localStorage'>> = window): void {
  keepPanels(win, { tab: name })
  const reopen = doc.getElementById('sidebar-reopen-tab')
  const word = reopen?.querySelector('span')
  if (!reopen || !word) return
  word.textContent = label
  reopen.title = `Show ${label.toLowerCase()}`
  reopen.setAttribute('aria-label', reopen.title)
}

/** Wire both drawers' collapse buttons and reopen tabs. */
export function wireDrawerCollapse(doc: Document = document, win: DrawerWindow = window): void {
  // Open sheets cover the scene the editor was opened to show, and the right one lies over the left one.
  const sheetQuery = win.matchMedia?.(SHEET_LAYOUT_QUERY)
  const sheets = sheetQuery?.matches === true
  const short = win.matchMedia?.(SHORT_LAYOUT_QUERY).matches === true
  const narrow = win.matchMedia?.(NARROW_LAYOUT_QUERY).matches === true
  const kept = keptPanels(win).drawers ?? {}
  // A sheet, and a panel of a window too short for both, start closed each time, so neither is kept.
  const keeps = (): boolean => !sheetQuery?.matches && !win.matchMedia?.(SHORT_LAYOUT_QUERY).matches
  const shut: Array<() => void> = []
  for (const controls of DRAWERS) {
    const drawer = doc.getElementById(controls.drawer)
    const collapse = doc.getElementById(controls.collapse)
    const reopen = doc.getElementById(controls.reopen)
    if (!drawer || !collapse || !reopen) continue
    const setCollapsed = (collapsed: boolean): void => {
      drawer.classList.toggle('collapsed', collapsed)
      collapse.textContent = collapsed ? controls.collapsedGlyph : controls.openGlyph
      collapse.setAttribute('aria-expanded', String(!collapsed))
      reopen.setAttribute('aria-expanded', String(!collapsed))
      // Resize the renderer once the width transition has finished.
      win.setTimeout(() => win.dispatchEvent(new Event('resize')), DRAWER_TRANSITION_MS)
    }
    const press = (collapsed: boolean): void => {
      setCollapsed(collapsed)
      if (keeps()) keepPanels(win, { drawers: { [controls.drawer]: collapsed ? 'closed' : 'open' } })
    }
    collapse.addEventListener('click', () => press(!drawer.classList.contains('collapsed')))
    reopen.addEventListener('click', () => press(false))
    const asLeft = kept[controls.drawer] ?? (narrow && controls.drawer === 'details-drawer' ? 'closed' : 'open')
    if (sheets || short || asLeft === 'closed') setCollapsed(true)
    shut.push(() => setCollapsed(true))
  }
  // A phone turned upright with both drawers open would get two sheets, one over the other.
  sheetQuery?.addEventListener?.('change', (event) => { if (event.matches) shut.forEach((close) => close()) })
}

/** The top bar's menus. Each is a <details>, which stays open until its own summary is pressed again. */
const MENUS = ['place-menu', 'view-menu', 'help-menu', 'workspace-menu', 'share-menu']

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
    for (const menu of open()) {
      if (!menu.contains(event.target as Node)) { menu.open = false; closed = true }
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
      if (held) menu.querySelector('summary')?.focus()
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

/** The whole layout, as viewer.html's inline scripts used to apply it. */
export function arrangeEditorLayout(doc: Document = document): void {
  arrangeDrawerPanels(doc, window)
  wireDrawerCollapse(doc)
  wireMenuDismiss(doc)
  wireMenuPanels(doc)
}
