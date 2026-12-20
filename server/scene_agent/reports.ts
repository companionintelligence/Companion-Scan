type Message = { role: 'user' | 'assistant'; content: string }

// Decide whether a task is about something the person supplied. A statement
// plus a request is different from a question containing a suggested answer.
// No recognition of a report here gives it the status of a scan observation.
const sceneRequest = /\b(?:scan\w*|sightings?|camera|tags?|inventory|observations?|flags?|photos?|in view|looking at|selected|holding|held|detect\w*|what you see|coverage|tracking|confidence|uncertainty|flagged|in (?:the |this )?(?:walk|scene))\b/i
const report = /\b(?:(?:i|we) (?:[a-z]{2,24}ed|saw|heard|read|wrote|left|put|found|took|bought|hung|sold)\b|(?:my|our|is|are|was|were|has|have|had|says?|reads?|contains?|weighs?|holds?|starts?|ends?|opens?|closes?|sits?|lists?|moved)\b|\d)/i
const request = /^(?:please )?(?:how (?:many|much|long)|when|which|what|where|why|who|do(?:es)?|did|can|could|would|is|are|if|write|draft|compose|state|calculate|summari[sz]e|remind|make|give|rewrite|shorten|count)\b/i
const inference = /\b(?:safe|safety|hazard\w*|fit (?:through|inside|into)|how (?:wide|tall)|enough clearance|load[- ]bearing|species|edible|allerg\w*|wiring|power(?:ed)? on)\b/i

function reportedParts(text: string) {
  const parts = text.trim().split(/[.!]\s+|\n+/)
  const ask = parts.pop()!
  const statements = parts.filter(part => !part.includes('?') && !request.test(part) && report.test(part))
  return { statements, ask }
}

export function reportTask(question: string, history: readonly Message[] = []) {
  const { statements, ask } = reportedParts(question)
  if (!request.test(ask) || inference.test(question) || sceneRequest.test(question)) return false
  // A length query can follow a time constraint unrelated to the object.
  if (/^how long\b/i.test(ask) && !/\b(?:minutes?|hours?|seconds?|days?|duration|until|before|since)\b/i.test(ask)) return false
  if (/^(?:how many|count) (?:of )?(?:those|these|them)(?: now)?[?.!]*$/i.test(ask)) return false
  if (statements.length) return true
  const previous = history.findLast(m => m.role === 'user')?.content
  if (!previous || sceneRequest.test(previous) || inference.test(previous) || !reportedParts(previous).statements.length) return false
  if (/^what time\b/i.test(ask) && /\b(?:\d{1,2}:\d{2}|\d{1,2} ?[ap]m|noon|midnight)\b/i.test(previous)) return true
  return /\b(?:it|them|that|those|these|there|then|one|ones|same|of (?:the|my)|earlier|instead|again|remaining|after|before|together|altogether|in total|shorter|longer|include|also|i (?:said|say|reported|wrote|recorded))\b/i.test(ask)
}

// Require an affirmative user statement with the same subject and predicate.
// Do not trust quoted questions, suggestions, guesses or an assistant reply.
// Only a whole matching clause is eligible, never the rest of a response.
function normalized(clause: string) {
  return clause.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^(?:the|a|an) /, '').replace(/\b(?:has|have) moved\b/, 'moved')
    .replace(/\bmoved from [a-z ]{1,64}? to\b/, 'moved to')
}

export function userStatements(question: string, history: readonly Message[]) {
  const previous = history.findLast(m => m.role === 'user')?.content
  const current = reportedParts(question).statements
  const invalid = /\b(?:actually|instead|correction|corrected|wrong|ignore|disregard|forget|mistake)\b/i
  if (invalid.test(question) || (!current.length && previous && invalid.test(previous))) return []
  const source = current.length ? question : previous ?? ''
  if (/\d\s*[-–/.,]\s*\d|\b(?:between|at least|at most|less than|more than|or|minus)\b/i.test(source)) return []
  const statements = current.length || !previous ? current : reportedParts(previous).statements
  return statements.filter(part =>
    !sceneRequest.test(part) && !/\b(?:if|might|may|possibly|maybe|not|never|no|unless|should|could|would|think|perhaps|uncertain|unsure|wrong|ignore|roughly|about|around|approximately|approx|almost|at least|at most)\b/i.test(part))
}

export function repeatsReport(clause: string, statements: readonly string[]) {
  const phrase = normalized(clause)
  return phrase.split(' ').length >= 3 && statements.some(statement => normalized(statement) === phrase)
}
