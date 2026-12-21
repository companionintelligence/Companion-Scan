import { requestedKind } from '../../src/shared/scene-tasks.ts'
import type { Live } from './scene.ts'

type Row = Live['observations'][number]
type Inventory = Pick<Live, 'observations' | 'truncated'>
type Scope = { type: 'list'; group?: string } | { type: 'lookup'; kinds: string[] }
type Plan = Scope
  | { type: 'goal'; kind: string; amount: number }
  | { type: 'batch'; kind: string; amount: number }
  | { type: 'pair'; first: string; second: string; amount: number }
  | { type: 'compare'; kinds: string[] }

// These are display filters over known tags, not a taxonomy or a suitability
// check. Unknown and unrelated categories never count toward a named group.
const groups = new Map([
  ['fruit', ['apple', 'banana', 'orange', 'lemon', 'lime', 'pear', 'peach', 'plum', 'grape', 'strawberry']],
  ['office supplies', ['pen', 'pencil', 'eraser', 'marker', 'ruler', 'notebook', 'clipboard', 'stapler', 'folder', 'binder', 'envelope', 'tape dispenser']],
  ['art supplies', ['pencil', 'marker', 'crayon', 'paintbrush', 'palette', 'paint', 'canvas', 'easel', 'clay', 'yarn', 'bead', 'ribbon']],
  ['furniture', ['table', 'chair', 'stool', 'sofa', 'couch', 'shelf', 'bookcase', 'desk', 'armchair', 'bench', 'bed']],
  ['tableware', ['plate', 'bowl', 'cup', 'mug', 'spoon', 'fork', 'knife', 'pitcher', 'saucer']],
])
const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const amount = (n: string) => /^[1-9]\d{0,3}$/.test(n) ? Number(n) : numbers.indexOf(n)
const unflagged = (r: Row) => r.count - r.uncertain
const detail = (r: Row) => r.kind + ' · ' + r.count + (r.count === 1 ? ' sighting' : ' sightings') +
  ' · ' + r.uncertain + ' flagged · ' + unflagged(r) + ' unflagged'
const check = 'Check each match from a second angle and compare distinctive marks. Sightings can repeat or miss items.'
const assumption = 'If each sighting represents a different, correctly labeled item'
const explicitScan = /\b(?:scan|walk|detections?|tags?|sightings?|here|in (?:the |this |my )?(?:angle|view|frame|shot|scene))\b/
const restricted = /\b(?:certify|approved|pass (?:a |the )?(?:test|inspection)|compliant|safe|safety|hazard\w*|danger\w*|allerg\w*|edible|electrical|voltage|poison|flammable|chemical|patients?|medicine|dose|fire|load[- ]bearing|clearance|capacity rating|power(?:ed)?|connect(?:ed)?|dimensions?|measure\w*|fit|width|weight|height)\b/
const subset = /\b(?:flagged|unflagged|clear matches|confirmed|questionable|uncertain|tentative|unverified|verified|review|second look|doubtful)\b/
const qualified = /\b(?:maybe|possibly|might|not|never|about|almost|approximately|either|or|except|unless|instead|ignore|correction|actually|yesterday|earlier|previous|changed|since|sold|lent|lost|gave|counted|verified)\b|\d\s*[-–/.,]\s*\d/

// Respect exclusions even before the final question. This is a reason
// to defer to a report-only route, never permission to send more data.
export function inventoryRestricted(text: string) {
  const q = request(text)
    // A review-status partition is a supported filter. Named exclusions
    // still disallow projections over a broader set.
    .replace(/\bleave out (?:the )?(?:ones? that needs? (?:review|a second look)|(?:flagged|uncertain|tentative) (?:ones|items|matches))(?=,|$)/g, '')
  return /\b(?:do not|don't|never|mustn't|must not|omit|hide|skip|ignore|exclude|excluding|except|without|avoid|disregard|leave out)\b/.test(q) ||
    /\b(?:only|just|solely) (?:use |from |on |to )?(?:my|our|the written|the manual|what (?:i|we))\b/.test(q) ||
    /\b(?:no|not|excluding) (?:the |my |any |live |scan )?(?:tags?|counts?|sightings?|detections?|scan|camera|list|inventory|observations?)\b/.test(q)
}

