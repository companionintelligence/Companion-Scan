/**
 * Show, beside the tools: what the view draws (wave 30, docs/factory/30-editor-redesign/0006). The rooms as outlines, 3D dots,
 * a solid home drawn from the measured plan, the 3D model or photo-real, a switch for each thing drawn over them and, under More layers, what is rarely needed: the raw
 * LiDAR, the dots' colour and which scans.
 *
 * Why a switch can't be used here is worked out by `whyNotShown`, with no page. The rest is the menu's DOM (viewer.html,
 * `#show-menu`). What a switch does is the viewer's (`showHost`, viewer.ts).
 */
import { VIEW_COPY } from '../ui/fp/view-copy.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import type { LucideName } from '../ui/icons.ts'
import { JOB_PROBLEM_COPY } from '../ui/fp/problem-copy.ts'
import { LAYER_LABELS } from '../world/layers.ts'
import type { LayerType } from '../world/types.ts'

export type Look = 'outlines' | 'dots' | 'home' | 'model' | 'photoReal'
/** The looks a scan has only once a job made them. */
export type MadeLook = 'model' | 'photoReal'
export type DotColour = 'own' | 'height' | 'kind'
export type ScanChoice = 'all' | 'newest' | 'room' | 'ticked'
export type ShowKey = 'things' | 'names' | 'floor' | 'streetMap' | 'path' | 'photos'
  | 'shapes' | 'mesh' | 'lidar' | 'marks' | 'person'

const LAYER_ICONS: Record<ShowKey, LucideName> = {
  things: 'box', names: 'pencil', floor: 'grid-2x2-check', streetMap: 'map', path: 'footprints', photos: 'camera',
  shapes: 'square-dashed', mesh: 'orbit', lidar: 'scan-line', marks: 'map-pin', person: 'person-standing',
}
/**
 * Where a look stands in the rooms shown: there to draw, or why not. Not built yet, being built and didn't build are what
 * the scan's jobs say (`madeState`, src/project/room-model.ts); too big is a photo-real 3D this device refused.
 */
export type LookState = 'ready' | 'make' | 'building' | 'failed' | 'tooBig'

export interface ShowSwitch {
  key: ShowKey
  words: string
  /** The scans' layers it draws and what to say when no scan here has one. */
  layers?: readonly LayerType[]
  none?: string
  /** Few scans have it, so it is in the list only where one does. */
  rare?: true
}

/** What a person turns on and off as they look around, in the design's words. */
export const SHOW_SWITCHES: readonly ShowSwitch[] = [
  { key: 'things', words: VIEW_COPY.things },
  { key: 'names', words: VIEW_COPY.names },
  // The tiles of where was walked, the flat surfaces found and the metre grid: one floor.
  { key: 'floor', words: 'Floor' },
  // The map at true scale under the scans (./map-plane-panel.ts). Why it can't be shown is the host's to say.
  { key: 'streetMap', words: 'Street map' },
  { key: 'path', words: VIEW_COPY.path, layers: ['cameraPath'], none: 'No scan here kept the path.' },
  { key: 'photos', words: VIEW_COPY.photos, layers: ['cameraFrustums', 'rgbFrames'], none: 'No scan here kept its photos.' },
]
export const MORE_SWITCHES: readonly ShowSwitch[] = [
  { key: 'shapes', words: 'Shapes of things', layers: ['detections'], none: 'Nothing has been found here yet.' },
  { key: 'mesh', words: LAYER_LABELS.mesh, layers: ['mesh'], none: 'No scan here has a mesh.' },
  { key: 'lidar', words: 'Raw LiDAR', layers: ['depth'], none: 'No scan here kept its LiDAR points.', rare: true },
  { key: 'marks', words: VIEW_COPY.lineUpMarks, layers: ['anchor'], none: 'No scan here was lined up with a mark.' },
  { key: 'person', words: '4D person', layers: ['splat4d'], none: 'No scan here has a person recorded in it.', rare: true },
]

/**
 * What the place's scans hold, by layer: what can be drawn (`layerHasContent`, ./layer-rows.ts), what is still being read
 * and what couldn't be.
 */
