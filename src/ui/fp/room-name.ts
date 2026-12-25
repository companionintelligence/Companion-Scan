/**
 * The room's name on the Finish sheet (the design's A15): the name suggested from the things the walk found, the chips
 * under the field, and the room of the place a name saves into. Pure, so the rule is tested without a browser.
 *
 * The rule is the design's, in its order: a bed is Bedroom; a sofa and a TV are Living room; an oven or a fridge is
 * Kitchen; a desk and a monitor are Office. A label matches by a whole word, with a few synonyms, so "double bed" is a
 * bed and "bedside table" is not.
 */

/** The words each thing the rule names goes by in a label. */
const THING_WORDS = {
  bed: ['bed'],
  sofa: ['sofa', 'couch', 'settee'],
  tv: ['tv', 'television', 'telly'],
  oven: ['oven', 'stove', 'cooker'],
  fridge: ['fridge', 'refrigerator', 'freezer'],
  desk: ['desk'],
  monitor: ['monitor'],
} as const satisfies Record<string, readonly string[]>

type RuleThing = keyof typeof THING_WORDS

/** The design's rule: a room's name and what it needs. `all` needs every thing, `any` one of them. */
const RULES: ReadonlyArray<{ name: string; all?: readonly RuleThing[]; any?: readonly RuleThing[] }> = [
  { name: 'Bedroom', all: ['bed'] },
  { name: 'Living room', all: ['sofa', 'tv'] },
  { name: 'Kitchen', any: ['oven', 'fridge'] },
  { name: 'Office', all: ['desk', 'monitor'] },
]

/** The chips' names, in their order, before Other. */
export const ROOM_CHIP_NAMES = ['Office', 'Bedroom', 'Kitchen', 'Living room'] as const

/** The last chip: it empties the field for a name of the person's own. */
export const OTHER_CHIP = 'Other'

/** What a walk saves as: a room, the whole home as one plan, or one thing (A06's ways). */
export type WalkKind = 'room' | 'whole-home' | 'object'

/** The name a whole-home walk saves as. */
export const WHOLE_HOME_NAME = 'Whole home'

const words = (label: string): string[] => label.toLowerCase().split(/[^a-z]+/).filter(Boolean)

/** The things of the rule that `labels` hold. */
function thingsIn(labels: Iterable<string>): Set<RuleThing> {
  const found = new Set<RuleThing>()
  for (const label of labels) {
    const said = new Set(words(label))
    for (const [thing, names] of Object.entries(THING_WORDS) as Array<[RuleThing, readonly string[]]>) {
      if (names.some((name) => said.has(name))) found.add(thing)
    }
  }
  return found
}

/** The room's name the things found suggest, or null when none of the rule's rooms fits. */
export function suggestRoomName(labels: Iterable<string>): string | null {
  const found = thingsIn(labels)
  for (const rule of RULES) {
    if (rule.all && rule.all.every((thing) => found.has(thing))) return rule.name
    if (rule.any && rule.any.some((thing) => found.has(thing))) return rule.name
  }
  return null
}

const fold = (name: string): string => name.trim().toLocaleLowerCase()

/** The chips under the field: two room names other than the one in it, in their order, then Other. */
export function roomChips(field: string): string[] {
  const shown = fold(field)
  return [...ROOM_CHIP_NAMES.filter((name) => fold(name) !== shown).slice(0, 2), OTHER_CHIP]
}

/** A room of the place: its area's id and name. */
export interface PlaceRoom {
  areaId: string
  name: string
}

/** The room a typed name saves into: the place's room of that name (trimmed, case ignored), or null for a new one. */
export function roomNamed(rooms: readonly PlaceRoom[], name: string): PlaceRoom | null {
  const wanted = fold(name)
  if (!wanted) return null
  return rooms.find((room) => fold(room.name) === wanted) ?? null
}

/** Whether a name is a room's, as roomNamed matches a typed name to its room: trimmed, case ignored. */
export function isRoomName(name: string, room: string): boolean {
  const wanted = fold(name)
  return wanted !== '' && wanted === fold(room)
}

/** What the field starts with, and whether the hint shows: the walk's way first, then the things found. */
export function startingName(kind: WalkKind, labels: Iterable<string>): { name: string; suggested: boolean } {
  if (kind === 'whole-home') return { name: WHOLE_HOME_NAME, suggested: false }
  if (kind === 'object') return { name: '', suggested: false }
  const suggested = suggestRoomName(labels)
  return suggested ? { name: suggested, suggested: true } : { name: '', suggested: false }
}
