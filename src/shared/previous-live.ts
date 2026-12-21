/** Only an explicit comparison to the preceding live view authorizes a second
 * summary. A saved visit, an inferred move or a general follow-up does not. */
const prior = /^(?:(?:my |the |our )?(?:previous|last|prior) (?:live )?(?:view|question|look|pass|angle|counts?|tags?|sightings?)|before|then|last time)$/
const change = /^(?:what(?:'s| has)? changed|what(?:'s| is) (?:different|new)|has anything changed|did anything change|which (?:counts|tags|sightings) changed|how (?:have|did) (?:the |these )?(?:counts|tags|sightings) changed?)\b/
const subject = /^(?:(?:this|the|my|these|the current|my current|current) (?:live |tag |sighting )?(?:view|counts?|tags?|sightings?)|this|now)$/

export function wantsPreviousLive(question: string): boolean {
  const q = question.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/, '').replace(/[?!.]+$/, '').replace(/,? please$/, '')
  const changed = change.exec(q)
  if (changed) {
    const rest = q.slice(changed[0].length).replace(/^ (?:in|with) (?:the |my |these )?(?:tag |sighting )?(?:counts|tags|sightings)\b/, '')
    if (!rest) return !q.endsWith(' new')
    const since = /^ (?:since|from|compared (?:to|with)) (.+)$/.exec(rest)
    return rest === ' after rescanning' || !!since && prior.test(since[1])
  }
  const compare = /^(?:compare (.*?)|how (?:do|does) (.*?) compare) (?:to|with) (.+)$/.exec(q)
  return !!compare && subject.test(compare[1] || compare[2]) && prior.test(compare[3])
}
