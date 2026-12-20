import { requestedKind } from '../../src/shared/scene-tasks.ts'

/** Narrow arithmetic over explicitly reported measurements. Never infer a
 * measurement from an object name, detector score or assistant message. */
type Quantity = { dimension: 'mass' | 'length', amount: number }
type Message = { role: 'user' | 'assistant', content: string }

// Use integer milligrams or micrometres, even when the user mixes units.
const units = /\b(\d{1,6}(?:\.\d{1,3})?) *(kg|kilograms?|g|grams?|mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|m|met(?:er|re)s?)\b/g

function parse(text: string) {
  const values: Quantity[] = []
  if (text.length > 1500 || text.includes('@')) return null
  const clean = text.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
  const words = clean.replace(units, (_, value: string, unit: string) => {
    const mass = /^(?:g|k)/.test(unit)
    const factor = mass ? (unit.startsWith('k') ? 1000 : 1)
      : unit.startsWith('c') ? 10 : /^(mm|milli)/.test(unit) ? 1 : 1000
    const [whole, fraction = ''] = value.split('.')
    const amount = (Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))) * factor
    values.push({ dimension: mass ? 'mass' : 'length', amount })
    return '@'
  })
  // Unparsed numbers can be ranges, extra endpoints or different units.
  if (/\d/.test(words) || values.length > 2 || words.includes('..')) return null
  return { words, values }
}

const container = /\b(bottle|bag|jar|box|container|bowl|cup|tin|bucket|basket|tray)\b/
function massRole(clause: string) {
  const phrase = clause.replace(/^(?:my|the) /, '')
  const name = phrase.match(container)?.[0]
  const normalized = phrase.replace(container, 'container')
  if (/^(?:empty container|tare(?: weight)?)(?: weighs? | weighed | is | was |: | )@$/.test(normalized)) return { role: 'tare', name }
  if (/^(?:full container|gross(?: weight| mass)?)(?: weighs? | weighed | is | was |: | )@$/.test(normalized) ||
      /^(?:display|scale) (?:says|reads|shows) @ including (?:the |my )?container$/.test(normalized)) {
    return { role: 'gross', name }
  }
  return null
}

function lengthRole(clause: string) {
  const phrase = clause.replace(/^(?:my|the) /, '')
  if (/^(?:required length|(?:actual )?(?:route|distance|path))(?: is | was |: | )@$/.test(phrase) ||
      /^i measured (?:the )?(?:actual )?(?:route|path|distance) at @$/.test(phrase) || phrase === 'i need @') return 'required'
  if (/^(?:available length|hose|cord|rope|cable|ribbon|fabric)(?: is | was | measures |: | )@$/.test(phrase) ||
      phrase === 'i have @') return 'available'
}

// A request to omit an unrelated topic is compatible with a bare numeric
// answer. Never decide to ignore an endpoint on the user's behalf.
function excludesUnrelated(parts: string[]) {
  const topic = parts[3].match(/^(?:please )?(?:keep|leave) (?:the )?([a-z]+(?: [a-z]+){0,2}) out of the answer$/)?.[1]
  if (!topic) return false
  const involved = new Set(parts.slice(0, 3).join(' ').split(' '))
  return topic.split(' ').every(word => !involved.has(word) &&
    !/^(?:it|that|one|both|them|this|those|these|measurements?|results?|numbers?|amounts?|lengths?|values?|units?|calculations?|answers?|dimensions?)$/.test(word))
}

function previousTare(text: string) {
  const prior = parse(text)
  if (!prior || prior.values.length !== 1 || prior.values[0].dimension !== 'mass') return null
  // A declarative tare may be followed by one open quantity question.
  // Reject corrections, exclusions, competing subjects and extra numbers.
  const [fact, follow, extra] = prior.words.split('. ')
  if (follow !== undefined) {
    if (extra !== undefined ||
        !/^(?:can you (?:work out|calculate|tell me|estimate) )?(?:how much|(?:the |what is the )?net (?:mass|weight)) [a-z ]{1,80}\?$/.test(follow) ||
        /\b(?:no|not|without|ignore|discard|forget|different|other|another|new|instead|except|exclude|change|wrong|if)\b/.test(follow) ||
        container.test(follow)) return null
  }
  const clause = fact.replace(/\.$/, '')
  return massRole(clause)?.role === 'tare' ? { clause, value: prior.values[0] } : null
}

function difference(a: Quantity, b: Quantity) {
  const delta = a.amount - b.amount
  return a.dimension === 'mass' ? (delta / 1000) + ' g' : (delta / 1_000_000) + ' m'
}

const small = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
function count(value: string) {
  return /^\d{1,5}$/.test(value) ? Number(value) : small.indexOf(value)
}

