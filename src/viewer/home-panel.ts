/**
 * The editor's left panel: the plan of the place with every room on it, then the rooms or what is in the one the view is in
 * (wave 30, docs/factory/30-editor-redesign/0004). Closed, it is the rail: the plan as an icon and a word for each list.
 *
 * It draws. What there is comes from the editor through `HomePanelHost` and is worked out in ./home-panel-model.ts. Scans and
 * Photos are lists the editor had before (`buildScanItem`, ./photo-inventory.ts), shown here for one room.
 */
import { roomAt } from '../project/home-plan.ts'
import type { RoomPhoto } from '../project/room-model.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { drawPlacePlan, fpEmptyPlan, type PlacedRoom } from '../ui/fp/footprint.ts'
import { notesNudge, ROOM_COPY } from '../ui/fp/room-copy.ts'
import { thingThumbs } from '../ui/fp/thing-rows.ts'
import type { LucideName } from '../ui/icons.ts'
import { makeOrb } from '../agents/scene-orb.ts'
import {
  apartLine, noRoomsLine, notScannedLine, PANEL_COPY, planBlocks, roomHereLine, roomRowLine, thingGroups, thingLine, type PanelFloor, type PanelRoom,
  type PanelThing,
} from './home-panel-model.ts'

export type PanelTab = 'ask' | 'rooms' | 'things' | 'scans' | 'photos' | 'notes'

export const TAB_WORDS: Readonly<Record<PanelTab, string>> = { ask: 'Ask', rooms: 'Rooms', things: 'Things', scans: 'Scans', photos: 'Photos', notes: 'Notes' }
export const TAB_ICONS: Readonly<Record<PanelTab, LucideName>> = { ask: 'message-circle-question', rooms: 'house', things: 'box', scans: 'footprints', photos: 'images', notes: 'notebook-pen' }

/** The lists the panel has: a place's, or a room's. Ask Companion's page is before them, for who may ask (`HomePanelHost.ask`). */
export function panelTabs(room: string | null): PanelTab[] {
  return room === null ? ['rooms', 'things', 'photos', 'notes'] : ['things', 'scans', 'photos', 'notes']
}

const THUMB_PX = 40
const RAIL_PLAN = { width: 48, height: 24 }
/** The rows the room list shows before the place's are known, as viewer.html draws them. app.css sets each bar's width. */
const WAITING_ROWS = 4

export interface PanelNote { body: string; who: string }

export interface HomePanelHost {
  placeName(): string
  /** False until the place has been read. */
  ready(): boolean
  /** It could not be read: the view says why and this panel has nothing to list. */
  failed(): boolean
  /**
   * While the place opens, where a room has got to: on its way, in the view, or none of its scans could be drawn
   * (./place-opening.ts). Absent, every room is in.
   */
  opens?(roomId: string): 'waiting' | 'in' | 'out'
  /** The place is opening. Absent, it isn't. */
  waiting?(): boolean
  rooms(): readonly PanelRoom[]
  floors(): readonly PanelFloor[]
  /** The floor the plan and the view show, in a place with two or more. */
  floor(): string | null
  showFloor(id: string): void
  /** The rooms on this floor as the view has them: lined up in one frame, and each of the others in its own. */
  plan(): { linedUp: readonly PlacedRoom[]; apart: readonly PlacedRoom[] }
  things(): readonly PanelThing[]
  /** The room the view is in, or null for the whole place. */
  here(): string | null
  goTo(room: string | null): void
  /** The picked thing's id. */
  picked(): string | null
  openThing(thing: PanelThing): void
  /** Why a room with scans has no things, when the scan can say. */
  whyNone(room: PanelRoom): { headline: string; detail: string } | null
  notes(): readonly PanelNote[]
  canEdit(): boolean
  /** Ask Companion's page: there, there once the place is in, or not for this link or place. Absent, there is none. */
  ask?(): 'ready' | 'waiting' | 'none'
  /** Whether a note can be added: an editor may and so may a link that can comment. */
  canComment(): boolean
  lineUp(room: PanelRoom): void
  /** Add a room, at the foot of the panel: asks for its name, adds it to the place and goes to it. */
  addRoom(): void
  scan(room: PanelRoom): void
  /** What More offers for the room the view is in. */
  more(room: PanelRoom): ReadonlyArray<{ word: string; icon: LucideName; danger?: boolean; run: () => void }>
  photo(photo: RoomPhoto): Promise<string | null>
  tab(): PanelTab
  openTab(tab: PanelTab): void
}

