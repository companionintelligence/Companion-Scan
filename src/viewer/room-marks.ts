/**
 * Where the names, dots and count bubbles of the phone's 3D view go (the design's A19): a name beside its dot on the
 * five biggest things, a dot on each of the rest and a bubble with a count where those crowd, by the camera's own rule
 * (`mergeCrowded`, src/ui/ar-marks.ts). Every thing in view is in one of the three, so none disappears.
 *
 * Pure: src/viewer/viewer.ts projects the things each frame and draws what this returns.
 */
import { BUBBLE_R, DOT_R, mergeCrowded, middle, overlaps, type NameSide, type Rect } from '../ui/ar-marks.ts'

/** From the dot's middle to the near edge of its name. */
export const ROOM_NAME_GAP = 13
/** What a name covers may join a mark this far away and no further. */
export const ROOM_JOIN_PX = 72

export interface RoomMarkThing {
  key: string
  x: number
  y: number
  /** One of the five biggest, with its name's width in px. Null for the rest. */
  nameWidth: number | null
}

export interface RoomMarkArea {
  width: number
  height: number
  /** No name goes above this. */
  top: number
  nameHeight: number
  /** What nothing may cover: Home in 3D's room plates. */
  avoid: readonly Rect[]
}

export interface RoomDot {
  key: string
  x: number
  y: number
  /** Where its name sits. Null for a dot alone. */
  side: NameSide | null
  /** How far a name above or below its dot slides along to stay on the screen, in px. */
  slide: number
}

export interface RoomBubble {
  keys: string[]
  x: number
  y: number
}

const SIDES: readonly NameSide[] = ['right', 'left', 'above', 'below']

const around = (x: number, y: number, r: number): Rect => ({ left: x - r, top: y - r, right: x + r, bottom: y + r })

/** How far a name above or below a dot at `x` slides to stay on the screen, while its dot stays under it. */
export function nameSlide(x: number, width: number, screen: number): number {
  const reach = Math.max(0, width / 2 - DOT_R - 11)
  const wanted = Math.max(0, width / 2 - x) - Math.max(0, x + width / 2 - screen)
  return Math.max(-reach, Math.min(reach, wanted))
}

/** A name's box beside its dot. */
export function nameRect(x: number, y: number, width: number, height: number, side: NameSide, slide = 0): Rect {
  if (side === 'right' || side === 'left') {
    const left = side === 'right' ? x + ROOM_NAME_GAP : x - ROOM_NAME_GAP - width
    return { left, right: left + width, top: y - height / 2, bottom: y + height / 2 }
  }
  const top = side === 'above' ? y - ROOM_NAME_GAP - height : y + ROOM_NAME_GAP
  return { left: x - width / 2 + slide, right: x + width / 2 + slide, top, bottom: top + height }
}

