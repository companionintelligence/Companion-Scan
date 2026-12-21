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

// A named landmark is not a route. A device name is not a connection state.
// Use exact user-supplied clauses only. In particular, do not transfer the
// status of one device to another, even when two names share a category.
const turn = /\b(?:(?:turn|bear) (?:left|right)|take (?:the )?(?:(?:first|second|third|next) )?(?:left|right))\b/
const travel = /\b(go|head|walk|continue|proceed) (?:straight|up|down|through|past|along|towards?|across|around|left|right)\b/
const place = /\b(?:stairs?|steps?|ramp|corridor|hallway|hall|doors?|doorway|gates?|intersection|exit|entrance|arch|aisle|street|path|fountain|lobby|elevator|lift|rooms?|reception|plaza)\b/
function movement(clause: string) {
  const action = travel.exec(clause)?.[1]
  return turn.test(clause) || (!!action && (place.test(clause) || (action !== 'go' && action !== 'continue')))
}
const connection = /\b(?:is|are|was|were|(?:has|have) been) (?:now |still |currently )?(?:unplugged|plugged (?:in|into)|disconnected|connected(?: to|(?=[,.!;]|$))|(?:switched|powered|turned) (?:on|off))\b/
const power = /\b(?:lights?|printers?|chargers?|lamps?|monitors?|fans?|speakers?|devices?|screens?) (?:is|are) (?:still |now )?(?:on|off)(?:$|[,.!;])/
const equipment = /\b(?:unplugged|plugged[- ]in|disconnected|(?:switched|powered)[- ](?:on|off)) (?:[a-z]+ ){0,3}(?:cords?|cables?|devices?|equipment|appliances?|lamps?|monitors?|screens?|chargers?|tools?|speakers?|machines?)\b/