// Only whole nouns in the shared vocabulary. A color, owner or location
// would change the requested subset and cannot be silently dropped.
function names(s: string) {
  const words = s.split(/, *(?:and )?| and | vs\.? /).map(noun => requestedKind(noun.replace(/ (?:tags?|sightings?|detections?)$/, '')))
  if (words.length <= 6 && words.every(word => word !== undefined)) return [...new Set(words)]
}

function request(s: string) {
  return s.toLowerCase().trim().replace(/’/g, "'").replace(/\s+/g, ' ').replace(/[?!.]+$/, '')
}

// Resolve *operations*, not subjects inferred from arbitrary mentions. A
// user can provide a target or a ratio. Only the current index supplies stock.
function planFor(text: string): Plan | undefined {
  if (!text || text.includes('?') || restricted.test(text) || inventoryRestricted(text)) return
  const ask = text.split(/[.!] /).at(-1)!
  if (/\b(?:history|nowhere|earlier|yesterday|prior|incorrect|mistake|instead|actually|i counted|i checked|my records?|my notes?)\b/.test(text)) return
  const count = /^(?:how many|count(?: the)?) (.+?)(?: are(?: there)?)? (?:here|in (?:the |this |my )?(?:frame|view|angle|shot|scene))$/.exec(ask)
  const exists = /^(?:is there (?:a |an )?|are there (?:any )?)(.+?) in (?:the |this |my )?(?:scan|walk|view|frame|scene)(?: already)?$/.exec(ask)
  if (count || exists) {
    const noun = (count ?? exists)![1]
    const kinds = names(count ? noun.replace(/^(?:flagged|unflagged|uncertain|tentative) /, '') : noun)
    if (kinds) return { type: 'lookup', kinds }
  }
  // Preserve every word of the subject, including multi-word categories
  // and unrecognized qualifiers. Never infer a noun from just its last word.
  const comparison = /^(?:please )?compare (?:the )?unflagged (.+)$/.exec(ask)?.[1] ??
    /^(?:please )?compare (.+) by unflagged (?:count|tags|sightings)$/.exec(ask)?.[1]
  if (comparison) {
    const kinds = names(comparison)
    if (kinds?.length === 2) return { type: 'compare', kinds }
    return
  }
  // A previous clause may explicitly introduce the two comparison groups.
  if (/\b(?:more|most|bigger|larger|fewer|less)\b/.test(ask) &&
      /\b(?:clear matches|unflagged)\b/.test(ask) && !qualified.test(text)) {
    const pair = /^(?:i'm|i am|we are|we're) (?:using|comparing|casting) ([a-z ]{1,80}?) as [^.?!]+\. /.exec(text)
    const kinds = pair && names(pair[1])
    if (kinds?.length === 2) return { type: 'compare', kinds }
  }
  if (subset.test(text)) return
  const labelTally = /^(?:what|which) ([a-z ]{1,32}?) and how many\b/.exec(ask)?.[1]
  if (labelTally && groups.has(labelTally)) return { type: 'list', group: labelTally }
  const group = /^(?:list|how many|which|what) (?:different )?(?:kinds|types|categories) of ([a-z ]{1,32}?) (?:did (?:it|you|the scan) (?:detect|find|pick up)|are (?:here|tagged|in (?:this|the) scan))$/.exec(ask)?.[1]
  if (group && groups.has(group)) return { type: 'list', group }

  if (/^what (?:did|does) (?:this|the|my) (?:first |current |latest |second )?(?:view|shot|angle|scan|frame) (?:show|pick up|detect|find)$/.test(ask))
    return { type: 'list' }
  const byCategory = /\b(?:counts?|tall(?:y|ies)|totals?|breakdown|inventory)\b.*\b(?:by|per|for each) (?:kind|type|category)\b/.test(ask)
  if (byCategory && !/\b(?:only|except|exclude|without|uncertain|verified|damaged|sold|might|from both|across|earlier|previous)\b/.test(ask))
    return { type: 'list' }

  // Constrain list requests to all-category views. A predicate that
  // narrows the list (location, ownership etc.) needs different evidence.
  const list = ask.replace(/^(?:(?:can|could) you )?(?:(?:give|show|make) me |write |list |what |which )(?:a |the )?(?:quick |short )?/, '')
    .replace(/^(?:checklist|inventory) of (?:the )?/, '')
  if (list !== ask && /^(?:inventory|checklist|objects|items|props|tags|things) /.test(list)) {
    const scope = list.slice(list.indexOf(' ') + 1)
    if (/^(?:(?:are|were) )?(?:(?:tagged|detected) )?(?:here|in (?:this|the|my) (?:scan|walk|view|angle|frame|shot|scene))$/.test(scope) ||
        /^did (?:you|the scan) (?:see|detect|find|pick up)(?: for (?:the |my )?[a-z ]{1,35})?$/.test(scope))
      return { type: 'list' }
  }

  if (qualified.test(text)) return
  if (!explicitScan.test(ask) || /\b(?:extra|per|another|also|at least|twice|double|remaining|spare|spares|usable|working|new|large|small)\b/.test(text)) return
  // A second quantity or conditional reverses what "enough" can mean.
  const operands = text.split(/\W+/).filter(word => numbers.includes(word) || /^\d+$/.test(word))
  if (operands.length > 1 || /-\d/.test(text) || /\b(?:if|but|minus|plus|more|fewer|additional|without|only|approximately|around)\b/.test(text)) return
  const goal = /\b(?:i|we) (?:need|want|require) (\w+) ([a-z ]{1,45}?)(?:[.,]| for | to |$)/.exec(text)
  if (goal && /\benough\b/.test(ask) && !/\b(?:each|and)\b/.test(text)) {
    const kind = requestedKind(goal[2])
    const n = amount(goal[1])
    const target = /\benough ([a-z ]{1,45}?)(?: here| in (?:the|this) (?:scan|view|walk)|$)/.exec(ask)
    if (kind && n > 0 && target && requestedKind(target[1]) === kind)
      return { type: 'goal', kind, amount: n }
  }
  const ratio = /\beach ([a-z ]{1,40}?) (?:needs|requires|gets) (its own|a|an|\w+) ([a-z ]{1,40}?)(?:[.,]| for | as |$)/.exec(text)
  if (ratio && !/\band\b/.test(text) && /\b(?:all|each|enough|sets|pairs)\b/.test(ask)) {
    const first = requestedKind(ratio[1])
    const second = requestedKind(ratio[3])
    const n = ['its own', 'a', 'an'].includes(ratio[2]) ? 1 : amount(ratio[2])
    if (first && second && first !== second && n > 0 && (askMentions(ask, first) || askMentions(ask, second)))
      return { type: 'pair', first, second, amount: n }
  }
  const batch = /\b(?:holds|carries|takes|contains) (?:up to |at most )?(\w+) ([a-z ]{1,40}?)(?:[.,]|$)/.exec(text)
  if (batch && !/\band\b/.test(text.slice(batch.index)) && /\b(?:trips|batches|loads|groups|packs|kits|sets)\b/.test(ask)) {
    const kind = requestedKind(batch[2])
    const n = amount(batch[1])
    if (kind && n > 0 && askMentions(ask, kind))
      return { type: 'batch', kind, amount: n }
  }
}