/** `things` in the order their names matter: the biggest first. */
export function placeRoomMarks(things: readonly RoomMarkThing[], area: RoomMarkArea): { dots: RoomDot[], bubbles: RoomBubble[] } {
  const shown = things.filter((thing) => !area.avoid.some((plate) => overlaps(around(thing.x, thing.y, DOT_R), plate)))

  // Two big things at one spot share it: the bigger keeps its name and the other goes with the rest.
  const named: Array<RoomMarkThing & { nameWidth: number }> = []
  const rest: RoomMarkThing[] = []
  for (const thing of shown) {
    const crowded = named.some((other) => Math.hypot(other.x - thing.x, other.y - thing.y) < DOT_R * 2)
    if (thing.nameWidth === null || crowded) rest.push(thing)
    else named.push({ ...thing, nameWidth: thing.nameWidth })
  }

  // The rest, as dots and bubbles. One that would cover a named dot moves beside it, to the nearest free spot.
  const marks: Array<{ keys: string[], x: number, y: number, r: number }> = []
  const clear = (x: number, y: number, r: number): boolean =>
    !named.some((dot) => Math.hypot(dot.x - x, dot.y - y) < r + DOT_R) && !marks.some((mark) => Math.hypot(mark.x - x, mark.y - y) < r + mark.r)
  for (const group of mergeCrowded(rest).sort((a, b) => b.length - a.length)) {
    const r = group.length > 1 ? BUBBLE_R : DOT_R
    const at = middle(group)
    let spot = at
    if (!clear(at.x, at.y, r)) {
      const free = named.filter((dot) => Math.hypot(dot.x - at.x, dot.y - at.y) < r + DOT_R).flatMap((dot) =>
        Array.from({ length: 12 }, (_, i) => ({ x: dot.x + Math.cos(i * Math.PI / 6) * (r + DOT_R + 1), y: dot.y + Math.sin(i * Math.PI / 6) * (r + DOT_R + 1) })))
        .filter((way) => clear(way.x, way.y, r))
        .sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y))
      spot = free[0] ?? at
    }
    marks.push({ keys: group.map((thing) => thing.key), ...spot, r })
  }

  // The names, biggest first, each on the side that covers the fewest things. What a name covers joins the nearest mark
  // clear of it, so the count stays true. With no such side it is a dot until the view turns or zooms.
  const taken: Rect[] = [...area.avoid]
  const dots: RoomDot[] = named.map((thing) => {
    const sides = SIDES.flatMap((side) => {
      const slide = side === 'above' || side === 'below' ? nameSlide(thing.x, thing.nameWidth, area.width) : 0
      const rect = nameRect(thing.x, thing.y, thing.nameWidth, area.nameHeight, side, slide)
      const fits = rect.left >= 0 && rect.right <= area.width && rect.top >= area.top && rect.bottom <= area.height
        && !taken.some((other) => overlaps(rect, other))
        && !named.some((dot) => dot !== thing && overlaps(rect, around(dot.x, dot.y, DOT_R)))
      const covered = marks.filter((mark) => overlaps(rect, around(mark.x, mark.y, mark.r)))
      return fits ? [{ side, slide, rect, covered, count: covered.reduce((sum, mark) => sum + mark.keys.length, 0) }] : []
    }).sort((a, b) => a.count - b.count)
    for (const { side, slide, rect, covered } of sides) {
      const left = marks.filter((mark) => !covered.includes(mark))
      // A dot that takes others in becomes a bubble: it needs the room to grow.
      const open = left.filter((mark) => mark.r === BUBBLE_R || (!overlaps(rect, around(mark.x, mark.y, BUBBLE_R))
        && !taken.some((other) => overlaps(other, around(mark.x, mark.y, BUBBLE_R)))
        && !named.some((dot) => Math.hypot(dot.x - mark.x, dot.y - mark.y) < BUBBLE_R + DOT_R)
        && !left.some((other) => other !== mark && Math.hypot(other.x - mark.x, other.y - mark.y) < BUBBLE_R + other.r)))
      const joins = covered.map((mark) => open
        .map((to) => ({ mark, to, far: Math.hypot(to.x - mark.x, to.y - mark.y) }))
        .sort((a, b) => a.far - b.far)[0])
      if (joins.some((join) => !join || join.far > ROOM_JOIN_PX)) continue
      for (const join of joins) {
        join!.to.keys.push(...join!.mark.keys)
        join!.to.r = BUBBLE_R
        marks.splice(marks.indexOf(join!.mark), 1)
      }
      taken.push(rect)
      return { key: thing.key, x: thing.x, y: thing.y, side, slide }
    }
    return { key: thing.key, x: thing.x, y: thing.y, side: null, slide: 0 }
  })

  const bubbles: RoomBubble[] = []
  for (const mark of marks) {
    if (mark.keys.length === 1) dots.push({ key: mark.keys[0]!, x: mark.x, y: mark.y, side: null, slide: 0 })
    else bubbles.push({ keys: mark.keys.sort(), x: mark.x, y: mark.y })
  }
  return { dots, bubbles }
}