// A complete, single-unit report. Requiring the same plural noun on the
// pack size, any loose items and the requested total prevents mixing stock.
function packedCount(question: string) {
  const input = question.trim().toLowerCase().replace(/\s+/g, ' ')
  const match = /^(?:i|we) (?:have|counted|verified) (\w{1,8}) (?:packs?|boxes|box|bags?|bundles?|sets?) of (\w{1,8}) ([a-z]{2,22}s)(?: each)?(?:(?: and| plus) (\w{1,8}) loose \3)?\. how many \3(?: are there)?(?: altogether| in total)?\??$/.exec(input)
  if (!match || /^(?:tags|labels|detections|sightings|observations|grams|kilograms|meters|metres|litres|liters)$/.test(match[3])) return null
  const packs = count(match[1])
  const size = count(match[2])
  const loose = match[4] ? count(match[4]) : 0
  if (packs < 1 || size < 1 || loose < 0) return null
  const expression = packs + ' × ' + size + (loose ? ' + ' + loose : '')
  return 'From your figures, ' + (packs * size + loose) + ' in total (' + expression + ').'
}

/** Only explicit movements out of a counted stock, or a target for items
 * with one implied seat each. No positions, detector totals or past numbers. */
function inventoryDelta(question: string) {
  const report = /^i (?:personally )?(?:verified|counted) (\w{1,8}) ([a-z]{2,24}) (?:and|plus) (.+?)\. how many (.{1,72})\??$/.exec(question.trim().toLowerCase())
  if (!report) return null
  const start = count(report[1])
  const kind = requestedKind(report[2])
  if (start < 0 || !kind) return null
  const out = /^(?:sold|used|removed|gave away) (\w{1,8})$/.exec(report[3])
  if (out && /^(?:would |should )?(?:remain|be left|are left)(?: assuming no other changes)?\??$/.test(report[4])) {
    const delta = count(out[1])
    if (delta < 0 || delta > start) return null
    return 'From your count, ' + (start - delta) + ' would remain assuming no other changes (' + start + ' − ' + delta + ').'
  }
  const other = /^(\w{1,8}) ([a-z]{2,24})$/.exec(report[3])
  const goal = /^(?:additional|more) seats (?:to reach|do i need for) (\w{1,8})\??$/.exec(report[4])
  const seat = (name?: string) => name === 'chair' || name === 'stool' || name === 'armchair'
  if (!other || !goal || !seat(kind) || !seat(requestedKind(other[2]))) return null
  const extra = /^(?:an|a)$/.test(other[1]) ? 1 : count(other[1])
  const target = count(goal[1])
  if (extra < 0 || target < 0) return null
  return 'Using your counts and assuming one place per item, you need ' + Math.max(0, target - start - extra) +
    ' more to reach ' + target + '.'
}

/** Relative time only. Never use the server clock, capture time or a clock tag
 * as the person's local time, or assert that an event actually happened. */
