/**
 * Stand-ins for the things of a solid home (./solid-home.ts): a plain shape for each kind of furniture, built of boxes to
 * the size it is given. A stand-in says what stands where and how big it is. It isn't the thing's own shape.
 *
 * Sizes: a box the phone measured is used as it is. A scan mostly has no more than a spot where the AI saw a sofa. Such a
 * thing is drawn at an ordinary size for its kind, and is marked as a guess. Small things (a cable, a spoon) and things
 * that are part of the room (a wall, a picture) have no stand-in unless they were measured.
 *
 * The furniture of the guide's designs (./guide/furniture.ts) is a proposal of one room with its own pivots and a dozen
 * meshes each. A home has tens of things on a phone's screen, so each is one mesh here. Pure: no three.js.
 */

/** What a box is made of. ./solid-home-view.ts has the colours. */
export type Tone = 'wall' | 'trim' | 'door' | 'glass' | 'floor' | 'main' | 'soft' | 'wood' | 'dark' | 'light' | 'leaf'

/** A box of a stand-in: its centre, x and z from the thing's middle and y from its foot, and its sides. Front is +z. */
export interface ThingBox { x: number, y: number, z: number, w: number, h: number, d: number, tone: Tone }

/** Width, height and depth, in metres. */
export type Size = readonly [w: number, h: number, d: number]

export type ThingKind = 'sofa' | 'armchair' | 'chair' | 'bed' | 'table' | 'lowTable' | 'desk' | 'cabinet' | 'wallCabinet' | 'counter' | 'shelf'
  | 'wardrobe' | 'fridge' | 'oven' | 'washer' | 'tv' | 'toilet' | 'sink' | 'bath' | 'stairs' | 'fireplace' | 'plant' | 'block'

interface Recipe {
  /** An ordinary size, for a thing that wasn't measured. Absent: it is drawn only when it was. */
  usual?: Size
  /** It stands with its back to a wall. */
  backed?: boolean
  boxes(size: Size): ThingBox[]
}

/** In shares of the size: a box from x0 to x1 of the width, y0 to y1 of the height and z0 to z1 of the depth. */
const part = ([w, h, d]: Size, tone: Tone, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): ThingBox => ({
  x: ((x0 + x1) / 2 - 0.5) * w, y: (y0 + y1) / 2 * h, z: ((z0 + z1) / 2 - 0.5) * d, w: (x1 - x0) * w, h: (y1 - y0) * h, d: (z1 - z0) * d, tone,
})
/** How many pieces `each` metres wide fit across, from 1 to `most`. */
const across = (width: number, each: number, most: number): number => Math.max(1, Math.min(most, Math.round(width / each)))
const range = (count: number): number[] => Array.from({ length: count }, (_, i) => i)

/** Four legs and what lies on them. */
const onLegs = (size: Size, tone: Tone, leg: Tone, top: number): ThingBox[] => {
  const [w, , d] = size
  const x = Math.min(0.06 / w, 0.2)
  const z = Math.min(0.06 / d, 0.2)
  return [part(size, tone, 0, 1, top, 1, 0, 1), ...[0.02, 0.98 - x].flatMap((x0) => [0.02, 0.98 - z].map((z0) => part(size, leg, x0, x0 + x, 0, top, z0, z0 + z)))]
}

/** A body with its doors across the front and, with `top`, a worktop over it. */
const fronted = (size: Size, doors: number, rows: number, top: boolean): ThingBox[] => {
  const plinth = Math.min(0.08 / size[1], 0.15)
  const cap = top ? 1 - Math.min(0.04 / size[1], 0.1) : 1
  const gap = 0.008
  return [
    part(size, 'dark', 0.02, 0.98, 0, plinth, 0.02, 0.9),
    part(size, 'wood', 0, 1, plinth, cap, 0, 0.95),
    ...(top ? [part(size, 'light', 0, 1, cap, 1, 0, 1)] : []),
    ...range(doors).flatMap((i) => range(rows).map((j) => part(size, 'main', i / doors + gap / size[0], (i + 1) / doors - gap / size[0],
      plinth + (cap - plinth) * j / rows + gap / size[1], plinth + (cap - plinth) * (j + 1) / rows - gap / size[1], 0.95, 0.985))),
  ]
}