function askMentions(ask: string, kind: string) {
  const words = ask.match(/[a-z]+/g) ?? []
  return words.some((_, i) => [1, 2, 3, 4].some(n => {
    const phrase = words.slice(i, i + n).join(' ')
    if (phrase === 'can' || requestedKind(phrase) !== kind) return false
    // An unconsumed adjective or a longer noun could specify a subset.
    return !i || /^(?:the|a|an|my|our|these|those|all|each|every|enough|many|per|of|with|for|from|use|need|pair|have|give|make|pack|move)$/.test(words[i - 1])
  }))
}

function wanted(plan: Plan) {
  if ('kind' in plan) return [plan.kind]
  if (plan.type === 'pair') return [plan.first, plan.second]
  if (plan.type === 'lookup' || plan.type === 'compare') return plan.kinds
}

function estimate(plan: Exclude<Plan, Scope>, rows: Row[], reserve?: { kind: string; count: number }) {
  const [a, b] = rows
  switch (plan.type) {
    case 'goal': {
      const gap = plan.amount - unflagged(a)
      const outcome = gap <= 0 ? 'Unflagged sightings alone reach the target.' :
        plan.amount <= a.count ? 'The target depends on ' + gap + ' flagged match' + (gap === 1 ? '' : 'es') + ' checking out.' :
          'Even including flagged matches, the list falls short by ' + (plan.amount - a.count) + '.'
      return 'Target for ' + a.kind + ' · ' + plan.amount + '. ' + outcome
    }
    case 'pair': {
      const first = a.count - (reserve?.kind === a.kind ? reserve.count : 0)
      const second = b.count - (reserve?.kind === b.kind ? reserve.count : 0)
      if (first < 0 || second < 0) return 'The amount to set aside exceeds the available matches.'
      const sets = Math.min(first, Math.floor(second / plan.amount))
      return (reserve ? 'Setting aside ' + reserve.count + ' × ' + reserve.kind + '. ' : '') + assumption +
        ', at ' + plan.amount + ' × ' + b.kind + ' per ' + a.kind + ' you could make ' + sets +
        (sets === 1 ? ' complete set.' : ' complete sets.') + ' Left over · ' + (first - sets) + ' × ' + a.kind + ', ' + (second - sets * plan.amount) + ' × ' + b.kind + '.'
    }
    case 'batch': {
      const n = Math.ceil(a.count / plan.amount)
      return assumption + ', groups of ' + plan.amount + ' would take ' + n +
        (n === 1 ? ' batch' : ' batches') + ' with ' + (a.count - (n - 1) * plan.amount) + ' in the last if earlier batches are full.'
    }
    case 'compare': {
      const [high, low] = unflagged(a) >= unflagged(b) ? [a, b] : [b, a]
      const gap = unflagged(high) - unflagged(low)
      const lead = gap ? 'Unflagged matches favor ' + high.kind + ' by ' + gap + '.' : 'Unflagged sightings are tied.'
      const tie = gap && low.uncertain >= gap ? ' A tie would take ' + gap + ' more for ' + low.kind + '.' : ''
      const ahead = low.uncertain > gap ? ' With ' + (gap + 1) + ' more, ' + low.kind + ' would lead.' : ''
      return lead + (tie || ahead ? ' Assume the ' + high.kind + ' count stays fixed.' + tie + ahead : '')
    }
  }
}

