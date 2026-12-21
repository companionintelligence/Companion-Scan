import type { PreviousLive, WalkTarget } from './scene-client.ts'

/** Local counts for the picker or a reply. Never include in a Hub request. */
export function tagCounts(labels: readonly string[]) {
  const counts = new Map<string, number>()
  for (const label of labels) if (label) counts.set(label, (counts.get(label) ?? 0) + 1)
  return counts
}

const localChange = /^what(?:’s|'s| has)? changed(?: since (?:then|last time|my last question))?[?!.]*$/i

/** The on-device shortcut can still name a newly added private tag when the
 * previous summary contained no anonymous sightings. Otherwise compare the
 * anonymous total, without retaining names or guessing which one changed. */
export function localWalkChange(question: string, before: PreviousLive | undefined, { live, walkLabels }: WalkTarget) {
  if (!localChange.test(question.trim())) return
  if (!live.tracking) return { matches: [], answer: 'Wait for tracking to return before comparing tags.' }
  if (before?.truncated || live.truncated)
    return { matches: [], answer: 'The tag list is partial. Check the full list in Things before comparing counts.' }
  const counts = (summary: PreviousLive) => new Map(summary.observations.map(row => [row.kind, row.count]))
  const prior = before && counts(before)
  const now = prior && !prior.has('object') && walkLabels ? tagCounts(walkLabels()) : counts(live)
  return walkChange(question, prior, now)
}

/** Only offer a camera action for a named group that is still present in this walk. */
export function walkChange(question: string, before: Map<string, number> | undefined, now: Map<string, number>) {
  if (!localChange.test(question.trim())) return
  const matches: string[] = []
  if (!before) return { matches, answer: 'This is my first look at the tags in this walk. Ask again after scanning another view.' }
  const changes: string[] = []
  for (const label of new Set([...now.keys(), ...before.keys()])) {
    const old = before.get(label) ?? 0
    const current = now.get(label) ?? 0
    if (old === current) continue
    changes.push(label + ' · ' + old + ' → ' + current)
    if (current && label !== 'object' && changes.length <= 6 && matches.length < 2) matches.push(label)
  }
  if (!changes.length) return { matches, answer: 'The tag counts are unchanged since your last question. This does not rule out changes in the room.' }
  const more = changes.length > 6 ? '\n' + (changes.length - 6) + ' more changes in Things.' : ''
  const answer = 'Tag counts since your last question\n' + changes.slice(0, 6).join('\n') + more +
    '\n\nA new angle or a correction can change a count. These counts describe sightings.'
  return { matches, answer }
}