const sofa = (size: Size): ThingBox[] => {
  const arm = Math.min(0.2 / size[0], 0.2)
  const seats = across(size[0] * (1 - 2 * arm), 0.75, 5)
  const seat = (i: number): readonly [number, number] => [arm + (1 - 2 * arm) * i / seats + 0.005, arm + (1 - 2 * arm) * (i + 1) / seats - 0.005]
  return [
    part(size, 'dark', 0.03, 0.97, 0, 0.1, 0.05, 0.95),
    part(size, 'main', 0, 1, 0.1, 0.32, 0, 1),
    part(size, 'main', 0, 1, 0.32, 1, 0, 0.25),
    ...[0, 1 - arm].map((x) => part(size, 'main', x, x + arm, 0.32, 0.7, 0.25, 1)),
    ...range(seats).flatMap((i) => [part(size, 'soft', ...seat(i), 0.32, 0.5, 0.25, 0.98), part(size, 'soft', ...seat(i), 0.5, 0.94, 0.25, 0.42)]),
  ]
}

const RECIPES: Record<ThingKind, Recipe> = {
  sofa: { usual: [2, 0.82, 0.92], backed: true, boxes: sofa },
  armchair: { usual: [0.85, 0.85, 0.85], boxes: sofa },
  chair: {
    usual: [0.46, 0.88, 0.5],
    boxes: (size) => [
      ...onLegs([size[0], size[1] * 0.52, size[2]], 'main', 'wood', 0.88),
      part(size, 'main', 0.04, 0.96, 0.6, 1, 0, 0.1),
      ...[0.04, 0.88].map((x) => part(size, 'wood', x, x + 0.08, 0.5, 0.62, 0.01, 0.09)),
    ],
  },
  bed: {
    usual: [1.5, 0.95, 2.05],
    backed: true,
    boxes: (size) => [
      part(size, 'wood', 0, 1, 0.06, 0.34, 0.02, 1),
      part(size, 'wood', 0, 1, 0, 1, 0, 0.03),
      part(size, 'light', 0.02, 0.98, 0.34, 0.56, 0.03, 0.98),
      part(size, 'main', 0.01, 0.99, 0.5, 0.585, 0.34, 0.99),
      ...range(across(size[0], 0.75, 2)).map((i, _, all) => part(size, 'soft', (i + 0.1) / all.length, (i + 0.9) / all.length, 0.56, 0.68, 0.06, 0.26)),
    ],
  },
  table: { usual: [1.4, 0.75, 0.85], boxes: (size) => onLegs(size, 'main', 'wood', 1 - Math.min(0.05 / size[1], 0.2)) },
  lowTable: { usual: [1, 0.42, 0.6], boxes: (size) => onLegs(size, 'main', 'wood', 1 - Math.min(0.05 / size[1], 0.2)) },
  desk: {
    usual: [1.3, 0.75, 0.65],
    backed: true,
    boxes: (size) => [...onLegs(size, 'main', 'dark', 1 - Math.min(0.04 / size[1], 0.2)), part(size, 'wood', 0.66, 0.96, 0.35, 0.94, 0.08, 0.92)],
  },
  cabinet: { usual: [0.9, 0.88, 0.45], backed: true, boxes: (size) => fronted(size, across(size[0], 0.5, 8), 1, true) },
  wallCabinet: { usual: [0.9, 0.7, 0.35], backed: true, boxes: (size) => fronted(size, across(size[0], 0.45, 8), 1, false).slice(1) },
  counter: { usual: [1.6, 0.9, 0.62], backed: true, boxes: (size) => fronted(size, across(size[0], 0.6, 10), 1, true) },
  shelf: {
    usual: [0.9, 1.7, 0.32],
    backed: true,
    boxes: (size) => {
      const side = Math.min(0.025 / size[0], 0.1)
      const thick = Math.min(0.025 / size[1], 0.1)
      const shelves = Math.max(2, Math.min(8, Math.round(size[1] / 0.35) + 1))
      return [
        ...[0, 1 - side].map((x) => part(size, 'main', x, x + side, 0, 1, 0, 1)),
        part(size, 'wood', side, 1 - side, 0, 1, 0, 0.06),
        ...range(shelves).map((i) => part(size, 'main', side, 1 - side, (1 - thick) * i / (shelves - 1), (1 - thick) * i / (shelves - 1) + thick, 0.06, 1)),
      ]
    },
  },
  wardrobe: { usual: [1.2, 2, 0.6], backed: true, boxes: (size) => fronted(size, across(size[0], 0.5, 8), 1, false) },
  fridge: {
    usual: [0.75, 1.78, 0.7],
    backed: true,
    boxes: (size) => [
      part(size, 'light', 0, 1, 0.02, 1, 0, 0.93),
      part(size, 'main', 0.005, 0.995, 0.36, 0.995, 0.935, 1), part(size, 'main', 0.005, 0.995, 0.03, 0.35, 0.935, 1),
    ],
  },
  oven: {
    usual: [0.65, 0.91, 0.64],
    backed: true,
    boxes: (size) => [
      part(size, 'light', 0, 1, 0, 0.97, 0, 0.95), part(size, 'dark', 0, 1, 0.97, 1, 0, 1),
      part(size, 'dark', 0.06, 0.94, 0.2, 0.72, 0.95, 0.99), part(size, 'main', 0.04, 0.96, 0.8, 0.92, 0.95, 0.99),
    ],
  },
  washer: {
    usual: [0.62, 0.86, 0.62],
    backed: true,
    boxes: (size) => [part(size, 'light', 0, 1, 0, 1, 0, 0.96), part(size, 'dark', 0.22, 0.78, 0.25, 0.68, 0.96, 1), part(size, 'main', 0.03, 0.97, 0.82, 0.95, 0.96, 0.99)],
  },
  tv: { boxes: (size) => [part(size, 'dark', 0, 1, 0, 1, 0, 1)] },
  toilet: {
    usual: [0.4, 0.78, 0.7],
    backed: true,
    boxes: (size) => [part(size, 'light', 0, 1, 0.45, 1, 0, 0.28), part(size, 'light', 0.2, 0.8, 0, 0.45, 0.1, 0.8), part(size, 'main', 0.02, 0.98, 0.45, 0.54, 0.28, 1)],
  },
  // A basin on its cupboard. In a kitchen it is in the counter, which is the bigger of the two and is the one drawn.
  sink: {
    usual: [0.6, 0.86, 0.5],
    backed: true,
    boxes: (size) => [...fronted(size, across(size[0], 0.45, 4), 1, true), part(size, 'main', 0.15, 0.85, 0.998, 1.006, 0.2, 0.85), part(size, 'dark', 0.47, 0.53, 1, 1.2, 0.08, 0.14)],
  },
  bath: {
    usual: [1.6, 0.56, 0.75],
    backed: true,
    boxes: (size) => [
      part(size, 'light', 0, 1, 0, 0.3, 0, 1), part(size, 'light', 0, 0.06, 0.3, 1, 0, 1), part(size, 'light', 0.94, 1, 0.3, 1, 0, 1),
      part(size, 'light', 0.06, 0.94, 0.3, 1, 0, 0.12), part(size, 'light', 0.06, 0.94, 0.3, 1, 0.88, 1),
    ],
  },
  // Climbs to the back. Which way the real ones climb isn't known.
  stairs: {
    boxes: (size) => {
      const steps = Math.max(2, Math.min(24, Math.round(size[1] / 0.18)))
      return range(steps).map((i) => part(size, i % 2 ? 'main' : 'wood', 0, 1, 0, (i + 1) / steps, 1 - (i + 1) / steps, 1 - i / steps))
    },
  },
  fireplace: { backed: true, boxes: (size) => [part(size, 'main', 0, 1, 0, 1, 0, 0.9), part(size, 'dark', 0.2, 0.8, 0.05, 0.6, 0.9, 0.95), part(size, 'light', 0, 1, 0.94, 1, 0, 1)] },
  plant: { usual: [0.5, 0.9, 0.5], boxes: (size) => [part(size, 'wood', 0.3, 0.7, 0, 0.3, 0.3, 0.7), part(size, 'leaf', 0.1, 0.9, 0.35, 0.8, 0.1, 0.9), part(size, 'leaf', 0.25, 0.75, 0.3, 1, 0.25, 0.75)] },
  block: { boxes: (size) => [part(size, 'main', 0, 1, 0, 1, 0, 1)] },
}