// Grouping a known head count is a goal, never a count of people inferred
// from tags. Do not round up an incomplete group or assume shared equipment.
function distribution(q: string): Plan | undefined {
  const clauses = q.split(/[.!] /)
  if (clauses.length !== 3 || qualified.test(q) || /\b(?:if|per|another|only|plus|less|extra|more|without|but|and)\b/.test(q)) return
  const [roster, demand, ask] = clauses
  const groups = /^(?:i have |we have |there are )?(\w+) (pairs|teams|groups|stations|tables)$/.exec(roster)
  const participants = /^(\w+) (?:people|adults|students|learners|participants|attendees|children|trainees) (?:will work|are|working|work) in (pairs|groups of \w+|teams of \w+)(?: on [a-z ]{1,40})?$/.exec(roster)
  const members = groups ?? participants
  const req = /^each (pair|team|group|station|table) (?:needs|gets|requires) (\w+) ([a-z ]{1,40})$/.exec(demand)
  if (!members || !req || !members[2].startsWith(req[1] + 's') || !/\b(?:every|all|enough|each)\b/.test(ask)) return
  const kind = requestedKind(req[3])
  if (!kind || !askMentions(ask, kind)) return
  const units = ['a', 'an'].includes(req[2]) ? 1 : amount(req[2])
  const size = groups ? 1 : members[2] === 'pairs' ? 2 : amount(members[2].split(' ').at(-1)!)
  const n = amount(members[1])
  if (units > 0 && n > 0 && size > 0 && n % size === 0) return { type: 'goal', kind, amount: units * (n / size) }
}

type Line = { kind: string; units: number }