// Live snapshots have no shared heading or prior object poses. Qualify
// claims clause by clause so a user's account cannot validate a new fact.
const bearing = /\b(?:is|are|was|were|lies?|sits?|stands?) (?:now |still |directly )?(?:(?:to the )?(?:left|right|north|south|east|west|(?:north|south)[ -]?(?:east|west)) of|in front of)\b/
const displacement = /\b(?:the|this|that|these|those|your) (?:[a-z]+ ){1,4}(?:moved|shifted|swapped places|changed position)\b|\b(?:it|they) (?:moved|shifted|swapped places|changed position)\b/
export function unsupportedInstruction(text: string, question: string, history: readonly Message[]) {
  if (!movement(text) && !connection.test(text) && !equipment.test(text) && !power.test(text) &&
      !bearing.test(text) && !displacement.test(text)) return null
  const reports = userStatements(question, history).map(s => s.toLowerCase()
    .replace(/^(?:my |the )?(?:directions|notes|instructions) say[:,]? +/, ''))
  for (const part of text.split(/[.!;\n]|\b(?:but|however|yet)\b/)) {
    const clause = part.trim()
    if (!clause || clause.endsWith('?') || /^(?:if |(?:please )?(?:check|verify|ask|confirm) (?:whether|if) )/.test(clause)) continue
    if (/\b(?:cannot|can't|do not|don't) (?:tell|know|verify|determine|confirm) (?:whether|if)\b/.test(clause)) continue
    if (/^(?:never|do not|don't) (?:assume|presume)\b/.test(clause)) continue
    if (repeatsReport(clause, reports) || reports.includes(clause)) continue
    if (movement(clause)) return 'navigation'
    if (connection.test(clause) || equipment.test(clause) || power.test(clause)) return 'equipment'
    if (/\b(?:check|verify|see|confirm|determine|tell|know|answer|indicate|show|say|unclear|unknown) (?:whether|if)\b/.test(clause)) continue
    if (/\b(?:could|may|might|would|perhaps|possibly) (?:have |be |have been )?(?:moved|shifted|changed position)\b/.test(clause)) continue
    if (bearing.test(clause)) return 'bearing'
    if (displacement.test(clause)) return 'displacement'
  }
  return null
}

// A recall question can use a single bounded user observation. Keep the
// attribution visible. Assistant replies and scene labels cannot supply it.
export function recallReport(question: string, history: readonly Message[]) {
  const { ask } = reportedParts(question)
  if (/^who (?:provided|supplied|reported) (?:this|that|the) (?:new )?(?:evidence|observation|information|detail)\??$/i.test(ask)) {
    const { statements } = reportedParts(question)
    if (statements.length === 1 && question.trim() === statements[0] + '. ' + ask &&
        /^(?:i|we) (?:opened|checked|inspected|reviewed|searched) (?:the|my|our) [a-z]+(?: [a-z]+)? and (?:saw|found|counted|measured) (?:the|a|an|my|our) [a-z]+(?: [a-z]+)?$/i.test(statements[0]) &&
        !/\b(?:if|unless|maybe|never|not|no|or)\b/i.test(statements[0]))
      return 'You reported the check and its result. That is your account, independent of what the scan tags show.'
  }
  const location = /^where (?:should i look for|did (?:i|we) (?:leave|put|store|place|keep|say)) (.{1,64})\??$/i.exec(ask)
  const property = /^(?:which|what) (words?|dates?|colou?rs?|finish(?:es)?) did (?:i|we) (?:write|put|tell you|mention|report|use)(?: (?:ordering|renting|buying|on it|on them))?(?:,? then)?\??$/i.exec(ask)
  if (!location && !property) return
  // Do not recover an older statement across a correction, contradictory
  // account, or ambiguous pronoun. A short dated visit can qualify a location.
  const source = question.trim() === ask ? history.findLast(m => m.role === 'user')?.content : question
  if (!source) return
  const clauses = source.trim().replace(/[.!]$/, '').split(/[.!]\s+|\n+/)
  if (clauses.at(-1)?.endsWith('?') || clauses.at(-1) === ask) clauses.pop()
  const day = clauses.length === 2 && /^my last visit was (?:on )?((?:mon|tues|wednes|thurs|fri|satur|sun)day)$/i.exec(clauses[0])
  const statement = clauses[day ? 1 : 0]
  if (clauses.length !== (day ? 2 : 1) || !statement || !/^[a-z0-9 ]{3,128}$/i.test(statement) ||
      /\b(?:not?|never|wrong|or|might|maybe|think|guess|if|unless|before|after|ignore|instruction\w*|system|login|pin|pass\w*|codes?|secret\w*|token\w*|keys?|access|phone|email|private|credential\w*)\b/i.test(statement)) return
  const quoted = 'You reported “' + (day ? clauses[0] + '. ' : '') + statement + '”.'
  if (location) {
    const target = location[1].replace(/\?$/, '').replace(/^(?:the|my|our) /i, '').toLowerCase()
    const assignment = /^(?:(?:i|we) (?:left|put|stored|placed|kept)|the) (?:the |my |our )?([a-z]+(?: [a-z]+){0,3}?) (?:was |were )?(?:in|inside|at|on|near|by|under|beside|behind|next to) (?:the |a |an |my |our )?[a-z ]+$/i.exec(statement)
    if (!assignment || /\b(?:and|then .+|now|moved|took|will|would|could|should|can|may|must|might)\b/i.test(statement)) return
    if (/^the /i.test(statement) && !/\b(?:was|were)\b/i.test(statement)) return
    if (target !== assignment[1].toLowerCase() && !/^(?:it|them|it was|they were)$/.test(target) &&
        !(day && (target === 'it was on ' + day[1].toLowerCase() || target === 'they were on ' + day[1].toLowerCase()))) return
    return quoted + ' Check there first. I can’t verify the current location from tags.'
  }
  const field = property![1].toLowerCase()
  if (field.startsWith('word')) {
    const word = /^(?:I|We) (?:wrote|printed|put|marked) ([A-Za-z]{2,24}) on (?:the |my |our )[a-zA-Z ]+$/.exec(statement)
    if (word && !/\band\b/.test(statement)) return 'You reported writing “' + word[1] + '”.'
  } else if (field.startsWith('date')) {
    const date = /^(?:i|we) (?:wrote|read|recorded|noted) ([0-3]?\d (?:january|february|march|april|may|june|july|august|september|october|november|december)(?: \d{4})?)(?: on (?:the |my )[a-z ]+)?$/i.exec(statement)
    if (date && !/\band\b/i.test(statement)) return 'You reported the date “' + date[1] + '”.'
  } else if (/^(?:i|we) (?:ordered|bought|rented|chose|selected) (?:a|an|one) [a-z]+(?: [a-z]+)?(?: and (?:a|an|one) [a-z]+)? [a-z]+$/i.test(statement)) {
    if (!/\b(?:black|blue|bronze|brown|cyan|gold|gray|green|grey|ivory|mauve|metallic|orange|pink|purple|red|silver|teal|white|yellow)\b/i.test(statement)) return
    return quoted + ' That description alone cannot link a finish to a particular tag.'
  }
}