/** Matched at the end of a name, which is what the thing is: a table lamp is a lamp. The first that matches, so a coffee table is low. */
const WORDS: ReadonlyArray<readonly [RegExp, ThingKind]> = [
  [/\b(armchair|recliner|lounge chair|easy chair)\b/, 'armchair'],
  [/\b(sofa|couch|loveseat|settee|sectional|futon|sofa bed)\b/, 'sofa'],
  [/\b(coffee|side|end|low) table\b|\b(ottoman|nightstand|bedside table|footstool)\b/, 'lowTable'],
  [/\b(chair|stool|bench)\b/, 'chair'],
  [/\b(bed|crib|cot|mattress)\b/, 'bed'],
  [/\b(desk|workbench)\b/, 'desk'],
  [/\btable\b/, 'table'],
  [/\b(wardrobe|closet|armoire)\b/, 'wardrobe'],
  [/\b(fridge|refrigerator|freezer)\b/, 'fridge'],
  [/\b(oven|stove|range|cooker|cooktop)\b/, 'oven'],
  [/\b(washer|dryer|washerdryer|washing machine|dishwasher)\b/, 'washer'],
  [/\b(counter|countertop|kitchen island|island|worktop)\b/, 'counter'],
  [/\b(shelf|shelves|shelving|bookcase|bookshelf|rack)\b/, 'shelf'],
  [/\b(cabinet|cupboard|dresser|drawers?|sideboard|storage|credenza|console table|media console|tv stand|buffet|vanity)\b/, 'cabinet'],
  [/\b(tv|television|monitor|screen)\b/, 'tv'],
  [/\btoilet\b/, 'toilet'],
  [/\b(sink|basin)\b/, 'sink'],
  [/\b(bath|bathtub|tub)\b/, 'bath'],
  [/\b(stairs?|staircase|steps)\b/, 'stairs'],
  [/\bfireplace\b/, 'fireplace'],
  [/\bplant\b/, 'plant'],
]
/** Part of the room, or seen and not there: these are never a thing that stands in it, measured or not. */
const ROOM_WORDS = /\b(wall|floor|ceiling|door|doorway|window|opening|baseboard|beam|mirror|picture|painting|poster|rug|carpet|curtain|person|sync point|scene|room)\b/