export interface LayerFacts {
  drawn: ReadonlySet<LayerType>
  loading: ReadonlySet<LayerType>
  unread: ReadonlySet<LayerType>
}

/** Why a switch can't be used here, or null when it can. */
export function whyNotShown({ layers, none }: ShowSwitch, facts: LayerFacts): string | null {
  if (!layers || layers.some((layer) => facts.drawn.has(layer))) return null
  if (layers.some((layer) => facts.loading.has(layer))) return 'Still opening.'
  if (layers.some((layer) => facts.unread.has(layer))) return 'The photos here couldn\'t be read.'
  return none ?? null
}

/** The one that tells the most first. */
const LOOK_ORDER: readonly LookState[] = ['ready', 'building', 'tooBig', 'failed', 'make']

/** A look in all the rooms shown, from each room's: there when one room has it, else the reason that tells the most. */
export function lookAcross(rooms: readonly LookState[]): LookState {
  return LOOK_ORDER.find((state) => rooms.includes(state)) ?? 'make'
}

/** Why each look that can't be picked can't: "Not built yet: 3D model and Photo-real." Null when both can. */
export function notBuilt(built: Readonly<Record<MadeLook, LookState>>): string | null {
  const named = (state: LookState): string => (['model', 'photoReal'] as const).filter((look) => built[look] === state).map((look) => VIEW_COPY[look]).join(' and ')
  const reasons: Array<[Exclude<LookState, 'ready'>, (looks: string) => string]> = [
    ['make', (looks) => `${VIEW_COPY.notBuilt}: ${looks}. A scan's own panel makes them.`],
    ['building', (looks) => `Being built: ${looks}.`],
    ['failed', (looks) => `${JOB_PROBLEM_COPY.didntBuild}: ${looks}. A scan's own panel can try again.`],
    ['tooBig', (looks) => `Too big to show here: ${looks}.`],
  ]
  return reasons.filter(([state]) => named(state)).map(([state, line]) => line(named(state))).join(' ') || null
}

/** The rooms whose photo-real 3D this device can't hold (./splat-policy.ts). They stay as dots. */
export function tooBigToShow(rooms: readonly string[]): string {
  return rooms.length === 1
    ? `The photo-real 3D of ${rooms[0]} is too big to show here.`
    : `The photo-real 3D of ${rooms.slice(0, -1).join(', ')} and ${rooms.at(-1)} is too big to show here.`
}

export interface ShowHost {
  look(): Look
  setLook(look: Look): void
  /** Where each look stands in the rooms shown. */
  built(): Record<MadeLook, LookState>
  /** What the solid home of the rooms shown is made of, or null when they have no walls to draw one from. */
  home(): string | null
  /** True when nothing in the rooms shown has an outline, so their dots stand in. */
  nothingOutlined(): boolean
  facts(): LayerFacts
  on(key: ShowKey): boolean
  set(key: ShowKey, on: boolean): void
  /** Why there is no street map to show, and whether giving the Place a location would bring one. Null when there is one. */
  noMap(): { why: string; locate: boolean } | null
  /** Opens where the Place's location is set. */
  locate(): void
  colour(): DotColour
  setColour(colour: DotColour): void
  scans(): { choice: ScanChoice; inRoom: boolean; list: ReadonlyArray<{ id: string; words: string; on: boolean }> }
  setScans(choice: ScanChoice): void
  tick(scanId: string, on: boolean): void
}

