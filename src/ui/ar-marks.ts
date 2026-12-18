/**
 * Where the camera's names and dots go (the design's "AR names and dots", A10 and A12): a dot on each thing, a name
 * pill on three at most, each shrinking to its dot 3 s after it appeared, count bubbles where dots crowd and nothing in
 * the top 150 px, the bottom 200 px or over the HUD's glass.
 *
 * Pure: it takes where the things project on screen and returns what to draw. ./overlay.ts projects and draws.
 */
import { tableTextWidth, type MeasureText } from './fp/text-width.ts'

/** A name shows this long, then shrinks to its dot. */
export const AR_NAME_MS = 3_000
/** A thing that has had its name waits at least this long before it is named again. */
export const AR_NAME_REST_MS = 6_000
/** At most this many names on screen. */
export const AR_MAX_NAMES = 3
/** Dots closer than this merge into a count bubble. */
export const AR_MERGE_PX = 24
/** Nothing is drawn above this, or 8 px under the coach, whichever is lower. */
export const AR_ZONE_TOP_PX = 150
/** Nothing is drawn in the bottom this many px. */
export const AR_ZONE_BOTTOM_PX = 200
/** The pill's geometry, from the kit: 32 px tall, 13 px from the dot, 12 px padding, 6 px before the distance. */
const PILL_H = 32
const PILL_GAP = 13
const PILL_PAD = 12
const DIST_GAP = 6
/** The dot's radius with its ring, and the bubble's. */
export const DOT_R = 7
export const BUBBLE_R = 12

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface ArZone {
  width: number
  height: number
  /** The coach plate's bottom edge, when it shows. */
  coachBottom?: number | null
  /** The HUD's glass: nothing may sit on it. */
  avoid: readonly Rect[]
}

export interface ArThing {
  key: string
  /** Where it projects, in viewport px. */
  x: number
  y: number
  /** Metres from the phone. */
  distance: number
  /** Its name, lower case on the camera. */
  name: string
  /** Under `LOW_CONFIDENCE`: a question mark and a dashed outline. */
  unsure: boolean
  /** Left at the fallback depth: a hollow ring and no distance. */
  hollow: boolean
  /** When it was found, for newest first. */
  foundAt: number
  /** Personal tags stay selectable by name even after automatic labels rotate out. */
  pinned?: boolean
}

export type NameSide = 'right' | 'left' | 'above' | 'below'

export interface ArDot {
  key: string
  x: number
  y: number
  hollow: boolean
  /** The pill beside it, when it is named. */
  name: { text: string, distance: string | null, unsure: boolean, side: NameSide } | null
}

export interface ArBubble {
  /** The things it stands for, sorted, joined: stable while they stay together. */
  key: string
  keys: string[]
  x: number
  y: number
  count: number
}

/** The live distance, as the pills have always written it: 80 cm under 1 m, 2.8 m from there on. */
export function distanceText(metres: number): string {
  return metres < 1 ? `${Math.round(metres * 100)} cm` : `${metres.toFixed(1)} m`
}

/** The name's words: the thing's name, with a question mark when the AI isn't sure. */
export function nameText(thing: Pick<ArThing, 'name' | 'unsure'>): string {
  return thing.unsure ? `${thing.name}?` : thing.name
}

export const overlaps = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The AR zone: the rows between the top and bottom bands. */
export function zoneBounds(zone: ArZone): { top: number, bottom: number } {
  const top = Math.max(AR_ZONE_TOP_PX, zone.coachBottom != null ? zone.coachBottom + 8 : 0)
  return { top, bottom: zone.height - AR_ZONE_BOTTOM_PX }
}

/** Whether a rect lies inside the AR zone and off the HUD's glass. */
function fits(rect: Rect, zone: ArZone, bounds: { top: number, bottom: number }): boolean {
  if (rect.left < 0 || rect.right > zone.width || rect.top < bounds.top || rect.bottom > bounds.bottom) return false
  return !zone.avoid.some((glass) => overlaps(rect, glass))
}

function pillRect(x: number, y: number, width: number, side: NameSide): Rect {
  if (side === 'right') return { left: x + PILL_GAP, top: y - PILL_H / 2, right: x + PILL_GAP + width, bottom: y + PILL_H / 2 }
  if (side === 'left') return { left: x - PILL_GAP - width, top: y - PILL_H / 2, right: x - PILL_GAP, bottom: y + PILL_H / 2 }
  const top = side === 'above' ? y - 48 : y + 16
  return { left: x - width / 2, top, right: x + width / 2, bottom: top + PILL_H }
}

/** The middle of a group of dots. */
export function middle(group: ReadonlyArray<{ x: number, y: number }>): { x: number, y: number } {
  return {
    x: group.reduce((sum, t) => sum + t.x, 0) / group.length,
    y: group.reduce((sum, t) => sum + t.y, 0) / group.length,
  }
}

/**
 * Dots that crowd, in groups: one of more than one is a count bubble at its middle. In order of key, so a group is the
 * same from frame to frame.
 */