/** What stands in for a thing called this. Null for what none does: part of the room or, when it wasn't measured, a small thing. */
export function thingKind(label: string, measured: boolean): ThingKind | null {
  const word = label.toLowerCase().replace(/[_-]+/g, ' ').trim()
  // A detector can give every name for a thing, the usual one first: "wardrobe, closet, press".
  const noun = word.replace(/\(.*?\)/g, ' ').split(',')[0]!.replace(/\bchest of drawers\b/, 'dresser').replace(/\b(hair|hand) dryer\b/, 'hairdryer')
    .split(/ (?:with|of|in|on|under|by|for) /)[0]!.replace(/( units?| (?:set|frame|top|bowl|[a-z])|[\s#\d.,:]+)+$/, '').trim()
  const kind = WORDS.find(([is]) => new RegExp(`(?:${is.source})$`).test(noun))?.[1]
  if (kind) return measured || RECIPES[kind].usual ? kind : null
  return measured && word && !ROOM_WORDS.test(word) ? 'block' : null
}

export const usualSize = (kind: ThingKind): Size | null => RECIPES[kind].usual ?? null
export const standsAtWall = (kind: ThingKind): boolean => RECIPES[kind].backed === true
export const thingBoxes = (kind: ThingKind, size: Size): ThingBox[] => RECIPES[kind].boxes(size)