/** Wires the menu. Call the answer when something it shows changed. */
export function mountShowMenu(host: ShowHost, doc: Document = document): () => void {
  const menu = doc.getElementById('show-menu') as HTMLDetailsElement
  const at = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
  const looks = [...menu.querySelectorAll<HTMLButtonElement>('[data-look]')]
  const colour = at<HTMLSelectElement>('show-colour')
  const scans = at<HTMLSelectElement>('show-scans')
  const all = [...SHOW_SWITCHES, ...MORE_SWITCHES]

  const locate = h(doc, 'button', 'ed-btn is-line is-small', { type: 'button', id: 'show-locate', 'data-edit': '' }, ['Set this Place\'s location'])
  locate.hidden = true
  locate.addEventListener('click', () => {
    menu.open = false
    host.locate()
  })

  const boxes = new Map(all.map((item) => {
    const box = h(doc, 'input', 'ed-switch', { type: 'checkbox', role: 'switch', 'data-show': item.key }) as HTMLInputElement
    const why = h(doc, 'p', 'ed-say', { id: `show-why-${item.key}` })
    box.setAttribute('aria-describedby', why.id)
    box.addEventListener('change', () => {
      host.set(item.key, box.checked)
      draw()
    })
    const label = h(doc, 'span', 'ed-layer-label', {}, [iconEl(doc, LAYER_ICONS[item.key], 17), item.words])
    const line = h(doc, 'label', 'ed-line', {}, [label, box])
    at(SHOW_SWITCHES.includes(item) ? 'show-switches' : 'show-layers').append(line, why)
    if (item.key === 'streetMap') why.after(locate)
    return [item.key, { line, box, why }] as const
  }))

  const draw = (): void => {
    if (!menu.open) return
    const built = host.built()
    const look = host.look()
    const home = host.home()
    for (const button of looks) {
      const of = button.dataset['look'] as Look
      button.setAttribute('aria-pressed', String(of === look))
      button.disabled = of === 'home' ? home === null : (of === 'model' || of === 'photoReal') && built[of] !== 'ready'
    }
    const say = at('show-look-say')
    say.textContent = [look === 'outlines' && host.nothingOutlined() ? 'Nothing here has an outline yet, so you see the dots.' : null,
      look === 'home' ? home : home === null ? 'No walls were found here, so there is no solid home.' : null, notBuilt(built)].filter(Boolean).join(' ')
    say.hidden = !say.textContent
    const facts = host.facts()
    for (const item of all) {
      const { line, box, why } = boxes.get(item.key)!
      const noMap = item.key === 'streetMap' ? host.noMap() : null
      if (item.key === 'streetMap') locate.hidden = !noMap?.locate
      const reason = noMap?.why ?? (item.key === 'path' && look === 'home' ? 'Not drawn on the solid home.' : whyNotShown(item, facts))
      box.disabled = reason !== null
      box.checked = reason === null && host.on(item.key)
      why.textContent = reason
      line.hidden = Boolean(item.rare) && reason !== null
      why.hidden = reason === null || line.hidden
    }
    const more = MORE_SWITCHES.filter(({ key }) => boxes.get(key)!.box.checked).length
    at('show-more-on').textContent = more === 0 ? 'None on' : `${more} on`
    colour.value = host.colour()
    // Outlines are in the colour of each kind already, and a splat has its photos' colours.
    ;(colour.closest('label') as HTMLElement).hidden = look === 'outlines' || look === 'photoReal'
    const { choice, inRoom, list } = host.scans()
    scans.value = choice
    scans.querySelector<HTMLOptionElement>('[value="room"]')!.disabled = !inRoom && choice !== 'room'
    const ticks = at('show-ticks')
    ticks.hidden = choice !== 'ticked'
    // Drawn again only when the list changed, so a box keeps the focus as it is ticked.
    const key = JSON.stringify(list.map(({ id, words }) => [id, words]))
    if (ticks.dataset['of'] !== key) {
      ticks.dataset['of'] = key
      ticks.replaceChildren(...list.map(({ id, words }) => {
        const box = h(doc, 'input', '', { type: 'checkbox', 'data-scan': id }) as HTMLInputElement
        box.addEventListener('change', () => host.tick(id, box.checked))
        return h(doc, 'label', 'ed-line', {}, [h(doc, 'span', '', {}, [words]), box])
      }))
    }
    for (const { id, on } of list) ticks.querySelector<HTMLInputElement>(`[data-scan="${CSS.escape(id)}"]`)!.checked = on
  }

  for (const button of looks) {
    button.addEventListener('click', () => {
      host.setLook(button.dataset['look'] as Look)
      draw()
    })
  }
  colour.addEventListener('change', () => {
    host.setColour(colour.value as DotColour)
    draw()
  })
  scans.addEventListener('change', () => {
    host.setScans(scans.value as ScanChoice)
    draw()
  })
  // What can be shown changes as the scans load, so it is read again each time the menu opens.
  menu.addEventListener('toggle', draw)
  return draw
}