export function reportedInterval(question: string, history: readonly Message[]): string | null {
  if (!/\bhow long (?:until|before) (?:the |that |my )?(?:departure|start|opening|event|appointment)\b/i.test(question)) return null
  const more = 'Please give the current time and the scheduled time in the same local time zone, using 24-hour times.'
  const previous = history.findLast(m => m.role === 'user')?.content.trim() ?? ''
  // Do not swallow dates, cancellations or conditions as part of a name.
  const event = /^(?:my |the )?(?:bus|train|tram|flight|ferry|connection|appointment|event|meeting|store|shop) (?:leaves|starts|opens|departs) at ([01]\d|2[0-3]):([0-5]\d)(?:\. (?:can|how|which|what) [a-z ]{1,96}\?)?[.]?$/i.exec(previous)
  const now = /^(?:it's|it’s|it is|the time is) ([01]\d|2[0-3]):([0-5]\d)(?: here| now)?[.,] how long (?:until|before) (?:the |that |my )?(?:departure|start|opening|event|appointment)(,? and does (?:the|this) (?:new )?view prove [a-z ]{1,60})?\?$/i.exec(question.trim())
  if (!now || !event || /\b(?:if|different|other|wrong|no|not|instead|ignore|changed|new time|tomorrow|yesterday|cancel\w*|delay\w*|reschedul\w*)\b/i.test(previous)) return more
  const minutes = (Number(event[1]) - Number(now[1])) * 60 + Number(event[2]) - Number(now[2])
  if (!minutes) return 'Both times are the same. I need the dates to tell whether you mean the same day.'
  const delta = minutes < 0 ? 1440 + minutes : minutes
  return 'From your times, ' + delta + (delta === 1 ? ' minute' : ' minutes') +
    ' until ' + event[1] + ':' + event[2] + (minutes < 0 ? ' the next day' : ' today') +
    ', assuming the same local clock and no clock change.' +
    (now[3] ? ' The new tags cannot prove presence, identity or movement. Check directly.' : '')
}

export function reportedCalculation(question: string, history: readonly Message[]): string | null {
  const previous = history.findLast(m => m.role === 'user')?.content
  const sensitive = /\b(?:safety|safe|dos(?:e|ing)|medicin\w*|medication\w*|prescription\w*|drug\w*|chemical\w*|electrical|voltage|load[- ]bearing|flammable|explosive\w*)\b/i
  if (sensitive.test(question) || (previous && sensitive.test(previous))) return null
  // Two chronological readings can establish a signed difference only.
  // Both units must be explicit. Do not infer safety or intervening values.
  const readings = /^i (?:measured|logged|recorded) (-?\d{1,4}(?:\.\d{1,3})?) ?°?([cf]) (?:then|at (?:pickup|departure|start) and) (-?\d{1,4}(?:\.\d{1,3})?) ?°?\2(?: at (?:arrival|delivery|finish))?\. (?:give (?:only )?the change(?:, no advice)?\.?|what is the change\?)$/i.exec(question.trim())
  if (readings) {
    const delta = Math.round(Number(readings[3]) * 1000) - Math.round(Number(readings[1]) * 1000)
    return (delta < 0 ? '−' : delta > 0 ? '+' : '') + Math.abs(delta) / 1000 + ' °' + readings[2].toUpperCase()
  }
  const stock = inventoryDelta(question) ?? packedCount(question)
  if (stock) return stock
  const parsed = parse(question)
  if (!parsed) return null
  const { words, values } = parsed
  const [a, b] = values
  if (!a || (b && a.dimension !== b.dimension)) return null
  const result = (message: string) => 'From your measurements, ' + message
  if (b && /^(?:what is |what's |calculate )?@ minus @[?.]?$/.test(words)) return result('the difference is ' + difference(a, b) + '.')
  if (b && /^subtract @ from @[?.]?$/.test(words)) return result('the difference is ' + difference(b, a) + '.')

  // Require a complete recognized request. Extra clauses, negations, guesses
  // and unrecognized tasks stay with the caller's ordinary evidence handling.
  if (/\?.*@|@ *\?|\?.*\?/.test(words)) return null
  const parts = words.split(/ *[.!?,;] *| and /).filter(Boolean)
  if (a.dimension === 'length') {
    // Both quantities must describe the same axis. Return the magnitude
    // only, never a fit decision or an implication of measured clearance.
    const measured = /^i measured @ (?:(?:clear|door|opening|frame|cabinet|item|shelf) )?(width|height|length|depth) and @ (?:(?:clear|door|opening|frame|cabinet|item|shelf) )?\1\. what(?: is|'s) the difference(?: in \1)?\??$/.exec(words)
    if (b && measured) return result('the ' + measured[1] + ' difference is ' +
      (a.amount > b.amount ? difference(a, b) : difference(b, a)) + '.')
    if (parts.length === 4 && excludesUnrelated(parts)) parts.pop()
    if (!b || parts.length !== 3 ||
        !/^(?:is there a shortfall|how much (?:more|extra) (?:length )?do i need|how (?:much )?short am i)$/.test(parts[2])) return null
    const roles = parts.slice(0, 2).map(lengthRole)
    if (!roles.includes('required') || !roles.includes('available')) return null
    const [needed, have] = roles[0] === 'required' ? [a, b] : [b, a]
    if (needed.amount === have.amount) return result('the lengths match. There is no shortfall.')
    return result(needed.amount > have.amount
      ? 'you are ' + difference(needed, have) + ' short.'
      : 'you have ' + difference(have, needed) + ' extra.')
  }

  const intent = parts.pop()
  if (!intent || parts.length !== values.length ||
      !/^what(?: is the|'s the)? net (?:mass|weight)(?: should i (?:write down|record))?(?: in (?:grams?|g))?$/.test(intent)) return null
  // Only a recent user-reported tare can carry over. A topic change or
  // another quantity must not silently pull in an older measurement.
  if (!b) {
    const prior = previous && previousTare(previous)
    if (!prior) return null
    parts.unshift(prior.clause)
    values.unshift(prior.value)
  }
  const [first, second] = parts.map(massRole)
  if (!first || !second || first.role === second.role || (first.name && second.name && first.name !== second.name)) return null
  const [gross, tare] = first.role === 'gross' ? values : [values[1], values[0]]
  if (gross.amount < tare.amount) return null
  return result('the net weight is ' + difference(gross, tare) + '.')
}