export interface HomePanel {
  /** Draws it all again, once however often it is asked before the next frame. */
  refresh(): void
}

export function createHomePanel(host: HomePanelHost, doc: Document = document): HomePanel {
  const at = <T extends HTMLElement>(id: string): T => doc.getElementById(id) as T
  const planBox = at('home-plan')
  const floorsBox = at('home-floors')
  const hereBox = at('home-here')
  const noteBox = at('home-note')
  const rail = at('home-rail')
  const rooms = at('rooms-list')
  const things = at('things-list')
  const thumbs = thingThumbs(doc, (photo) => host.photo(photo), THUMB_PX)
  /** The room under the pointer in the list, lit on the plan. */
  let hovered: string | null = null
  let drawn: { tile: number; offX: number; offY: number; rooms: PlacedRoom[] } | null = null

  const button = (word: string, look: string, run: () => void, icon?: LucideName): HTMLButtonElement => {
    const el = h(doc, 'button', `ed-btn ${look}`, { type: 'button' }, [icon ? iconEl(doc, icon, 18) : null, word])
    el.addEventListener('click', run)
    return el
  }
  const row = (title: string, sub: string | HTMLElement, options: { lead?: HTMLElement; end?: HTMLElement | null; on?: boolean; key: string; run?: () => void }): HTMLElement => {
    const second = typeof sub === 'string' ? (sub ? h(doc, 'span', 'ed-row-sub', {}, [sub]) : null) : sub
    const words = h(doc, 'span', 'ed-row-words', {}, [h(doc, 'span', 'ed-row-title', {}, [title]), second])
    const main = options.run
      ? h(doc, 'button', 'ed-row-main', { type: 'button', 'data-key': options.key, ...(options.on ? { 'aria-current': 'true' } : {}) }, [options.lead, words])
      : h(doc, 'div', 'ed-row-main', {}, [options.lead, words])
    if (options.run) main.addEventListener('click', options.run)
    return h(doc, 'div', `ed-row${options.on ? ' is-on' : ''}`, {}, [main, options.end])
  }
  /** A bar where words are on their way, the width of what usually stands there: given, or app.css's for where it is. */
  const waitBar = (width: number | null, look = ''): HTMLElement =>
    h(doc, 'span', `ed-wait${look}`, { ...(width === null ? {} : { style: `--w: ${width}px` }), 'aria-hidden': 'true' })
  const opening = (): boolean => host.waiting?.() === true
  const group = (title: string, count: string): HTMLElement => h(doc, 'h3', 'ed-group', {}, [h(doc, 'span', '', {}, [title]), h(doc, 'span', '', {}, [count])])
  /** Draws a list again and puts the keyboard back on the row it was on. */
  const fill = (into: HTMLElement, parts: readonly HTMLElement[]): void => {
    const focused = into.contains(doc.activeElement) ? doc.activeElement?.getAttribute('data-key') : null
    into.replaceChildren(...parts)
    if (focused) [...into.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.dataset['key'] === focused)?.focus({ preventScroll: true })
  }
  const hereRoom = (): PanelRoom | null => {
    const id = host.here()
    return id === null ? null : host.rooms().find((room) => room.id === id) ?? null
  }

  // ---- the plan
  const drawPlan = (): void => {
    const { linedUp, apart } = host.plan()
    const width = planBox.clientWidth
    const height = planBox.clientHeight
    drawn = null
    const empty = linedUp.length + apart.length === 0
    planBox.classList.toggle('is-empty', empty)
    // Until the first room is in, the plan waits. A place whose rooms didn't open has no plan to offer to start either.
    const coming = !host.failed() && (!host.ready() || opening())
    planBox.classList.toggle('is-waiting', empty && coming)
    if (width === 0 || height === 0) return
    if (empty) {
      const out = host.rooms().some((room) => host.opens?.(room.id) === 'out')
      planBox.replaceChildren(...(host.ready() && !coming && !out ? [fpEmptyPlan(doc, { width, height })] : []))
      return
    }
    const placed = planBlocks(linedUp, apart.map((room) => ({ ...room, drag: true })), { width: width - 24, height: height - 24 })
    const lit = hovered ?? host.here()
    const plan = drawPlacePlan(doc, placed, { place: host.placeName(), width, height, pad: 12, ...(lit === null ? {} : { highlight: lit }) })
    drawn = { tile: plan.tile, offX: plan.offX, offY: plan.offY, rooms: placed }
    planBox.replaceChildren(plan.svg)
  }
  const planRoomAt = (event: MouseEvent): string | null => {
    if (!drawn) return null
    const box = planBox.getBoundingClientRect()
    return roomAt(drawn.rooms, (event.clientX - box.left - drawn.offX) / drawn.tile, (event.clientY - box.top - drawn.offY) / drawn.tile)
  }
  const light = (id: string | null): void => {
    if (hovered === id) return
    hovered = id
    drawPlan()
    for (const el of rooms.querySelectorAll<HTMLElement>('.ed-row')) el.classList.toggle('is-lit', el.dataset['room'] === id)
  }
  planBox.addEventListener('pointermove', (event) => {
    const room = planRoomAt(event)
    planBox.classList.toggle('is-over-room', room !== null)
    light(room)
  })
  planBox.addEventListener('pointerleave', () => light(null))
  planBox.addEventListener('click', (event) => {
    const room = planRoomAt(event)
    if (room !== null) host.goTo(room === host.here() ? null : room)
  })

  // ---- the room the view is in
  const todo = (room: PanelRoom): HTMLButtonElement | null => {
    if (!host.canEdit()) return null
    if (room.scans === 0) return button(PANEL_COPY.scan, 'is-line is-small', () => host.scan(room))
    return room.linedUp ? null : button(ROOM_COPY.lineUp, 'is-line is-small', () => host.lineUp(room))
  }
  const drawMore = (room: PanelRoom): HTMLElement | null => {
    const items = host.more(room)
    if (items.length === 0) return null
    const menu = h(doc, 'div', 'ed-pop ed-menu', { id: 'home-more', popover: 'auto', role: 'menu', 'aria-label': `${ROOM_COPY.more}, ${room.name}` }, items.map((item) => {
      const entry = h(doc, 'button', `ed-btn is-wide${item.danger ? ' is-danger' : ''}`, { type: 'button', role: 'menuitem' }, [iconEl(doc, item.icon, 18), item.word])
      entry.addEventListener('click', () => {
        menu.hidePopover()
        item.run()
      })
      return entry
    }))
    const open = button(ROOM_COPY.more, 'is-quiet', () => menu.togglePopover(), 'ellipsis')
    open.setAttribute('aria-haspopup', 'menu')
    open.dataset['key'] = 'more'
    menu.addEventListener('toggle', (event) => {
      const isOpen = (event as ToggleEvent).newState === 'open'
      open.setAttribute('aria-expanded', String(isOpen))
      if (!isOpen) return
      const box = open.getBoundingClientRect()
      menu.style.top = `${box.bottom + 4}px`
      menu.style.left = `${Math.max(8, box.right - menu.offsetWidth)}px`
      menu.querySelector('button')?.focus()
    })
    menu.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (step === 0) return
      event.preventDefault()
      const entries = [...menu.querySelectorAll('button')]
      entries[(entries.indexOf(doc.activeElement as HTMLButtonElement) + step + entries.length) % entries.length]?.focus()
    })
    return h(doc, 'span', '', {}, [open, menu])
  }
  const drawHere = (): void => {
    const room = hereRoom()
    const none = host.ready() && host.rooms().length === 0
    hereBox.hidden = !room && !none
    noteBox.hidden = true
    if (none) fill(hereBox, [h(doc, 'h1', '', {}, [PANEL_COPY.noRooms]), h(doc, 'p', '', {}, [noRoomsLine(host.canEdit())])])
    if (!room) return
    const back = button(host.placeName(), 'is-text', () => host.goTo(null), 'chevron-left')
    back.dataset['key'] = 'home'
    back.setAttribute('aria-label', `Back to ${host.placeName()}`)
    // An open menu is being read: a job finishing must not take it away.
    if (!hereBox.querySelector('#home-more:popover-open')) {
      fill(hereBox, [h(doc, 'div', 'ed-here-up', {}, [back, drawMore(room)]), h(doc, 'h1', '', {}, [room.name]), h(doc, 'p', '', {}, [roomHereLine(room, Date.now())])])
    }
    const why = room.scans === 0 ? notScannedLine(host.canEdit()) : room.linedUp ? null : apartLine(host.placeName())
    if (why === null) return
    noteBox.hidden = false
    fill(noteBox, [h(doc, 'p', '', {}, [why]), ...[todo(room)].filter((el) => el !== null)])
  }

  // ---- the lists
  const roomRow = (room: PanelRoom, index: number): HTMLElement => {
    const { id } = room
    const opens = host.opens?.(id) ?? 'in'
    const sub = opens === 'waiting'
      ? waitBar(96 + (id.length * 7) % 40, ' ed-row-sub')
      : opens === 'out'
        ? h(doc, 'span', 'ed-row-sub is-error', {}, [PANEL_COPY.didntOpen])
        : roomRowLine(room, Date.now(), host.rooms().filter((each) => each.scans > 0).length < 2)
    const end = opens !== 'in' ? null : room.building
      ? h(doc, 'span', 'ed-pill is-info', {}, [h(doc, 'span', 'dot'), ROOM_COPY.building])
      : todo(room)
    // Scans can finish between pointer-down and click. Keep the actual button for a room
    // in the same slot. Its only action is by ID. Secondary actions need the latest room.
    const old = rooms.children.item(index) as HTMLElement | null
    const el = old?.dataset['room'] === id ? old : null
    const main = el?.querySelector('button.ed-row-main')
    if (el && main) {
      const title = main.querySelector('.ed-row-title')!
      if (title.textContent !== room.name) title.textContent = room.name
      const next = typeof sub === 'string' ? h(doc, 'span', 'ed-row-sub', {}, [sub]) : sub
      const previous = main.querySelector('.ed-row-sub')
      if (!previous) title.after(next)
      else if (!previous.isEqualNode(next)) previous.replaceWith(next)
      main.nextElementSibling?.remove()
      if (end) el.append(end)
      return el
    }
    const fresh = row(room.name, sub, { key: `room ${id}`, end, run: () => host.goTo(id) })
    fresh.dataset['room'] = id
    fresh.addEventListener('pointerenter', () => {
      if ((host.opens?.(id) ?? 'in') === 'in') light(id)
    })
    fresh.addEventListener('pointerleave', () => light(null))
    return fresh
  }
  const visibleRooms = (): readonly PanelRoom[] => {
    const floor = host.floor()
    return floor === null ? host.rooms() : host.rooms().filter((room) => room.floor === floor)
  }
  const drawRooms = (): void => {
    const all = visibleRooms()
    const listed = host.ready() ? all.map(roomRow) : []
    const waitingRows = Array.from({ length: WAITING_ROWS }, () => h(doc, 'div', 'ed-row', { 'aria-hidden': 'true' }, [
      h(doc, 'span', 'ed-row-main', {}, [h(doc, 'span', 'ed-row-words', {}, [waitBar(null), waitBar(null, ' ed-row-sub')])]),
    ]))
    const content = host.ready() ? listed : host.failed() ? [] : waitingRows
    if (content.length !== rooms.children.length || content.some((el, index) => el !== rooms.children.item(index)))
      fill(rooms, content)
    const busy = !host.failed() && (!host.ready() || all.some((room) => host.opens?.(room.id) === 'waiting'))
    if (busy) rooms.setAttribute('aria-busy', 'true')
    else rooms.removeAttribute('aria-busy')
  }
  const thingRow = (thing: PanelThing): HTMLElement => {
    const on = host.picked() === thing.id
    const el = row(thing.unsure ? `${thing.name}?` : thing.name, thingLine(thing), {
      lead: h(doc, 'span', 'ed-thumb', {}, [thumbs.thumb({ photo: thing.photo, label: thing.name })]), on, key: `thing ${thing.id}`, run: () => host.openThing(thing),
    })
    el.dataset['thing'] = thing.id
    return el
  }
  const drawThings = (): void => {
    const room = hereRoom()
    const visible = visibleRooms()
    const ids = new Set(visible.map((item) => item.id))
    // Filter before grouping so uncertain detections also stay on their own floor.
    const all = host.things().filter((thing) => ids.has(thing.roomId))
    const groups = thingGroups(all, visible, room?.id ?? null, host.canEdit())
    const why = groups.length === 0 && room && room.scans > 0 ? host.whyNone(room) : null
    if (why) {
      fill(things, [h(doc, 'p', 'ed-say', {}, [h(doc, 'strong', '', {}, [why.headline]), ` ${why.detail}`])])
      return
    }
    fill(things, groups.length > 0
      ? groups.flatMap((one) => [...(one.title === null ? [] : [group(one.title, one.count)]), ...one.things.flatMap(thingRow)])
      : host.failed() ? [] : [h(doc, 'p', 'ed-say', {}, [host.ready() ? ROOM_COPY.noThings : ROOM_COPY.thingsLoading])])
  }
  const drawNotes = (): void => {
    const notes = host.notes()
    fill(at('review-comments-list'), notes.length > 0
      ? notes.map((note, index) => row(note.body, note.who, { key: `note ${index}` }))
      : [h(doc, 'p', 'ed-say', {}, [PANEL_COPY.noNotes])])
    at('review-comments-who').textContent = notesNudge(host.placeName())
    at('review-comment-form').hidden = !host.canComment()
  }

  // ---- the tabs and the rail
  const drawTabs = (): void => {
    const ask = host.ask?.() ?? 'none'
    const shown: PanelTab[] = [...(ask === 'none' ? [] : ['ask' as const]), ...panelTabs(host.here())]
    for (const [id, word] of Object.entries(TAB_WORDS) as Array<[PanelTab, string]>) {
      const tab = at<HTMLButtonElement>(`tab-btn-${id}`)
      tab.hidden = !shown.includes(id) || host.failed() || (host.ready() && host.rooms().length === 0)
      if (id === 'ask') tab.disabled = ask !== 'ready'
      if (!tab.querySelector('svg')) tab.replaceChildren(id === 'ask' ? makeOrb() : iconEl(doc, TAB_ICONS[id], 17), word)
    }
    const entry = (id: PanelTab, lead: Element): HTMLElement => {
      const el = h(doc, 'button', '', { type: 'button', 'data-rail': id, 'data-key': id }, [lead, TAB_WORDS[id]])
      if (id === 'ask') {
        el.setAttribute('aria-label', 'Ask Companion')
        el.toggleAttribute('disabled', ask !== 'ready')
      }
      // In a room the plan's button opens the list it was left on.
      el.addEventListener('click', () => host.openTab(id === 'rooms' && host.here() !== null ? (host.tab() === 'ask' ? 'things' : host.tab()) : id))
      return el
    }
    const mini = h(doc, 'span', 'ed-rail-plan')
    const { linedUp, apart } = host.plan()
    const placed = planBlocks(linedUp, apart, RAIL_PLAN)
    if (placed.length > 0) {
      const here = host.here()
      const { svg } = drawPlacePlan(doc, placed, { place: host.placeName(), ...RAIL_PLAN, thumb: true, pad: 0, ...(here === null ? {} : { highlight: here }) })
      svg.setAttribute('aria-hidden', 'true')
      mini.append(svg)
    } else if (!host.failed() && (!host.ready() || opening())) mini.append(waitBar(null, ' is-thumb'))
    else mini.append(iconEl(doc, 'map', 20))
    fill(rail, [...(ask === 'none' ? [] : [entry('ask', makeOrb())]), entry('rooms', mini), ...shown.filter((id) => id !== 'ask' && id !== 'rooms').map((id) => entry(id, iconEl(doc, TAB_ICONS[id], 20)))])
  }
  const drawFloors = (): void => {
    const floors = host.floors()
    floorsBox.hidden = floors.length === 0
    // Long labels and larger buildings need a picker instead of a row of clipped buttons.
    if (floors.length > 2 || floors.some((floor) => floor.name.length > 12)) {
      const options = floors.map(({ id, name }) => {
        const count = host.rooms().filter((room) => room.floor === id).length
        return h(doc, 'option', '', { value: id }, [name + ' · ' + count + (count === 1 ? ' room' : ' rooms')])
      })
      const picker = h(doc, 'select', 'ci-select', { 'aria-label': 'Show floor', 'data-key': 'floor-picker' }, options)
      picker.value = host.floor() ?? floors[0]!.id
      picker.addEventListener('change', () => host.showFloor(picker.value))
      fill(floorsBox, [picker])
      return
    }
    fill(floorsBox, floors.map((floor) => {
      const el = h(doc, 'button', '', { type: 'button', 'aria-pressed': String(host.floor() === floor.id), 'data-key': 'floor ' + floor.id, title: floor.name }, [floor.name])
      el.addEventListener('click', () => host.showFloor(floor.id))
      return el
    }))
  }

  const draw = (): void => {
    drawFloors()
    drawPlan()
    drawHere()
    drawTabs()
    drawRooms()
    drawThings()
    drawNotes()
  }

  const add = at<HTMLButtonElement>('btn-add-room')
  add.replaceChildren(iconEl(doc, 'plus', 18), PANEL_COPY.addRoom)
  add.addEventListener('click', () => host.addRoom())

  let waiting = false
  const view = doc.defaultView!
  const refresh = (): void => {
    if (waiting) return
    waiting = true
    view.requestAnimationFrame(() => {
      waiting = false
      draw()
    })
  }
  // The plan is drawn to the box's size, which the panel's edge and the window change.
  new view.ResizeObserver(() => drawPlan()).observe(planBox)
  draw()
  return { refresh }
}