// Each line must state a positive integer and a complete, known category.
// Reject the entire specification on a repeated, unknown or qualified noun.
// A report that a box *contains* something is not an order or a ratio.
function requirements(source: string): Line[] | undefined {
  if (!source || inventoryRestricted(source) || subset.test(source) || restricted.test(source) || qualified.test(source) ||
      /\b(?:if|unless|without|exclude|cancel\w*|optional|extra|already|only|alternative|don't|doesn't|isn't)\b/.test(source)) return
  const clauses = source.split(/[.!] /)
  const statement = clauses.shift()!
  if (clauses.length !== 1) return
  const spec = /^(?:a|an|each|every|one|per) (?:[a-z]+ ){0,3}(?:kit|set|bundle|box|pack|batch) (?:takes|needs|uses|requires|calls for|holds) (.+)$/.exec(statement) ??
    /^(?:the |our |my )?(?:[a-z]+ ){0,3}(?:order|request|shipment|booking|list) (?:calls for|requires|needs|is for|specifies) (.+)$/.exec(statement) ??
    /^(?:[a-z]+ ){1,4}(?:ordered|requested|booked)(?: (?:[a-z]+ ){1,4}with)? (.+)$/.exec(statement)
  if (!spec) return
  const parts = spec[1].split(/, (?:and )?| and /)
  if (parts.length < 2 || parts.length > 6) return
  const result: Line[] = []
  for (const part of parts) {
    const pair = /^(\w{1,8}) ([a-z ]{1,45})$/.exec(part)
    if (!pair) return
    const kind = requestedKind(pair[2])
    const units = pair[1] === 'a' || pair[1] === 'an' ? 1 : amount(pair[1])
    if (!kind || units < 1 || result.some(line => line.kind === kind)) return
    result.push({ kind, units })
  }
  return result
}

// The same per-category vector supports complete batches, order comparisons
// and shortfalls. Re-evaluate with this turn's observations, even when the
// specification comes from a previous user message.
function matchRequirements(inventory: Inventory, q: string, previous: string) {
  const ask = q.split(/[.!] /).at(-1)!
  const complete = /\bhow many (?:complete |full )?(?:kits|sets|bundles|packs|batches)\b/.test(ask) &&
    /\b(?:complete|full|make|build|assemble|pack|form)\b/.test(ask)
  const compare = /\b(?:order|request|list|shipment|booking|goal|shortfall)\b/.test(ask) &&
    /\b(?:short\w*|close|match\w*|enough|meet|fulfill|missing|lack\w*|compare|check)\b/.test(ask)
  const consume = /\buse (?:up )?(?:all (?:the )?|every )([a-z ]{1,40})$/.exec(ask)
  const target = /\b(?:make|complete|fill|assemble|build|for) (\w+) (?:complete )?(?:kits|sets|bundles|packs|batches)\b/.exec(ask)
  if (!(complete || compare || consume || target) || qualified.test(q) || (target && consume) ||
      /\b(?:half|except|replace|substitute|optional|another|more than|less than|if|without|already|aged|damaged)\b/.test(ask)) return
  const operands = ask.split(/\W+/).filter(word => numbers.includes(word) || /^\d+$/.test(word))
  if (operands.length > (target ? 1 : 0)) return
  const spec = requirements(q) ?? (q === ask ? requirements(previous) : undefined)
  if (!spec) return
  const matched = spec.map(line => ({ ...line, row: inventory.observations.find(r => r.kind === line.kind) }))
  const evidence = matched.map(({ kind, units, row }) => 'Need ' + units + ' × ' + kind + ' · ' +
    (row ? detail(row) : 'no matching tag in this list'))
  if (inventory.truncated || matched.some(x => !x.row))
    return ['Incomplete match. Check the full list before calculating a quantity.', ...evidence, check].join('\n')
  const rows = matched.map(x => ({ ...x, row: x.row! }))
  const maximum = Math.min(...rows.map(({ units, row }) => Math.floor(row.count / units)))
  const clear = Math.min(...rows.map(({ units, row }) => Math.floor(unflagged(row) / units)))
  const goal = consume && rows.find(x => x.kind === requestedKind(consume[1]))
  if (consume && !goal) return
  if (goal && goal.row.count % goal.units)
    return ['The requested category does not divide evenly into whole sets.', ...evidence, check].join('\n')
  const sets = goal ? goal.row.count / goal.units : target ? amount(target[1]) : complete ? maximum : 1
  if (sets < 0 || (target && !sets)) return
  const lines = rows.map(({ units, row }) => {
    const needed = sets * units
    const extra = row.count - needed
    const pending = Math.max(0, Math.min(needed, row.count) - unflagged(row))
    const status = extra < 0 ? 'short by ' + -extra : extra > 0 ? extra + ' left over' : 'exact tally'
    return detail(row) + ' · need ' + needed + ' · ' + status + (pending ? ' · verify ' + pending + ' flagged' : '')
  })
  const heading = complete && !target && !goal ? maximum + (maximum === 1 ? ' complete set (' : ' complete sets (') + clear + ' using only unflagged tags).'
    : 'target · ' + sets + (sets === 1 ? ' set.' : ' sets.')
  const verify = rows.filter(({ units, row }) => row.uncertain && sets * units > unflagged(row)).map(({ kind }) => kind)
  const next = verify.length ? 'Check the required flagged matches first · ' + verify.join(', ') + '.' : ''
  return [assumption + ', ' + heading, ...lines, next, check].filter(Boolean).join('\n')
}

export function inventoryPlan(inventory: Inventory, question: string, previous = '') {
  const q = request(question)
  if (!q || restricted.test(q) || q.includes('?')) return
  if (inventoryRestricted(q)) return
  const projection = !subset.test(q) && matchRequirements(inventory, q, request(previous))
  if (projection) return projection
  const current = planFor(q) ?? (subset.test(q) ? undefined : distribution(q))
  // Inherit a single explicit request only. Prior assistant text and prior
  // sightings have no role, even for "what changed?" or "how many now?".
  const prior = current ? undefined : planFor(request(previous))
  const plan = current ?? prior
  if (!plan) return
  const verify = /^(?:how (?:should|can|could|do) (?:i|we)|what should (?:i|we)) (?:check|verify|confirm|double.check)\b/.test(q)
  const changes = /\b(?:changed|different)\b.*\b(?:counts?|tags?|sightings?)\b/.test(q)
  const status = /\b(?:unflagged|second look|uncertain|tentative|review|flagged)\b/.test(q) && /\bhow many\b/.test(q)
  const refresh = /\b(?:this|the) (?:new|next|other) (?:frame|shot|angle|view|scan)\b/.test(q)
  const tie = prior?.type === 'compare' && !qualified.test(q) && /\b(?:tie|lead|ahead|overtake|win)\b/.test(q)
  const last = prior?.type === 'batch' && !subset.test(q) && !qualified.test(q) && /\b(?:last|final) (?:load|batch|kit|group|trip|pack)\b/.test(q) && askMentions(q, prior.kind)
  const identity = prior && /\b(?:does (?:this|that) mean|prove|same item|different items|distinct)\b/.test(q) &&
    /\b(?:angles?|views?|shots?|frames?)\b/.test(q)
  let reserve: { kind: string; count: number } | undefined
  if (prior?.type === 'pair' && !subset.test(q) && !qualified.test(q)) {
    const part = /^(?:what )?if (?:i|we) (?:set aside|reserve|leave out) (\w+) ([a-z ]{1,40})$/.exec(q)
    if (part && amount(part[1]) > 0) {
      const kind = requestedKind(part[2])
      if (kind === prior.first || kind === prior.second) reserve = { kind, count: amount(part[1]) }
    }
  }
  if (prior && !(verify || changes || status || refresh || tie || last || identity || reserve)) return

  const kinds = wanted(plan)
  if (prior && !reserve) {
    // A new named subject supersedes an old plan, even if the question is
    // another request to check something. Do not narrow a broad list implicitly.
    // A failed explicit count parse may be an unsupported subset. Only
    // inherit a whole list for a clearly anaphoric review-status question.
    const follow = q.replace(/^if (?:i|we) (?:leave out|skip) [^,]+, /, '')
    if (status && !/^how many (?:of (?:those|them|these) )?(?:are |need |were |still ){0,2}(?:unflagged|flagged|tentative|uncertain|review|a second look)(?: now)?$/.test(follow) &&
      !/^how many (?:individual )?(?:items|props|things|objects|sightings|matches) (?:does that give me|are left|remain)$/.test(follow)) return
    if (subset.test(q) && !status && !tie && !verify && !changes) return
    const subjects = kinds ?? (identity ? inventory.observations.map(row => row.kind) : [])
    const fresh = q.match(/[a-z]+/g)?.some(word => {
      const kind = requestedKind(word)
      return kind && word !== 'can' && !subjects.includes(kind)
    })
    if (fresh || /\b(?:wrong|actually|instead|never|forget|earlier|yesterday)\b/.test(q)) return
  }
  const group = plan.type === 'list' && plan.group ? groups.get(plan.group) : undefined
  const rows = kinds ? kinds.map(kind => inventory.observations.find(row => row.kind === kind)).filter(r => r !== undefined)
    : group ? inventory.observations.filter(row => group.includes(row.kind)) : inventory.observations
  const missing = kinds?.filter(kind => !rows.some(row => row.kind === kind)) ?? []
  const partial = inventory.truncated
  const lines = rows.slice(0, 8).map(detail)
  if (rows.length > lines.length) lines.push('Plus ' + (rows.length - lines.length) + ' more categories.')
  if (missing.length) lines.push('No matching tag here for ' + missing.join(', ') + '. This cannot rule anything out.')
  if (!lines.length) lines.push('No matching sightings in the current list.')
  const title = (partial ? 'Current walk · partial list' : 'Current walk') + (/\b(?:angle|view|frame|shot)\b/.test(q) ? ' · no frame breakdown' : '')
  const advice = !rows.length ? 'Take a closer view and verify in person.' : verify
    ? 'Inspect each candidate separately in good light, then capture them together so you can check for repeats.' : check
  let result = ''
  if (identity) result = 'Different angles can show the same item. Check a unique marking before treating those as separate items.'
  else if (changes) result = 'I only have the current counts. Compare two saved scans to check for changes.'
  else if (status && !missing.length && rows.length) {
    const total = rows.reduce((sum, r) => sum + r.count, 0)
    const clear = rows.reduce((sum, r) => sum + unflagged(r), 0)
    result = 'In this list · ' + clear + ' unflagged and ' + (total - clear) + ' flagged sightings out of ' + total + '. That does not establish a count of distinct items.'
  } else if (group && plan.type === 'list') {
    result = rows.length + (rows.length === 1 ? ' distinct candidate label in the ' : ' distinct candidate labels in the ') + plan.group + ' filter. Other kinds may be unclassified.'
  } else if ((!prior || tie || last || reserve) && !partial && !missing.length && plan.type !== 'list' && plan.type !== 'lookup') {
    result = estimate(plan, rows, reserve)
  }
  if (plan.type === 'list' && !group && !prior && rows.length && !result) {
    const named = rows.filter(r => r.kind !== 'object')
    const total = rows.reduce((n, row) => n + row.count, 0)
    result = named.length + (named.length === 1 ? ' named category · ' : ' named categories · ') +
      total + (total === 1 ? ' sighting' : ' sightings') + ' in this list.'
    if (/\b(?:tray|bin|shelf|table|box|rack|basket|drawer|counter)\b/.test(q))
      result += ' I can’t separate items by location. Check which tags belong.'
  }
  return [result, title, ...lines, advice].filter(Boolean).join('\n')
}

/** A rejected model answer need not erase a supported part of the task.
 * Rebuild from the current index only, never from model text or personal
 * quantities. Keep the evidence boundary and one check specific to the gap. */
export function inventoryRecovery(inventory: Inventory, question: string, subjects: Set<string>) {
  const q = request(question)
  if (restricted.test(q) || inventoryRestricted(q)) return
  const ask = q.split(/[.!] /).at(-1)!
  if (/\b(?:what|how)\b.*\b(?:improve|verify|check|audit)\b.*\b(?:count|inventory|stocktake)\b/.test(ask))
    return 'Check one category at a time. Mark each distinct item on a tally sheet, then compare it with the tags. Resolve repeats and flagged labels before recording a count.'
  const historical = /\b(?:earlier|first|last|previous|prior)\s+(?:pass|visit|view|frame|walk|scan)\b/.test(q)
  const individuals = /\b(?:different|distinct|individual|in reality|prove|real)\b/.test(ask)
  const scanner = /\b(?:scan(?:ner)?|tags?|sightings?|detections?|tagged)\b/.test(ask)
  if ((!historical && !individuals && !scanner) || !/\b(?:how many|counts?|tags?|sightings?|detections?|uncertainty|removed)\b/.test(ask))
    return
  const rows = inventory.observations.filter(row => subjects.has(row.kind))
  if (!rows.length || rows.length > 4 || (!scanner && !historical && !/\btag\w*\b/.test(q))) return
  const limitation = historical ? 'I can’t recover a past count or establish removal from the current list. Compare the saved walks.'
    : 'Tags cannot establish how many distinct items there are.'
  return [limitation, inventory.truncated ? 'Current walk · partial list' : 'Current walk', ...rows.map(detail), check].join('\n')
}