export function mergeCrowded<T extends { key: string, x: number, y: number }>(things: readonly T[]): T[][] {
  const groups: T[][] = []
  for (const thing of [...things].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const near = groups.find((group) => {
      const at = middle(group)
      return Math.hypot(thing.x - at.x, thing.y - at.y) < AR_MERGE_PX
    })
    if (near) near.push(thing)
    else groups.push([thing])
  }
  // A group's middle moves as it grows, so two marks can still end up over each other: any two that would overlap
  // merge too, until none do. A bubble never covers a dot or another bubble.
  const radius = (group: readonly T[]): number => (group.length > 1 ? BUBBLE_R : DOT_R)
  const clash = (a: readonly T[], b: readonly T[]): boolean => {
    const ma = middle(a)
    const mb = middle(b)
    return Math.hypot(ma.x - mb.x, ma.y - mb.y) < radius(a) + radius(b)
  }
  for (let merged = true; merged;) {
    merged = false
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (!clash(groups[i]!, groups[j]!)) continue
        groups[i]!.push(...groups.splice(j, 1)[0]!)
        merged = true
        j = i
      }
    }
  }
  return groups
}

/**
 * The layout over time: which things are named now, kept from frame to frame. Feed it every frame with `layout`.
 */
export class ArMarkLayout {
  private readonly namedAt = new Map<string, number>()
  private readonly measure: MeasureText

  constructor(measure: MeasureText = tableTextWidth) {
    this.measure = measure
  }

  /** The pill's width for a thing: padding, the name at 15 px 600, the distance at 15 px 500. */
  pillWidth(thing: ArThing): number {
    const words = this.measure(nameText(thing), 15)
    const distance = thing.hollow ? 0 : DIST_GAP + this.measure(distanceText(thing.distance), 15)
    return Math.ceil(PILL_PAD * 2 + words + distance)
  }

  layout(things: readonly ArThing[], zone: ArZone, now: number): { dots: ArDot[], bubbles: ArBubble[] } {
    const bounds = zoneBounds(zone)
    const inZone = things.filter((thing) => fits(
      { left: thing.x - DOT_R, top: thing.y - DOT_R, right: thing.x + DOT_R, bottom: thing.y + DOT_R }, zone, bounds,
    ))

    const bubbles: ArBubble[] = []
    const singles: ArThing[] = []
    for (const group of mergeCrowded(inZone)) {
      if (group.length === 1) {
        singles.push(group[0]!)
        continue
      }
      const keys = group.map((thing) => thing.key).sort()
      const { x, y } = middle(group)
      const rect = { left: x - BUBBLE_R, top: y - BUBBLE_R, right: x + BUBBLE_R, bottom: y + BUBBLE_R }
      if (fits(rect, zone, bounds)) bubbles.push({ key: keys.join('|'), keys, x, y, count: group.length })
    }

    // Names: the ones already showing keep their place until their 3 s are up. Then the longest without a name, the
    // newest and the nearest the centre, one at a time while a pill fits.
    for (const [key, at] of this.namedAt) {
      if (!singles.some((thing) => thing.key === key) && now - at >= AR_NAME_MS) this.namedAt.delete(key)
    }
    const showing = (key: string): boolean => {
      const at = this.namedAt.get(key)
      return at !== undefined && now - at < AR_NAME_MS
    }
    const rested = (key: string): boolean => {
      const at = this.namedAt.get(key)
      return at === undefined || now - at >= AR_NAME_MS + AR_NAME_REST_MS
    }
    const cx = zone.width / 2
    const cy = (bounds.top + bounds.bottom) / 2
    const centre = (thing: ArThing): number => Math.hypot(thing.x - cx, thing.y - cy)
    const lastNamed = (thing: ArThing): number => this.namedAt.get(thing.key) ?? Number.NEGATIVE_INFINITY
    const queue = singles
      .filter((thing) => !showing(thing.key) && rested(thing.key))
      .sort((a, b) => lastNamed(a) - lastNamed(b) || b.foundAt - a.foundAt || centre(a) - centre(b))
    const pinned = singles.filter(thing => thing.pinned).sort((a,b) => centre(a) - centre(b))
    const order = [...pinned, ...singles.filter(t => !t.pinned && showing(t.key)), ...queue.filter(t => !t.pinned)]

    const taken: Rect[] = [
      ...singles.map((t) => ({ left: t.x - DOT_R, top: t.y - DOT_R, right: t.x + DOT_R, bottom: t.y + DOT_R })),
      ...bubbles.map((b) => ({ left: b.x - BUBBLE_R, top: b.y - BUBBLE_R, right: b.x + BUBBLE_R, bottom: b.y + BUBBLE_R })),
    ]
    const names = new Map<string, NonNullable<ArDot['name']>>()
    for (const thing of order) {
      if (names.size >= AR_MAX_NAMES) break
      const width = this.pillWidth(thing)
      const ownDot = { left: thing.x - DOT_R, top: thing.y - DOT_R, right: thing.x + DOT_R, bottom: thing.y + DOT_R }
      const side = (['right', 'left', 'above', 'below'] as const).find((way) => {
        const rect = pillRect(thing.x, thing.y, width, way)
        return fits(rect, zone, bounds) && !taken.some((other) => !sameRect(other, ownDot) && overlaps(rect, other))
      })
      // No room for it now: it stays a dot, and a name already showing gives up the rest of its time.
      if (!side) continue
      taken.push(pillRect(thing.x, thing.y, width, side))
      if (!showing(thing.key)) this.namedAt.set(thing.key, now)
      names.set(thing.key, {
        text: nameText(thing),
        distance: thing.hollow ? null : distanceText(thing.distance),
        unsure: thing.unsure,
        side,
      })
    }

    const dots = singles.map((thing): ArDot => ({
      key: thing.key,
      x: thing.x,
      y: thing.y,
      hollow: thing.hollow,
      name: names.get(thing.key) ?? null,
    }))
    return { dots, bubbles }
  }
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom
}
