/** Session-local counts for answering a live follow-up. Never include in a Hub request. */
export function tagCounts(labels: readonly string[]) {
  const counts = new Map<string, number>()
  for (const label of labels) if (label) counts.set(label, (counts.get(label) ?? 0) + 1)
  return counts
}

export function walkChange(question: string, before: Map<string, number> | undefined, now: Map<string, number>) {
  if (!/^what(?:’s|'s| has)? changed(?: since (?:then|last time|my last question))?[?!.]*$/i.test(question.trim())) return
  if (!before) return 'This is my first look at the tags in this walk. Ask again after scanning another view.'
  const changes: string[] = []
  for (const label of new Set([...now.keys(), ...before.keys()])) {
    const old = before.get(label) ?? 0
    const current = now.get(label) ?? 0
    if (old !== current) changes.push(label + ' · ' + old + ' → ' + current)
  }
  if (!changes.length) return 'The tag counts are unchanged since your last question. This does not rule out changes in the room.'
  const more = changes.length > 6 ? '\n' + (changes.length - 6) + ' more changes in Things.' : ''
  return 'Tag counts since your last question\n' + changes.slice(0, 6).join('\n') + more +
    '\n\nA new angle or a correction can change a count. These counts describe sightings.'
}
