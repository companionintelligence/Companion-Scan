/**
 * The words of lining up a walk with its place (docs/factory/29-footprint-redesign/0010): leaving marks as a walk
 * begins in a place with none (A16), finding them as a later walk begins (A25), the frame-shift sheet and Check it lines
 * up's answer. Copied from the design word for word. Where the design gives an example, the rule is a function here.
 */
import { RECOMMENDED_BASELINE_M } from '../../world/baseline-guidance.ts'

export const MARKS_COPY = {
  // A16, the offer.
  offerBody: 'Leave two marks now and later rooms line up with this one.',
  leaveMarks: 'Leave marks',
  notNow: 'Not now',
  // A16, marks mode.
  mark1Line: "Tap the floor at the foot of something that won't move.",
  mark1Hint: 'A door frame you pass from other rooms works well.',
  namePlaceholder: 'Door frame by the hall',
  next: 'Next',
  mark2Line: `Walk ${RECOMMENDED_BASELINE_M} m or more, about four steps, then tap a second spot.`,
  tooCloseHint: `${RECOMMENDED_BASELINE_M} m or more works best.`,
  addThird: 'Add a third mark',
  startWalk: 'Start the walk',
  mark3Step: 'Mark 3 (optional)',
  mark3Line: 'It helps later rooms check they line up.',
  noFloor: "The floor isn't found yet. Point the phone at the floor or set the mark anyway.",
  // A tap while the floor is still being looked for, before noFloor is due: its first sentence, then the coach's advice.
  findingFloor: "The floor isn't found yet. Move the phone slowly from side to side.",
  // A tap before tracking has started: the coach's line 4.
  findingPlace: 'Move the phone slowly from side to side.',
  setAnyway: 'Set the mark anyway',
  // A tap that lands on no mark once both are set. Ours, as markSelected is.
  pickUp: 'Tap a mark to pick it up, then tap where it should go.',
  // Start the walk, while the photos of the marks come in. Ours.
  savingPhotos: 'Saving the photos of the marks…',
  cancel: 'Cancel',
  // A25, a later room.
  findFirst: 'Find the marks first.',
  skip: 'Skip lining up',
  skipCost: 'Skipped rooms save as Not lined up. You can line them up by hand later.',
  mismatch: "These marks don't match last time's. Check you tapped the same spots.",
  tryAgain: 'Try again',
  findAgain: 'Find mark 1 again so the rest of the walk lines up.',
  // A25, Check it lines up.
  checkAsk: 'Tap the floor at mark 1 again.',
  saveAndLineUp: 'Save this part, then line up again',
  keepGoing: 'Keep going',
  // A25c1, the frame-shift sheet.
  shiftTitle: 'Your phone lost its place for a moment',
  shiftBody: 'Parts after this may be shifted. Nothing is added until you choose.',
} as const

/** "Mark 1 of 2": the step a mark is, of the two a place needs. */
export function markStep(n: 1 | 2): string {
  return `Mark ${n} of 2`
}

/** A16: Line up the rooms in Home? */
export function offerTitle(place: string): string {
  return `Line up the rooms in ${place}?`
}

/** After a tap: Mark 1 set. Name it so you can find it again. */
export function markSet(n: 1 | 2 | 3): string {
  return `Mark ${n} set. Name it so you can find it again.`
}

/** The name a mark saves under when the field is left empty: Mark 1. */
export function markDefaultName(n: 1 | 2 | 3): string {
  return `Mark ${n}`
}

/** A tap on a mark picks it up to move it (today's adjust, in our words: the design has none). */
export function markSelected(n: 1 | 2 | 3): string {
  return `Mark ${n} selected. Tap where it should go.`
}

/**
 * Too close: That's 1.8 m from mark 1. Walk a bit further. Rounded down, so a pair just under the limit never reads as
 * the limit itself ("1.0 m" with a minimum of 1.0 m). A tenth of a nanometre is added first: two taps 0.6 m apart can
 * measure 0.5999999999999999, which is 0.6 and not 0.5.
 */
export function tooClose(separationM: number): string {
  return `That's ${(Math.floor(Math.max(0, separationM) * 10 + 1e-9) / 10).toFixed(1)} m from mark 1. Walk a bit further.`
}

/** A later room's last mark, where Start the walk waits for a press: Mark 2 found. Our words: the design has no such step. */
export function lastFound(n: 2 | 3): string {
  return `Mark ${n} found.`
}

/** A16b4: Both marks are set. Later rooms in Home line up with them. */
export function bothSet(place: string): string {
  return `Both marks are set. Later rooms in ${place} line up with them.`
}

/** A25: Find mark 1: Door frame by the hall. Tap the floor at its foot. A mark with no name is found by its number. */
export function findMark(n: 1 | 2 | 3, name: string | null): string {
  const named = name?.trim()
  return named ? `Find mark ${n}: ${named}. Tap the floor at its foot.` : `Find mark ${n}. Tap the floor at its foot.`
}

/** A25: Mark 1 found. Now find mark 2: Corner of the hall cupboard. */
export function markFound(n: 1 | 2, nextName: string | null): string {
  const named = nextName?.trim()
  return named ? `Mark ${n} found. Now find mark ${n + 1}: ${named}.` : `Mark ${n} found. Now find mark ${n + 1}.`
}

/** A25b2: the success pill, Lined up with Home. */
export function linedUpWith(place: string): string {
  return `Lined up with ${place}`
}

/** A distance for a check's answer: whole centimetres under a metre, a metre to one place from there. */
function landed(m: number): string {
  const abs = Math.abs(m)
  const cm = Math.round(abs * 100)
  return cm >= 100 ? `${abs.toFixed(1)} m` : `${cm} cm`
}

/**
 * A25c2, A25c3: where the check's tap landed, and what that means. Whether the walk has shifted is today's verdict, the
 * check's own limits (`FrameClosureRecord.exceeded`, src/ar/closure.ts). The design's 15 cm is a starting point to tune
 * with the frame-shift tests, and that limit is not changed here.
 */
export function checkAnswer(distanceM: number, shifted: boolean): string {
  return shifted
    ? `Your tap landed ${landed(distanceM)} from mark 1. Parts of this walk have shifted.`
    : `Your tap landed ${landed(distanceM)} from mark 1. It's lined up.`
}
