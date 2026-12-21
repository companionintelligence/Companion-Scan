import { requestedKind } from '../../src/shared/scene-tasks.ts'

/** Narrow arithmetic over explicitly reported measurements. Never infer a
 * measurement from an object name, detector score or assistant message. */
type Quantity = { dimension: 'mass' | 'length', amount: number }
type Message = { role: 'user' | 'assistant', content: string }

// Use integer milligrams or micrometres, even when the user mixes units.
const units = /\b(\d{1,6}(?:\.\d{1,3})?) *(kg|kilograms?|g|grams?|mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|m|met(?:er|re)s?)\b/g

function parse(text: string, limit = 2) {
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
  if (/\d/.test(words) || values.length > limit || words.includes('..')) return null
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

// Sum only a complete additive list. A size written as width by height,
// a range or a conversion request has different semantics and must defer.
function measuredParts(text: string): Quantity[] | null {
  // A declared list size is a cross-check, never a term to add. Normalize
  // just that slot so parse() still rejects every stray number elsewhere.
  const list = text.replace(/^(\s*(?:i|we) (?:measured|weighed|recorded) )([2-6]) (?=[a-z])/i,
    (_, start: string, n: string) => start + small[Number(n)] + ' ')
  const parsed = parse(list, 6)
  if (!parsed || parsed.values.length < 2) return null
  const { words, values } = parsed
  const sum = /^(?:i|we) (?:measured|weighed|recorded) (?:([a-z]+) (lengths|pieces|segments|portions|weights|masses)(?: of [a-z]{2,24})?[:,] )?@(?:, (?:and )?@| (?:and|plus) @){1,5}\. what(?: is|'s) (?:the|their) (?:total|combined) (length|mass|weight)(?: before (?:cutting|trimming))?\??$/.exec(words)
  if (!sum) return null
  const [, declared, kind, unit] = sum
  const dimension = unit === 'length' ? 'length' : 'mass'
  if (declared && count(declared) !== values.length) return null
  if (kind && kind !== 'pieces' && (dimension === 'length') !== /^(lengths|segments)$/.test(kind)) return null
  if (values.some(v => v.dimension !== dimension)) return null
  return values
}

function totalOf(values: Quantity[]): Quantity {
  return { dimension: values[0].dimension, amount: values.reduce((n, v) => n + v.amount, 0) }
}

function additiveMeasurement(question: string, previous?: string) {
  const parts = measuredParts(question)
  if (parts) {
    const total = totalOf(parts)
    return 'From your measurements, the total is ' + difference(total, { ...total, amount: 0 }) + '.'
  }
  if (!previous) return null
  const current = parse(question)
  if (!current) return null
  const omit = /^if (?:i|we) (?:discard|remove|omit) the (shortest|longest|lightest|heaviest) (?:piece|part|segment|portion), (what total is left|how much (length|mass|weight) is left)\??$/.exec(current.words)
  if (!omit && !/^i have @ available\. how much (?:is left|remains)\??$/.test(current.words)) return null
  const prior = measuredParts(previous)
  if (!prior) return null
  const required = totalOf(prior)
  if (omit) {
    const length = required.dimension === 'length'
    if (length !== /^(shortest|longest)$/.test(omit[1]) || (omit[3] && length !== (omit[3] === 'length'))) return null
    const select = /^(shortest|lightest)$/.test(omit[1]) ? Math.min : Math.max
    const amount = select(...prior.map(v => v.amount))
    return 'From your measurements, removing one ' + omit[1] + ' piece leaves ' +
      difference(required, { ...required, amount }) + '.'
  }
  const available = current.values[0]
  if (required.dimension !== available.dimension) return null
  return 'Using your reported total, you have ' + (available.amount >= required.amount
    ? difference(available, required) + ' left.' : 'a shortfall of ' + difference(required, available) + '.')
}

// Keep one stock item and a bounded sequence of signed changes together.
// A correction must refer to a single operation in the last user report.
function countedStock(question: string, previous?: string) {
  const correction = /^correction[, :] +i ([a-z]+) (\w{1,8}) instead\. how many (?:are left|remain)\??$/.exec(question)
  const source = correction ? previous?.trim().toLowerCase() : question
  if (!source) return null
  const report = /^(?:i|we) (?:have|counted|verified) (\w{1,8}) (?:(wooden|wood|metal|plastic|steel|paper|glass|cardboard|aluminum|aluminium|ceramic|fabric) )?([a-z]{2,22}s)\. (?:i|we) ([a-z0-9, ]{3,160})\. how many (?:([a-z]{2,22}s) )?(?:are left|remain)\??$/.exec(source)
  if (!report) return null
  const [, initial, material, subject, movements, requested] = report
  if (!countable(subject) || (requested && requested !== subject)) return null
  const moves = movements.split(/, (?:then )?| (?:and|then) /)
  if (moves.length > 5) return null
  let amount = count(initial)
  if (amount < 0) return null
  let changed = false
  let expression = String(amount)
  for (const move of moves) {
    const step = /^(added|received|bought|sold|used|removed) (\w{1,8})$/.exec(move)
    if (!step) return null
    const edit = correction && step[1] === correction[1]
    if (edit && changed) return null
    if (edit) changed = true
    const n = count(edit ? correction[2] : step[2])
    if (n < 0 || count(step[2]) < 0) return null
    const incoming = ['added', 'received', 'bought'].includes(step[1])
    amount += incoming ? n : -n
    if (amount < 0) return null
    expression += (incoming ? ' + ' : ' − ') + n
  }
  if (correction && !changed) return null
  const scope = material ? ' for ' + material + ' ' + subject : ''
  return 'From your figures, ' + amount + ' in total' + scope + ' (' + expression + '), assuming no other changes.'
}

function countable(noun: string) {
  return !/^(?:tags|labels|detections|sightings|observations|grams|kilograms|meters|metres|litres|liters)$/.test(noun)
}

// A batch allocated to several people. Every subtraction must be a loan
// from this same batch. A later return requires its own location evidence.
function loanBalance(question: string, previous?: string) {
  const back = /^([a-z]{2,24}) returned (\w{1,8}) to (?:the|my|our) ([a-z]+)\. how many does each person still have,? and what is (?:the|my|our) new ([a-z]+) count\??$/.exec(question.toLowerCase())
  const original = back ? previous?.trim() : question
  const input = original?.toLowerCase()
  if (!input || !original) return null
  const [stock, loans, ask, extra] = input.split('. ')
  if (!ask || extra !== undefined) return null
  const initial = /^(?:i|we) (?:put|packed) (\w{1,8}) ([a-z]{2,24}s) in the (?:(?:large|small|red|blue|green|yellow|white|black) )?(box|basket|crate|drawer|bin|bag|tote|case)$/.exec(stock)
  const target = /^(?:from (?:this|that) account,? )?how many (?:([a-z]+) )?(?:(?:should )?remain|are left) (?:inside|in (?:the|my|our) ([a-z]+))\??$/.exec(ask)
  if (!initial || !target || !countable(initial[2])) return null
  if (target[2] && target[2] !== initial[3] || target[1] && target[1] !== initial[2]) return null
  const action = /^(?:i|we) (?:loaned|lent) (\w{1,8}) from (?:it|the ([a-z]+)) (to .+)$/.exec(loans)
  const named = /^(?:i|we) (?:loaned|lent) (.+) from (?:the|that) ([a-z]+)$/i.exec(original.split('. ')[1])
  if (!action && !named) return null
  const source = action ? action[2] : named![2].toLowerCase()
  if (source && source !== initial[3]) return null
  // In the name-first form, a bare word before a number can be a
  // qualifier. Require an explicit name on each recipient in the source.
  const parts = (action ? action[1] + ' ' + action[3] : named![1]).split(/, (?:and )?| and /)
  if (parts.length > 6) return null
  const recipients = new Map<string, number>()
  let remaining = count(initial[1])
  let expression = String(remaining)
  for (const part of parts) {
    const item = action ? /^(\w{1,8}) to ([a-z]{2,24})$/.exec(part) : /^([A-Z][a-z]{1,23}) (\w{1,8})$/.exec(part)
    if (!item) return null
    const person = item[action ? 2 : 1].toLowerCase()
    if (recipients.has(person) || count(person) >= 0 || /^(?:each|everyone|all|them|both|another|about|plus|minus|above|below|over|around|roughly|approximately|nearly|almost|under|maybe|possibly|upwards|more|less|only|some)$/.test(person)) return null
    const out = count(item[action ? 1 : 2].toLowerCase())
    recipients.set(person, out)
    if (out < 0 || out > remaining) return null
    remaining -= out
    expression += ' − ' + out
  }
  if (back) {
    const lent = recipients.get(back[1])
    const returned = count(back[2])
    if (back[3] !== initial[3] || back[4] !== initial[3] || lent === undefined || returned < 0 || returned > lent) return null
    recipients.set(back[1], lent - returned)
    const balances = Array.from(recipients, ([name, n]) => name[0].toUpperCase() + name.slice(1) + ' ' + n)
    return 'From your figures, still on loan — ' + balances.join(', ') + '. That leaves ' +
      (remaining + returned) + ' of those ' + initial[2] + ' in the ' + initial[3] + ', assuming no other changes.'
  }
  return 'From your figures, ' + remaining + ' of those ' + initial[2] + ' remain in the ' + initial[3] +
    ' (' + expression + '), assuming nothing else changed.'
}

// A return reverses part of a reported withdrawal, unlike an unrelated
// delivery. Require the same container, the same subject and a bounded
// subset. Keep the answer scoped to the reported batch, even if other
// items might already be in the container.
function returnedStock(question: string, previous?: string) {
  const correction = /^correction[, :] +(?:only )?(\w{1,8}) went back, not (\w{1,8})\. what is the revised (?:count|number|total)\??$/.exec(question)
  const input = correction ? previous?.trim().toLowerCase() : question
  if (!input) return null
  const [start, change, ask, extra] = input.replace(/\. (?:nothing else happened|no other changes)\. /, '. ').split('. ')
  if (!ask || extra !== undefined) return null
  const stock = /^(?:i|we) (?:counted|verified|put|have) (\w{1,8}) (?:(?:plastic|wooden|metal|paper|empty|full|name) )?([a-z]{2,22}s) in (?:the )?(?:(?:recycling|supply|parts|tool|main) )?(bin|storage|basket|crate|drawer|box|bag)$/.exec(start)
  const action = /^(?:i|we) (?:later )?(?:removed|handed out|took out|lent) (\w{1,8}) and (?:put|received|got) (\w{1,8}) (?:of those |of them )?back$/.exec(change)
  const target = /^how many (?:of those )?([a-z]{2,22}s) (?:are|do i have) in (?:the )?(bin|storage|basket|crate|drawer|box|bag)(?: now)?\??$/.exec(ask)
  if (!stock || !action || !target || !countable(stock[2]) || stock[2] !== target[1] || stock[3] !== target[2]) return null
  const initial = count(stock[1]), removed = count(action[1]), back = count(action[2])
  const returned = correction ? count(correction[1]) : back
  if (correction && count(correction[2]) !== back) return null
  if (removed < 0 || removed > initial || back < 0 || back > removed || returned < 0 || returned > removed) return null
  return 'From your figures, ' + (initial - removed + returned) + ' of those ' + stock[2] + ' remain (' +
    initial + ' − ' + removed + ' + ' + returned + '), assuming the returns went back into the same container and nothing else changed.'
}

// Count a closed shipment, optionally accounting for a loan and a
// subsequent return. A follow-up needs the original user report.
function packedCount(question: string, previous?: string) {
  const returned = /^(\w{1,8}) of the (?:loaned|borrowed) ([a-z]{2,22}s) (?:just )?came back\. how many (?:are here now|remain|are left)\??$/.exec(question)
  const input = returned ? previous?.trim().toLowerCase() : question
  if (!input) return null
  const parts = input.replace(/\s+/g, ' ').split('. ')
  if (parts.length < 2 || parts.length > 3) return null
  const match = /^(?:i|we) (?:have|counted|verified|unpacked) (\w{1,8}) (?:packs?|boxes|box|bags?|bundles?|sets?) of (\w{1,8}) ([a-z]{2,22}s)(?: each)?(?:(?: and| plus) (\w{1,8}) loose \3)?$/.exec(parts[0])
  if (!match || !countable(match[3])) return null
  const packs = count(match[1])
  const size = count(match[2])
  const loose = match[4] ? count(match[4]) : 0
  if (packs < 1 || size < 1 || loose < 0) return null
  const amount = packs * size + loose
  const expression = packs + ' × ' + size + (loose ? ' + ' + loose : '')
  const noun = match[3]
  if (parts.length === 2) {
    if (returned) return null
    const ask = /^how many ([a-z]{2,22}s)(?: are there)?(?: altogether| in total)?\??$/.exec(parts[1])
    return ask?.[1] === noun ? 'From your figures, ' + amount + ' in total (' + expression + ').' : null
  }
  const loan = /^(?:i|we) (?:lent|loaned) (\w{1,8}) ([a-z]{2,22}s)(?: to (?:the )?[a-z]+)?$/.exec(parts[1])
  const ask = /^how many ([a-z]{2,22}s) (?:are left|remain)(?: in the room)?(?: from (?:this|that) shipment)?\??$/.exec(parts[2])
  if (!loan || loan[2] !== noun || ask?.[1] !== noun || (returned && returned[2] !== noun)) return null
  const out = count(loan[1]), back = returned ? count(returned[1]) : 0
  if (out < 0 || out > amount || back < 0 || back > out) return null
  return 'From your figures, ' + (amount - out + back) + ' of those ' + noun + ' remain (' +
    expression + ' − ' + out + (returned ? ' + ' + back : '') + '), assuming no other changes.'
}

// Keep a dimension attached to the object and axis in the user's sentence.
// A correction may replace one matching value, never either by word order.
type Span = { name: string, axis: 'width' | 'height' | 'length', value: Quantity }
function namedSpan(clause: string, value: Quantity, inherited?: Span['axis']): Span | null {
  if (value.dimension !== 'length' || !value.amount) return null
  const over = /^my tape (?:reads|says) @ across (?:my|our|the) ([a-z]+(?: [a-z]+)?)$/.exec(clause)
  const item = /^(?:my tape says )?(?:my|our|the|that) ([a-z]+(?: [a-z]+)?) (?:is|measures) @ (wide|across|high|tall|long)$/.exec(clause)
    ?? /^(?:(?:i|we) measured )?(?:my|our|the) ([a-z]+(?: [a-z]+)?) at @(?: (wide|across|high|tall|long))?$/.exec(clause)
  const name = over?.[1] ?? item?.[1]
  if (!name || !requestedKind(name) && !/^(?:alcove|panel|crate|curtain|gap|door|gate|entrance|(?:display |storage |cabinet |door |window )?opening)$/.test(name)) return null
  const word = over ? 'across' : item?.[2]
  const axis = !word ? inherited : word === 'long' ? 'length' : /^(?:high|tall)$/.test(word) ? 'height' : 'width'
  return axis ? { name, axis, value } : null
}

function comparisonPair(source: string) {
  const parsed = parse(source)
  if (!parsed || parsed.values.length !== 2) return null
  const phrases = parsed.words.split('. ')
  const request = phrases.pop()
  const [first, second, extra] = phrases.join(' and ').split(' and ')
  if (!first || !second || extra !== undefined || !request) return null
  const a = namedSpan(first, parsed.values[0]), b = namedSpan(second, parsed.values[1])
  if (!a || !b || a.axis !== b.axis || a.name === b.name) return null
  return { spans: [a,b], request }
}

function compareNamedSpans(question: string, previous?: string) {
  const revised = question.startsWith('correction, ')
  const pair = comparisonPair(revised ? previous ?? '' : question)
  if (!pair) return null
  const { spans } = pair
  const { axis } = spans[0]
  let request = pair.request
  if (revised) {
    // Only revise an earlier comparison. Do not extract old numbers from
    // an unrecognized task, hypothesis or instruction to discard them.
    if (!spanAnswer(spans, request, false)) return null
    const parsed = parse(question.slice('correction, '.length))
    if (!parsed || parsed.values.length !== 1) return null
    const parts = parsed.words.split('. ')
    if (parts.length !== 2) return null
    const changed = namedSpan(parts[0], parsed.values[0], axis)
    if (!changed || changed.axis !== axis) return null
    const candidates = spans.filter(s => s.name === changed.name || s.name.endsWith(' ' + changed.name))
    if (candidates.length !== 1) return null
    candidates[0].value = changed.value
    request = parts[1]
  }
  return spanAnswer(spans, request, revised)
}

function spanAnswer(spans: Span[], request: string, revised: boolean) {
  const [a,b] = spans
  const { axis } = a
  const [longer,shorter] = a.value.amount >= b.value.amount ? [a,b] : [b,a]
  const delta = difference(longer.value,shorter.value)
  const adjective = axis === 'width' ? 'wider' : axis === 'height' ? 'taller' : 'longer'
  const which = /^which (?:one )?is (wider|taller|longer)(?: and by how much)?\??$/.exec(request)
  const named = /^how much (wider|taller|longer) is (?:the|my|our) ([a-z]+(?: [a-z]+)?)\??$/.exec(request)
  if (which || named) {
    if ((which ?? named)![1] !== adjective || named && !spans.some(s => s.name === named[2])) return null
    return 'From your measurements, ' + (a.value.amount === b.value.amount ? 'both are equal in ' + axis :
      'the ' + longer.name + ' is ' + delta + ' ' + adjective + ' than the ' + shorter.name) + '.'
  }
  if (axis === 'length') return null
  const clearance = /^how much (horizontal|vertical|overhead|sideways) clearance is there\??$/.exec(request)
  const space = /^(?:comparing (widths|heights) only, )?how much (width|height|room|space) (is|would be) left( in total)?\??$/.exec(request)
  const enough = revised && /^is it still (wide|tall) enough\??$/.exec(request)
  if (enough) {
    if ((enough[1] === 'wide') !== (axis === 'width')) return null
  } else if (clearance) {
    if (/^(horizontal|sideways)$/.test(clearance[1]) !== (axis === 'width')) return null
  } else if (space) {
    if (space[1] && space[1] !== axis + 's') return null
    if (space[2] !== axis && (!['room','space'].includes(space[2]) || space[3] !== 'is' || space[4])) return null
  } else return null
  const opening = (s: Span) => /(?:^| )(?:door|doorway|opening|gate|gap|entrance)$/.test(s.name)
  if (opening(a) === opening(b)) return null
  return 'From your measurements, ' + delta + (opening(longer) || a.value.amount === b.value.amount ? ' left in ' : ' short in ') +
    axis + ' alone. That cannot establish a fit or turning space.'
}

// Match two orthogonal measurements by name, never by value order. Restrict
// comparison to a stated orientation and one explicit opening or recess.
function envelopeComparison(question: string, previous?: string) {
  const follow = /^(?:which dimension falls short|by how much does the limiting dimension fall short|what (?:is|was) the shortfall)\??$/.test(question)
  const input = follow ? previous : question
  if (!input) return null
  const parsed = parse(input,4)
  if (!parsed || parsed.values.length !== 4 || parsed.values.some(v => v.dimension !== 'length' || !v.amount)) return null
  const [first,second,ask,extra] = parsed.words.split('. ')
  if (!ask || extra !== undefined) return null
  const request = /^(?:with no rotation|without rotat(?:ion|ing)),? (?:is (?:the )?(width|height|depth) enough and is (?:the )?(width|height|depth) enough|are (?:the )?(width|height|depth) and (?:the )?(width|height|depth) (?:sufficient|enough))\??$/.exec(ask)
  const upright = /^does it fit upright through the ([a-z]+(?: [a-z]+)?)(?:,? based on (?:just )?(?:those|these) two dimensions)?\??$/.exec(ask)
  if (!request && !upright) return null
  const axes = request ? request.slice(1).filter(Boolean) : ['width', 'height']
  if (axes[0] === axes[1]) return null
  const axis = (s: string) => s === 'wide' || s === 'across' ? 'width' : s === 'deep' ? 'depth' : 'height'
  const subject = (phrase: string, start: number) => {
    const m = /^(?:my|our|the) ([a-z]+(?: [a-z]+)?) (?:measures|is) @ (wide|across|deep|high|tall) (?:and|by) @ (wide|across|deep|high|tall)$/.exec(phrase)
    if (!m || axis(m[2]) === axis(m[3])) return
    const opening = /^(?:alcove|niche|recess|slot|(?:storage |loading )?bay|(?:door |display |cabinet )?opening|doorway|entrance)$/.test(m[1])
    if (opening && upright && upright[1] !== m[1]) return
    if (!opening && !requestedKind(m[1]) && !/^(?:panel|crate|carton|cart)$/.test(m[1])) return
    return { opening, sizes: new Map([[axis(m[2]),parsed.values[start]],[axis(m[3]),parsed.values[start+1]]]) }
  }
  const a = subject(first,0), b = subject(second,2)
  if (!a || !b || a.opening === b.opening) return null
  const [room,item] = a.opening ? [a,b] : [b,a]
  const parts: string[] = []
  for (const key of axes) {
    const available = room.sizes.get(key), needed = item.sizes.get(key)
    if (!available || !needed) return null
    parts.push(key + (available.amount > needed.amount ? ' has ' + difference(available,needed) + ' spare'
      : available.amount === needed.amount ? ' is equal with no margin' : ' is ' + difference(needed,available) + ' short'))
  }
  return 'From your measurements without rotation, ' + parts.join(' and ') + '. These dimensions alone cannot establish a fit.'
}

// Track two separate stocks. Only the exact group previously removed can
// be restored to a different container. Never withdraw that same group twice.
function pairedBalances(question: string, previous?: string) {
  const move = /^(?:i|we) put (both|all \w{1,8}) from the (first|second) ([a-z]+) into the (first|second) \3\. how many are (?:now )?in each \3\??$/.exec(question)
  const source = move ? previous?.trim().toLowerCase() : question
  if (!source) return null
  const [stock,action,request,extra] = source.split('. ')
  if (!request || extra !== undefined) return null
  const initial = /^(?:two|2) (boxes|crates|bags|cases|baskets|bins|drawers|totes) (?:had|held|contained) (\w{1,8}) ([a-z]{2,24}s) each$/.exec(stock)
  const withdrawals = /^(?:i|we) (?:took|removed) (\w{1,8}) ([a-z]+) from the first and (\w{1,8})(?: \2)? from the second$/.exec(action)
  const ask = /^how many ([a-z]+) (?:remain|are left) (?:in total|in (?:the )?(?:two|both) ([a-z]+) combined)\??$/.exec(request)
  if (!initial || !withdrawals || !ask || !countable(initial[3]) || initial[3] !== withdrawals[2] ||
      initial[3] !== ask[1] || (ask[2] && initial[1] !== ask[2])) return null
  const start = count(initial[2])
  const removed = [count(withdrawals[1]), count(withdrawals[3])]
  if (removed.some(n => n < 0 || n > start)) return null
  const remaining = removed.map(n => start - n)
  if (move) {
    const singular = initial[1] === 'boxes' ? 'box' : initial[1].slice(0,-1)
    if (move[2] === move[4] || move[3] !== singular) return null
    const n = move[1] === 'both' ? 2 : count(move[1].slice(4))
    if (n <= 0 || n !== removed[move[2] === 'first' ? 0 : 1]) return null
    remaining[move[4] === 'first' ? 0 : 1] += n
  }
  return 'From your account, ' + (remaining[0]+remaining[1]) + ' ' + initial[3] + ' remain in total. ' +
    remaining[0] + ' in the first and ' + remaining[1] + ' in the second' +
    (move ? ', counting the returned group as the ones previously removed.' : '.')
}

function coverDifference(question: string, previous?: string) {
  const centered = /^if (?:i|we) cent(?:er|re) it, how much (?:is showing|is left|shows) at each end\??$/.test(question)
  const source = centered ? previous : question
  const parsed = source && parse(source)
  if (!parsed || parsed.values.length !== 2 || parsed.values.some(v => v.dimension !== 'length')) return null
  const [first, second, request, extra] = parsed.words.split('. ')
  if (!request || extra !== undefined) return null
  const [a, b] = parsed.values
  const span = (s: string) => /^(?:my tape says )?(?:my|our|the) ([a-z]+(?: [a-z]+)?) (?:is|measures) @ (wide|high|tall|long)$/.exec(s)
  const left = span(first)
  if (!left) return null
  const right = span(second)
  // A one-dimensional cover can be centered only if the user asks us to
  // assume it. Without centering, state the total difference across both ends.
  if (!/^(?:how much (?:of the )?length is uncovered|how much is uncovered)(?: in total)?\??$/.test(request) ||
      !/^(?:[a-z]+ )?(?:table|desk|bench|shelf)$/.test(left[1]) ||
      left[2] !== 'long' || b.amount > a.amount) return null
  const cover = right ? right[2] === 'long' && right[1] : /^i have (?:a|an) @ ([a-z ]+)$/.exec(second)?.[1]
  if (!cover || !/^(?:runner|table runner|cover|cloth|tablecloth|mat|liner)$/.test(cover)) return null
  const uncovered = (a.amount - b.amount) / (centered ? 2 : 1)
  return 'From your measurements, ' + uncovered / 1_000_000 + ' m of length would be uncovered ' +
    (centered ? 'at each end if centered.' : 'in total, assuming the cover lies flat within the ends.')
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
  const normalized = question.trim().toLowerCase()
  const stock = inventoryDelta(question) ?? packedCount(normalized, previous) ?? countedStock(normalized, previous)
    ?? returnedStock(normalized, previous) ?? loanBalance(question.trim(), previous) ?? pairedBalances(normalized, previous)
  if (stock) return stock
  const sum = additiveMeasurement(question, previous) ?? envelopeComparison(normalized, previous)
    ?? compareNamedSpans(normalized, previous) ?? coverDifference(normalized, previous)
  if (sum) return sum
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
