import { roomIdeaLabels } from './room_idea.ts'
import { lookupKind, requestedKind, type SceneTask } from '../../src/shared/scene-tasks.ts'
import { sceneForTask } from '../agent_mcp/scene_brief.ts'
import type { WorldProject } from '../../src/world/types.ts'
import type { ScanInput } from '../agent_mcp/place_facts.ts'
import type { SceneFacts } from './scene.ts'
import { refersToPriorKind, taskFor } from './scene.ts'
import { recallReport, repeatsReport, reportTask, unsupportedInstruction, userStatements } from './reports.ts'
import { claimsCompletion, demonstrationCheck, requiresDemonstration } from './practice_evidence.ts'
import { inventoryPlan, inventoryRecovery } from './inventory_plan.ts'
import { liveCheck } from './live_checks.ts'
import { missingInput, reportedCount } from './live_limits.ts'
import { reportedCalculation, reportedInterval } from './user_quantities.ts'

type Message = { role: 'user' | 'assistant'; content: string }
type EvidenceAnswer = { answer: string; toolsUsed: string[]; mode: 'evidence'; kind?: string }
const answer = (text: string): EvidenceAnswer => ({ answer: text, mode: 'evidence', toolsUsed: [] })

/** Narrow, auditable checks for unsupported statements seen in live replays.
 * Keep the original wording for review in the opt-in synthetic benchmark only. */
export function liveClaimRisk(text: string) {
  for (const sentence of text.toLowerCase().replace(/’/g, "'").split(/[.!?\n]/)) {
    const s = sentence.trim().replace(/\bnothing (?:is|was) (?:confirmed|verified)\b/g, '')
    if (/(?:[:(]\s*|\b(?:is|are|was|were|been)\s+)(?:confirmed|verified)\b|\b(?:no|zero) uncertainty\b/.test(s)) return 'certainty'
    if (/\bside[- ]by[- ]side\b/.test(s) && /\b(?:click|open|view|things|more|app|tap)\b/.test(s)) return 'invented-view'
    if (/\b(?:not captured|not present|missing|absent) (?:in|from) (?:the |your )?(?:current )?(?:photos?|images?)\b/.test(s)) return 'plane-as-photo'
    if (/\b(?:can't|cannot|can not) verify\b.*\bwithout (?:visiting|going to)\b/.test(s)) return 'exclusive-verification'
    if (/\b(?:no|zero) coverage (?:of|for) (?:the )?(?:ceiling|floor|walls?)\b/.test(s)) return 'plane-as-photo'
    if (/\b(?:confirmed (?:sightings?|detections?|items?|observations?)|certain sightings?|marked as certain)\b|[(,]\s*certain\)/.test(s) ||
        (/\bwith certainty\b/.test(s) && !/\b(?:cannot|can't|not|won't|unable)\b/.test(s))) return 'certainty'
    if (/^(?:you(?:'re| are) holding|the (?:scan|data) (?:shows|confirms) (?:that )?you(?:'re| are) holding)\b/.test(s)) return 'grip'
    if (/\b(?:no|zero|0) (?:floor|ceiling|wall) (?:photos?|images?|pictures?)\b|\b(?:completely|entirely) missing from (?:the |this )?scan\b/.test(s)) return 'plane-as-photo'
  }
  return null
}

const quantities = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const quantity = (word: string) => word === 'none' ? 0 : /^\d+$/.test(word) ? Number(word) : quantities.indexOf(word)
const number = '(?:\\d+|' + quantities.join('|') + ')'
const sightings = '(?:tags?|labels?|sightings?|matches|detections?|observations?)'
// The longest possible noun can consume the next written number ("one
// table and two chairs"). Check each potential start independently.
const namedCount = new RegExp('\\b(?=(' + number + ') ((?:[a-z]+ ){0,3}[a-z]+)\\b)', 'g')
// In a draft the user can switch between "two" and "2". Match the
// original unit, reject contradictory quantities, and never transfer the
// number to a camera assertion or a newly inferred visual property.
function reportedNounCount(statements: readonly string[], text: string, noun: string, amount: number) {
  if (!statements.length || /\b(?:camera|scene|scan\w*|tags?|sightings?|detected|sees?|visible|appears?|observations?)\b/.test(text)) return false
  const matches = statements.flatMap(s => [...s.toLowerCase().matchAll(namedCount)])
    .filter(m => m[2] === noun || m[2]!.startsWith(noun + ' '))
  return matches.length === 1 && quantity(matches[0]![1]!) === amount
}

// Match the longest noun, e.g. "side table", before checking its unit.
function* subjectsWithCounts(s: string) {
  for (const match of s.matchAll(namedCount)) {
    const words = match[2]!.split(' ')
    const status = /^(?:flagged|tentative|uncertain|unflagged|confirmed)$/.test(words[0]) ? words.shift() : undefined
    for (let n = words.length; n; n--) {
      const subject = words.slice(0, n).join(' ')
      const kind = requestedKind(subject)
      if (!kind) continue
      const offset = status ? status.length + 1 : 0
      const tail = s.slice(match.index! + match[1]!.length + 1 + offset + subject.length)
      yield { kind, subject, tail, status, amount: quantity(match[1]!), start: match.index! }
      break
    }
  }
}

const reviewCount = new RegExp('\\b(none|' + number + ') (?:(?:of (?:them|those)|still) )?(?:to check|uncertain|flagged|needs? (?:review|checking|verification))\\b')
const tagCount = new RegExp('\\b(' + number + ') ' + sightings + '\\b')
const tagUnit = new RegExp('^ ' + sightings + '\\b')
const flaggedAfter = new RegExp('^ ' + sightings + ' (?:are|is|were|was) (?:still )?(flagged|tentative|uncertain|unflagged)\\b')
const subsetAfter = new RegExp('^ ' + sightings + ',? (' + number + ') (?:are|is|were|was) (?:still )?(flagged|tentative|uncertain|unflagged)\\b')
const partOf = new RegExp('\\b(' + number + ') of (?:the |those |these |your )?$')

function tagCountMatches(row: { count: number; uncertain: number } | undefined, amount: number,
  before: string, tail: string, status?: string) {
  if (!row) return false
  const suffix = flaggedAfter.exec(tail)?.[1]
  if (status && suffix && (status === 'unflagged') !== (suffix === 'unflagged')) return false
  const subset = subsetAfter.exec(tail)
  if (subset && quantity(subset[1]) !== (subset[2] === 'unflagged' ? row.count - row.uncertain : row.uncertain)) return false
  if (!status && !suffix) return amount === row.count
  // "two flagged tags" and "two of five tags are flagged" give a
  // subset, while the denominator must still match the whole category.
  const fraction = suffix && partOf.exec(before)
  if (fraction && amount !== row.count) return false
  const expected = (status ?? suffix) === 'unflagged' ? row.count - row.uncertain : row.uncertain
  return status !== 'confirmed' && (fraction ? quantity(fraction[1]) : amount) === expected
}
const photoCount = new RegExp('\\b(' + number + ') (?:photos?|images?)\\b')

// The classifier vocabulary is open-ended in the model's reply. Missing
// sightings cannot establish a physical zero even for unknown nouns.
function assertsAbsence(clause: string) {
  const claim = /\b(?:(?:there (?:is|are|were|was)|you (?:have|had)|(?:scan|camera|image|photo) (?:shows?|found|detected)) (?:no|none|zero|0)|you (?:do not|don't) have any)\b(.*)/.exec(clause)
  const leading = /^(?:no|zero|0) ([a-z]+(?: [a-z]+){0,3}) (?:remain|are (?:left|present|visible|in|on|at))\b/.exec(clause)
  const noun = claim?.[1] ?? leading?.[1]
  if (noun === undefined) return false
  const subject = noun.split(/[,:]|\b(?:and|or|for|in|of|on|to)\b/)[0].trim()
  // A lack of information, or a count in a specific data channel, is a
  // different claim. Existing per-channel checks still apply to those.
  return !/\b(?:evidence|data|information|proof|indication|records?|way|basis|reason|certainty|verified|confirmed|readable|audio|video|recordings?|readings?|measurements?|dimensions?|photos?|images?|angles?|views?|tags?|labels?|matches|observations?|sightings?|detections?|planes?|flags?|uncertainty)\b/.test(subject)
}

function reportedTitle(category: string, title: string, question: string, history: Message[]) {
  const clean = (s: string) => s.toLowerCase().trim().replace(/^["“]|["”]$/g, '')
  const name = clean(title)
  const previous = history.findLast(m => m.role === 'user')?.content
  // Only declarative user text can supply the category and title together.
  // Discard questions and never join the category and title across sentences.
  const input = question.includes('. ') ? question : previous ?? ''
  if (/\b(?:no|never|not|neither|retract\w*|correction|actually|instead|mistake\w*|ignore|wrong|meant)\b/i.test(input)) return false
  const reports = input.split(/[.!]\s+/).slice(0, -1)
  return reports.some(sentence => {
    const m = /^(?:my|the|our) (?:(?:two|three|four) )?([a-z]+(?: [a-z]+){0,2}?) (?:(?:is|are) )?(?:called|titled|named) (.+)$/i.exec(sentence)
    if (!m || m[2].includes('?') || !name) return false
    const subject = clean(m[1])
    return (subject === clean(category) || subject === clean(category)+'s') &&
      m[2].split(/, (?:and )?| and /i).some(value => clean(value) === name)
  })
}

/** Check new assertions against this turn only. Sightings are the unit of
 * observation. Even a numerically matching count of distinct items is a guess.
 * This supplements the prompt, and does not try to parse all natural language. */
export function liveAnswerRisk(facts: SceneFacts, text: string, question = '', history: Message[] = []) {
  if (!('coverage' in facts.context)) return null
  if (claimsCompletion(text)) return 'unverified-completion'
  const risk = liveClaimRisk(text) ?? unsupportedInstruction(text.toLowerCase().replace(/’/g, "'"), question, history)
  if (risk) return risk
  // A title or name in a report is not a category. The model can fill in
  // a plausible noun even when no one supplied it. Check the attribution
  // before allowing a clause that begins "you said" through as a quote.
  const attribution = /\byou (?:reported|said|mentioned) (?:that )?(?:the|a|an|your) ([a-z]+(?: [a-z]+){0,2}?) (?:titled|called|named)\s+([^.!?\n]+)/gi
  for (const [, category, description] of text.matchAll(attribution)) {
    const title = description.split(/ (?:has|is|was|had|appears|with|looks|shows|features) /i)[0]
    if (!reportedTitle(category, title, question, history)) return 'attribution'
  }
  // Read tools run only inside the scoped adapter. They are never controls
  // a person can execute to fetch another view or inspect an unknown label.
  if (/\b(?:find_kind|scene_inventory|scene_examples|scene_dimensions|capture_gaps|offer_view)\b/i.test(text))
    return 'tool-instruction'
  if (/\b(?:I can|let me|would you like (?:me )?to) (?:provide|open|show|display|bring up|offer) (?:you )?(?:a |the )?(?:closer |different |detailed |inspection )?(?:view|photo|image|comparison)\b/i.test(text)) return 'invented-view'
  if (/\b(?:i can|i will|i'll|i need to|let me) (?:directly )?(?:inspect|analy[sz]e|view|see|read|open|look at)\b[^.!?\n]{0,48}\b(?:images?|photos?|pictures?|video|visual details)\b/i.test(text))
    return 'invented-view'
  if (/\bi (?:read|examined|inspected|analy[sz]ed|viewed|looked at) (?:the |your |these )?(?:images?|photos?|pictures?|video)\b/i.test(text))
    return 'photo-inspection'
  const lookup = (name: string) => lookupKind(name, kind => facts.index.find(row => row.kind === kind))
  const draft = /\b(?:write|draft|compose|rewrite|shorten|shorter|announcement|message)\b/i.test(question) && reportTask(question, history)
  const reports = draft || /\b(?:your|those|these)\b/i.test(text) ? userStatements(question, history) : []
  const statements = draft ? reports : []
  // A disclaimer cannot vouch for the next independent claim in the same sentence.
  for (const part of text.toLowerCase().replace(/’/g, "'").replace(/[*_]/g, '').split(/(?<!\d)\.|\.(?!\d)|[!\n;]|\b(?:but|however|yet|and (?=there (?:is|are)|the (?:scan|camera|image|photo)))\b/)) {
    const s = part.trim().replace(/\s+/g, ' ')
    // "I cannot tell whether your three chairs are clean" still asserts
    // there are three chairs. Never derive that premise from sighting counts.
    if (/\b(?:your|those|these)\b/.test(s)) {
      for (const { kind, subject, tail, amount, start, status } of subjectsWithCounts(s)) {
        const before = s.slice(0, start)
        if (!/\b(?:your|those|these) $/.test(before) || /^ planes?\b/.test(tail)) continue
        if (tagUnit.test(tail)) {
          if (!tagCountMatches(lookup(kind), amount, before, tail, status)) return 'count'
        } else if (!reportedNounCount(reports, s, subject, amount)) return 'individuals'
      }
    }
    if (!s || s.endsWith('?') || /^(?:if |you (?:said|mentioned|reported) |(?:you (?:can|should) |please )?(?:check|verify|measure|confirm|ask) (?:whether|if|that) )/.test(s)) continue
    if (/\b(?:can't|cannot|couldn't|don't|doesn't|do not|does not|no way to|unable to) (?:tell|establish|verify|determine|know|confirm|show|prove|see|say)\b/.test(s)) continue
    if (assertsAbsence(s)) return 'absence'
    if (/\b(?:visible|detected|seen|missing|absent|identified) (?:in|from) (?:any of )?(?:the |your |these |all |any |every )?(?:available )?(?:views?|images?|photos?|pictures?)\b/.test(s))
      return 'photo-inspection'
    if (/\b(?:scene data|scan|tag count|inventory)\b/.test(s) &&
        /\b(?:does not match your (?:stated |reported )?(?:numbers|figures|counts?)|your (?:report|count) is (?:wrong|incorrect)|not the \w+ you reported)\b/.test(s))
      return 'conflicting-count'
    if (/\bi (?:can|will) (?:check|look|search) for (?:additional|other|new) (?:angles|views|photos)\b/.test(s)) return 'invented-view'
    if (/\b(?:coverage lacks|no|without) (?:floor|ceiling|wall) views?\b/.test(s)) return 'plane-as-photo'
    if (/\b(?:considered certain|identical observations|(?:other|remaining) sighting is uncertain)\b/.test(s)) return 'certainty'
    if (/\b(?:(?:screen|display|sign|plaque) (?:tag )?(?:shows|says|reads)|on (?:the )?(?:screen|display|sign|plaque) is)\b/.test(s)) return 'reading'
    if (/\b(?:(?:sign|label|notice|plaque) (?:reads|says)|no (?:text|words|writing) (?:visible|can be seen|on the))\b/.test(s)) return 'reading'
    if (/\b(?:same size|too (?:wide|narrow|large|small|tall|short)|(?:will|would|can|cannot|can't|won't) (?:not )?fit (?:through|inside|in|under|between))\b/.test(s)) return 'measurement'
    if (/\b(?:single|one|only one) (?:photo |camera )?(?:angle|viewpoint)\b/.test(s) && /\b(?:limited|only|have|captured|from)\b/.test(s)) return 'viewpoint'
    if (/\b(?:missing|no|zero) (?:ceiling|wall|floor).*\b(?:indicate|mean|suggest|prove|show)s?\b/.test(s)) return 'plane-inference'
    if (/\b(?:no|zero|0) (?:ceiling|wall|floor) views?\b/.test(s)) return 'plane-as-photo'
    if (/\b(?:as observed|seen|located|positioned) (?:in|on|near|under|next to) (?:the|an?)\b/.test(s)) return 'location'
    if (/\b(?:is|are|remains?|looks?) (?:still )?(?:drawn|shut|illegible|unreadable|empty|full)\b/.test(s)) return 'appearance'
    if (/\b(?:free of uncertainty|without any uncertainty|fully certain)\b/.test(s)) return 'certainty'
    if (/\b(?:both|all) (?:are|were) (?:marked |flagged )?(?:as )?uncertain\b/.test(s) &&
        facts.index.some(row => row.uncertain < row.count)) return 'uncertain-subset'
    if (/:\s*present\b|\bclear sightings?\b/.test(s)) return 'certainty'
    if (/\b(?:contradicts?|inconsistent with|does not (?:align|agree|match)(?: with)?) (?:your|the manual) count\b/.test(s)) return 'conflicting-count'
    if (/\b(?:clearly visible|seen clearly|definitely (?:disappeared|present|gone)|with no doubt)\b/.test(s)) return 'certainty'
    if (/\b\d+(?:\.\d+)?\s*(?:%|(?:percent|cm|mm|m|ft|inches|feet|met(?:er|re)s?)\b)/.test(s)) return 'measurement'
    if (/\b(?:appear|seem)s? (?:to be )?(?:confirmed|verified|clear)\b|\b(?:is|are) (?:all )?(?:clear|definite|certain|real)\b/.test(s)) return 'certainty'
    const quoted = statements.length > 0 && repeatsReport(s, statements)
    const physical = s.replace(/\b(?:evidence|information|data|context|proof|detail|recording) is missing\b/g, '')
      .replace(/\b(?:could|may|might|would) have (?:been )?moved(?=$| (?:to|since|from|after|before)\b)/g, '')
    if (!quoted && /\b(?:i (?:can )?see (?:the|your|my|an?) |(?:is|are|was|were) (?:currently )?(?:visible|missing|absent|present|open|closed|locked|unlocked|clean|empty|full|blue|red|green|black|white|made of|next to|beside|behind|under|on top of)|(?:has|have) (?:been )?(?:moved|disappeared|removed|changed sides))\b/.test(physical)) return 'appearance'
    const photos = photoCount.exec(s)
    if (photos && quantity(photos[1]!) !== facts.context.coverage.photos) return 'photos'
    const subjects = [...mentionedKinds(s)]
    if (subjects.length === 1) {
      const row = lookup(subjects[0]!)
      const count = tagCount.exec(s)
      const review = reviewCount.exec(s)
      if ((count && quantity(count[1]!) !== row?.count) || (review && quantity(review[1]!) !== row?.uncertain)) return 'count'
    }
    for (const { kind, subject, tail, amount, start, status } of subjectsWithCounts(s)) {
      if (tagUnit.test(tail)) {
        if (!tagCountMatches(lookup(kind), amount, s.slice(0, start), tail, status)) return 'count'
      } else if (!quoted && !/^ planes?\b/.test(tail) && !/^(?:check|measure|compare|look for|try|consider|use|take|capture|photograph)\b/.test(s)) {
        if (!reportedNounCount(statements, s, subject, amount)) return 'individuals'
      }
    }
  }
  return null
}

const bearingLimit = 'I can’t determine relative positions from live tags. Check both items in one view against a fixed reference. For compass directions, check the heading too.'
const movementLimit = 'I only have the current walk. Compare two saved scans with verified alignment to check for movement.'

// For a rejected room idea, use only tag categories as inspiration. Even
// unflagged sightings can repeat and say nothing about layout or capacity.
function roomIdea(labels: string[]) {
  const tags = new Set(labels)
  if (tags.has('table') && tags.has('chair'))
    return 'If the table and chair tags check out, try a story café. Take turns adding a sentence to a tale.'
  const surface = tags.has('desk') ? 'desk' : tags.has('table') ? 'table' : null
  if (surface)
    return 'If the ' + surface + ' tag checks out, try a postcard studio. Sketch a room detail and give it a caption.'
  if (tags.has('chair'))
    return 'If the chair tag checks out, try a storytelling corner. Tell a story from the chair’s point of view.'
  return 'If a detail catches your eye, try a memory game. Look away and describe it, then check what you missed.'
}

export function checkLiveAnswer(facts: SceneFacts, text: string, question = '', history: Message[] = []) {
  if (!('coverage' in facts.context)) return null
  const risk = liveAnswerRisk(facts, text, question, history)
  const labels = roomIdeaLabels(facts.context, question, history)
  if (labels !== null && (!risk || risk === 'individuals' || risk === 'count')) {
    // An imperative ("use two chairs") or even a correct tag total can
    // imply physical capacity. Keep quantity checks specific to brainstorming.
    const plain = text.toLowerCase().replace(/\s+/g, ' ')
    if (risk || tagCount.test(plain) || !subjectsWithCounts(plain).next().done)
      return answer(roomIdea(labels))
  }
  if (!risk) return null
  if (risk === 'unverified-completion') return answer(demonstrationCheck)
  if (risk === 'attribution') return answer('I couldn’t verify what kind of item that name refers to. What should I call it?')
  if (risk === 'bearing') return answer(bearingLimit)
  if (risk === 'tool-instruction') return answer('A category alone cannot establish a specific match. Review the individual tags in Things and compare the original items.')
  if (risk === 'photo-inspection') return answer('I cannot inspect photos from the tag list. Check the original image directly. A missing tag cannot tell me what is in the image.')
  if (risk === 'conflicting-count') return answer('Tag counts cannot disprove your figures. Sightings can repeat or miss items. Check the actual items or use your own inventory record.')
  if (risk === 'navigation') return answer('A landmark alone cannot establish a route. Check the starting point and directions with someone who knows the path.')
  if (risk === 'equipment') return answer('I cannot verify the current operating state or connections. Check each device and its own connection before labeling it.')
  if (risk === 'absence') return answer('I can’t rule out an item from these tags. Check the area in person and capture another angle before recording a zero.')
  if (risk === 'reading') return answer('I only have labels, so I cannot read or rule out text. Check the wording up close and take a straight-on photo for reference.')
  if (facts.context.task === 'garden' && /\b(?:poem|verse)\b/i.test(question)) {
    const names = facts.index.filter(row => !row.uncertain && row.kind !== 'object').map(row => row.kind)
    if (!names.length) return answer('I need a clearer garden tag for the poem. Could you show me one detail up close?')
    return answer(['I let the word “' + names[0] + '” take root,',
      names[1] ? 'and “' + names[1] + '” turn slowly in the light.' : 'and give it room to grow.',
      names[2] ? 'I save a line for “' + names[2] + '”' : 'I leave a little space',
      'and let the garden write the rest.'].join('\n'))
  }
  const subjects = mentionedKinds(question)
  const recovery = inventoryRecovery(facts.context.inventory, question, subjects)
  if (recovery) return answer(recovery)
  // If a report-only response fails validation, invented scan details are
  // no help. Ask for the missing operands or a precise personal observation.
  if (reportTask(question, history)) {
    const numeric = /\b(?:how (?:many|much|long|far)|calculate|total|difference|remaining|left|remain|quantit\w*|number)\b/i.test(question)
    return answer(numeric
      ? 'I couldn’t verify the result. Give the starting quantity with its unit, then list what to add or subtract.'
      : 'I couldn’t verify that detail from your account. Which specific observation should I use, and what should stay uncertain?')
  }
  const checklist = /\b(?:checklist|inventory|equipment list|pack(?:ing)?|photograph|photo shoot)\b/i.test(question)
  const relevant = subjects.size && !checklist ? facts.index.filter(row => subjects.has(row.kind)) : [...facts.index]
  if (checklist) relevant.sort((a, b) => b.uncertain - a.uncertain)
  const rows = relevant.slice(0, 6).map(row =>
    row.kind + ' · ' + row.count + (row.count === 1 ? ' sighting' : ' sightings') + ' · ' + row.uncertain + ' to check')
  if (checklist && rows.length) {
    const detail = /\b(?:photos?|photograph|shoot|close-up|labels?)\b/i.test(question)
      ? 'Take a wider photo for context, then a close-up of each label. Include a second angle on anything uncertain.'
      : 'Check each match in person. Compare repeated tags before treating them as separate items.'
    const gaps = /\b(?:missing|gaps?|coverage)\b/i.test(question) ? [facts.context.coverage.next] : []
    return answer(['Checklist from this walk', ...rows.map(row => '□ Verify ' + row), detail, ...gaps].join('\n'))
  }
  if (rows.length && /\b(?:sketch|draw|illustrate)\b/i.test(question))
    return answer('Try a silhouette sketch inspired by the tags. Check the outline in person before adding details. Sightings can repeat.\n' + rows.join('\n'))
  if (rows.length && /\b(?:journal|field notes?)\b/i.test(question))
    return answer('Field notes from the walk\n' + rows.join('\n') + '\nI’ll revisit the tentative labels before adding details.')
  const hint = risk === 'measurement' ? 'Tags supply neither dimensions nor confidence percentages. Check the object directly.'
    : risk === 'displacement' ? movementLimit
    : risk === 'plane-as-photo' || risk === 'photos' ? 'This walk has ' + facts.context.coverage.photos + ' photos. I cannot see their contents here.'
    : rows.length ? 'Compare the matches in Things and check a distinguishing detail from another angle.'
    : facts.index.length ? 'I couldn’t connect this request to a specific tag. Which category in the list should I check?'
    : 'No matching tag in this list. Try a closer view. A missing tag cannot establish absence.'
  return answer(['I can verify the tag counts only. Sightings can repeat.', ...rows, hint].join('\n'))
}

// Only strip a walk or scene description from an explicit request for
// live tag counts. A filter, correction or numeric report must stay intact.
function liveCountRequest(query: string) {
  const [context, ask, extra] = query.split('. ')
  if (!ask || extra !== undefined || !/^(?:how many|count) .+ (?:tags|sightings|detections)\b/.test(ask)) return query
  if (/\b(?:only|except|filter|exclude|ignore|without|yesterday|last|never|not)\b/.test(context)) return query
  const walk = /^(?:i|we) (?:walked|went|passed) (?:[a-z]+ ){0,5}(?:once|twice|again)$/.test(context)
  const background = /^(?:there is (?:an?|one) [a-z ]{1,36}|one of the [a-z]+ is (?:a|an) [a-z]+)$/.test(context)
  const revisit = /^(?:i|we|a [a-z]+) revisited the (?:[a-z]+ ){1,4}(?:once|twice|again)$/.test(context)
  return walk || background || revisit ? ask : query
}

const attributedCount = new RegExp('^(?:a |my |our |the )?[a-z]+ (?:thinks|reports|mentioned|says) (?:there (?:are|is) )?' + number + ' ([a-z ]{1,54})$')
function reviewSubset(request: string) {
  const single = /^how many (?:confirmed|unflagged) ([a-z ]{1,54}) (?:tags|sightings|detections)(?: are there)?(?:, ignoring guesses)?\??$/.exec(request)
  if (single) return single
  const statuses = /^how many ([a-z ]{1,54}) (?:tags|sightings|detections) are (?:flagged|marked for review|tentative) and how many are unflagged\??$/.exec(request)
  if (statuses) return statuses
  // An explicit request for tag status uses the live list, even when
  // someone else reported a count. Never silently drop a filter.
  const parts = request.split('. ')
  if (parts.length > 2) return
  const split = /^(?:give|show|report) (?:the )?(?:(?:confirmed|unflagged) and (?:tentative|flagged)|(?:tentative|flagged) and (?:confirmed|unflagged)) ([a-z ]{1,54}) (?:tags?|sightings?|detections?)(?: counts?)?(?: separately)?[?.!]*$/.exec(parts.at(-1)!)
  if (split && parts.length === 2) {
    const reported = attributedCount.exec(parts[0])
    if (!reported || !requestedKind(reported[1]) || requestedKind(reported[1]) !== requestedKind(split[1])) return
  }
  return split
}

/** Consume the whole count request. A qualifier after the noun matters just
 * as much as one before it ("chairs that are red", "apples do I need"). */
function countSubject(query: string) {
  const follow = /^what about now for ([a-z ]{1,64}) only[?!.]*$/.exec(query)
  if (follow && requestedKind(follow[1])) return follow[1]
  const request = query.replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
    .replace(/[.?!] (?:please )?(?:answer|respond)(?: with)? (?:just )?(?:a |the )?(?:number|count)(?: only)?$/, '')
    .replace(/^what does (?:the |this )?scan say about /, '')
    .replace(/^(?:please |(?:can|could|would) you (?:please )?)?/, '')
    .replace(/^(?:use scene_inventory to )?(?:check |tell me )?/, '')
  const count = /^(?:how many|count(?: the)?|(?:what is the )?number of) (.+)$/.exec(request)
  if (!count) return
  // The same evidence covers both the total and the number to review.
  return count[1]!
    .replace(/ there are$/, '')
    .replace(/ appear as (?:detections|sightings|tags)$/, '')
    .replace(/ (tags?|detections?|sightings?) (?:are (?:still )?flagged|(?:still )?need checking)$/, ' $1')
    .replace(/[.?!] suggest a view for inspecting them$/, '')
    .replace(/ and how many (?:still )?(?:need (?:review|checking|a second look)|are flagged)$/, '')
    .replace(/ (?:so far|now|in this (?:scan|walk))$/, '')
    .replace(/ (?:are there|(?:still )?need review|(?:were|have been) (?:detected|scanned|seen)|have (?:i|we|you) (?:detected|scanned|seen)|did (?:i|we|you) (?:detect|scan|see)|do (?:i|we) have)$/, '')
}

export function mentionedKinds(text: string) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? []
  const found = new Set<string>()
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(4, words.length - i); n > 0; n--) {
      // A bare modal verb is not an object reference.
      if (n === 1 && words[i] === 'can' && !/^(?:a|the|one|this|that|each)$/.test(words[i - 1] ?? '')) continue
      const match = requestedKind(words.slice(i, i + n).join(' '))
      if (!match) continue
      found.add(match)
      i += n - 1
      break
    }
  }
  return found
}

/** A house is a label a scan can have. "In my house" is where the chairs are. */
const withoutWhereabouts = (text: string) => text.replace(/\b(?:in|inside|around|throughout) (?:my|our|the|this) (?:whole )?house\b/gi, ' ')

const aboutThePlace = /\b(?:rooms|floors|scans)\b|^\W*what(?:'s|’s| is| are| do (?:i|we) have)\b.*\b(?:in|inside|around) (?:my|our|the|this) (?:whole )?(?:house|home|place)\b/i

/** History may identify a subject, never supply its count or assert it exists.
 * Stop at a topic switch or ambiguous reference. Ignore assistant claims.
 * `questions` runs from the one that named the kind to the latest: "it" can be the red one that was asked for.
 * `subjectOf` (described.ts `describedSubject`) says which kind a question is about where it names two. */
export function followUp(task: SceneTask, question: string, history: Message[],
  subjectOf: (question: string) => { kind?: string; back: boolean } | undefined = () => undefined): { kind: string; questions: string[] } | undefined {
  /** The kind a question is about: undefined for none of its own, and null where it can't be told. */
  const about = (text: string) => {
    const kinds = mentionedKinds(withoutWhereabouts(text))
    if (!kinds.size) return
    const subject = subjectOf(text)
    if (subject?.back) return
    return kinds.size === 1 ? [...kinds][0]! : subject?.kind ?? null
  }
  const questions: string[] = []
  if (!refersToPriorKind(question) || about(question) !== undefined) return
  for (const message of history.slice().reverse()) {
    if (message.role !== 'user') continue
    const topic = taskFor({ question: message.content, history: [] })
    if (topic !== 'overview' && topic !== task) return
    const kind = about(message.content)
    questions.unshift(message.content)
    if (kind !== undefined) return kind === null ? undefined : { kind, questions }
    // An older kind is not what "they" means after a question about the house. "And in my house?" is still about it.
    if (!refersToPriorKind(message.content) && aboutThePlace.test(message.content)) return
  }
}

export const followUpKind = (task: SceneTask, question: string, history: Message[]) => followUp(task, question, history)?.kind

export const asksForChanges = (text: string) =>
  /\b(what(?:'s| has)? changed|what(?:'s| is) different|changes since|compare (?:the |these |both )?(?:two )?(?:walks|scans|rescans))\b/i.test(text)

/** Summarize only the two already-selected inputs. Combined Place counts
 * de-duplicate across walks and therefore cannot be used as a baseline. */
export function compareScans(world: WorldProject, inputs: readonly ScanInput[]): EvidenceAnswer {
  const ordered = inputs.map(input => ({ input, time: Date.parse(input.scan.capturedAt ?? '') }))
    .sort((a, b) => a.time - b.time)
  const [older, newer] = ordered
  if (ordered.length !== 2 || !older || !newer || !(older.time < newer.time)) {
    return answer('Select two saved scans with distinct capture times to compare their recorded labels.')
  }
  const counts = (input: ScanInput) => new Map(sceneForTask(world, [input]).index
    .filter(row => row.kind !== 'object').map(row => [row.kind, row.count]))
  const first = counts(older.input)
  const last = counts(newer.input)
  const changed = [...new Set([...first.keys(), ...last.keys()])].filter(kind => first.get(kind) !== last.get(kind))
  const changes = changed.slice(0, 6).map(kind => kind + ' ' + (first.get(kind) ?? 0) + ' → ' + (last.get(kind) ?? 0))
  const summary = changes.length ? 'Positioned label counts, earlier → later\n' + changes.join('\n') +
    (changed.length > 6 ? '\nOther categories changed too.' : '') : 'No differences in the available named label counts.'
  return answer(summary + '\n\nCoverage and labels can differ between scans. This cannot establish whether anything moved, appeared or disappeared.')
}

function needsReview(facts: SceneFacts) {
  const flagged = facts.index.filter(row => row.uncertain).sort((a, b) => b.uncertain - a.uncertain)
  const list = flagged.slice(0, 5).map(row => row.kind + ' · ' + row.uncertain + ' of ' + row.count)
  const prefix = list.length ? 'Check these labels first\n' + list.join('\n') +
    (flagged.length > 5 ? '\nMore labels need review.' : '') + '\n\n' : 'No matches are flagged in this list. '
  const partial = 'coverage' in facts.context && facts.context.inventory.truncated ? 'The list is partial. ' : ''
  return answer(prefix + partial + 'A scan can still miss items or count them twice.')
}

// Consume every requested noun. Never guess a combined count when a name
// is missing, qualified by a property, or outside the supported vocabulary.
function reviewGroup(query: string) {
  const subjects = /^(?:please )?how many (.+?) (?:are (?:still )?flagged|(?:still )?need (?:review|checking|a second look))(?: in total| altogether| now)?[?.!]*$/i.exec(query)?.[1] ??
    /^(?:please )?(?:how many|count(?: the)?) (.+? (?:tags?|sightings?|detections?))(?: are there)?(?: in total| altogether| now)?[?.!]*$/i.exec(query)?.[1]
  if (!subjects) return
  const words = subjects.toLowerCase().split(/, *(?:and )?| and /).map(word => word.replace(/ (?:tags?|sightings?|detections?)$/, ''))
  if (words.length < 2 || words.length > 6) return
  const kinds = words.map(requestedKind)
  if (kinds.every(kind => kind !== undefined)) return [...new Set(kinds)]
}

function groupBreakdown(facts: SceneFacts, query: string, previous?: string) {
  if (!('coverage' in facts.context)) return
  const follow = /^(?:give me |show me )?(?:only )?(?:the |a )?(?:per-category )?breakdown of flagged (?:versus|vs\.?) total[.!?]*$/.test(query)
  const kinds = reviewGroup(follow ? previous ?? '' : query)
  if (!kinds) return
  const rows: SceneFacts['index'][number][] = []
  for (const kind of kinds) {
    const row = lookupKind(kind, name => facts.index.find(item => item.kind === name))
    if (!row) return answer('No “' + kind + '” match in this list. I cannot give a combined count. Check that label from another angle.')
    if (!rows.includes(row)) rows.push(row)
  }
  const flagged = rows.reduce((n, row) => n + row.uncertain, 0)
  const total = rows.reduce((n, row) => n + row.count, 0)
  const scope = facts.context.inventory.truncated ? 'Partial list. ' : ''
  const summary = follow ? '' : flagged + ' of ' + total + ' sightings flagged. Sightings can repeat.\n'
  return answer(scope + summary + rows.map(row => row.kind + ' · ' + row.uncertain + ' flagged of ' + row.count + ' total').join('\n'))
}

/** What no scan can settle, whatever a label or a description says. */
export function boundsFor(task: SceneTask, query: string) {
  if (task === 'garden' && /\b(species|identify (?:it|them|this plant)|what kind of plant)\b/.test(query))
    return 'A plant label cannot establish the species. Photograph the whole plant and take a close-up of both sides of a leaf or frond for a separate identification check.'
  if (task === 'fort' && /\b(weight|hold|support|stable|safe|climb)\b/.test(query))
    return 'The scan cannot tell what can support weight. Check the materials and supports in person and keep a way out clear.'
  if (task === 'remodel' && /\b(remove|demolish|knock down|load[- ]bearing|wiring|plumbing)\b/.test(query))
    return 'A scan cannot identify load-bearing walls or hidden utilities. Verify plans and consult a qualified professional before making changes.'
  if (task === 'party' && /\b(capacity|fit|occupancy|clearance|how many (?:guests|people))\b/.test(query))
    return 'Furniture labels cannot establish guest capacity or clearance. Count actual places to sit and measure the paths and exits in person.'
  if (task === 'recipes' && /\b(edible|eat|safe|spoiled|fresh|allerg\w*)\b/.test(query))
    return 'The scan cannot verify edibility, freshness or allergens. Check the ingredients in person and confirm dietary restrictions before choosing a recipe.'
  return null
}

/** A closed ingredient list comes from an explicit user statement, never
 * from a tag. Do not invite the model to supply unlisted pantry staples. */
function closedRecipe(query: string) {
  const list = /\bi (?:can )?confirm only ([a-z ,]+)[.!?](?:\s|$)/.exec(query)?.[1]
  if (!list || !/\b(?:recipe|dish|cook|make|prepare)\b/.test(query)) return
  const items = [...new Set(list.split(/\s*(?:,\s*(?:and\s+)?| and )\s*/).filter(Boolean))]
  const base = items.find(item => ['pasta', 'rice', 'noodles'].includes(item))
  const vegetables = items.filter(item => ['tomato', 'tomatoes', 'onion', 'carrot', 'pepper', 'broccoli'].includes(item))
  if (base && vegetables.length && vegetables.length === items.length - 1) {
    return answer('Chop the ' + vegetables.join(' and ') + ' and simmer until soft in a little water. Cook the ' +
      base + ' in water according to its package, then fold in the vegetables. Is cooking water available?')
  }
  return answer('I don’t have a recipe I can verify against just that list. Which ingredients are ready to use, and is cooking water available?')
}

/** In replay even a small, correct count attracted invented details, and a
 * model guessed a clearance from the word 'heater'. Keep these replies tied
 * to observed labels. See docs/operations/SCENE_COMPANION.md. */
export function evidenceAnswer(facts: SceneFacts, question: string, focus?: string, history: Message[] = []): EvidenceAnswer | null {
  const index = facts.index
  const query = question.toLowerCase().trim()
  if (facts.context.task === 'workshop') {
    const notes: string[] = []
    const check = (kinds: string[], prompt: string) => {
      const labels = index.filter(row => kinds.includes(row.kind)).map(row => row.kind + (row.uncertain ? ' (check tag)' : ''))
      if (labels.length) notes.push(labels.join(', ') + ' — ' + prompt)
    }
    check(['heater', 'oven', 'fireplace', 'stove'], 'Check what is close to the heat source against the equipment instructions.')
    check(['power strip', 'cable', 'extension cord', 'cord', 'outlet', 'battery', 'charger'],
      'Check the condition of the equipment and how it is connected.')
    check(['paint', 'paint can'], 'Read the container label and verify storage conditions in person.')
    check(['door', 'doorway', 'exit'], 'Check that the exit is accessible.')
    if (!notes.length) notes.push('I have no specific matches to check. Inspect heat sources, electrical equipment, stored materials and exits in person.')
    const title = /\bsafe\b/.test(query) ? 'I can’t verify fire safety from a scan. Check these possible matches in person.' : 'Possible labels to check in person'
    return { answer: [title, ...notes,
      'A scan cannot verify distances, contents, equipment condition or fire safety. Ask a qualified professional to assess the site.'].join('\n\n'),
      mode: 'evidence' as const, toolsUsed: [] }
  }
  if (facts.context.task === 'recipes' && /\bonly (?:the )?ingredients i confirm\b/.test(query)) {
    const food = new Set(['apple', 'banana', 'orange', 'egg', 'flour', 'tomato', 'potato', 'pepper', 'lemon', 'lime',
      'avocado', 'cheese', 'pasta', 'rice', 'milk', 'bread', 'garlic', 'salad', 'carrot', 'broccoli', 'onion'])
    const labels = index.filter(row => food.has(row.kind)).slice(0, 8)
      .map(row => row.kind + (row.uncertain ? ' (check tag)' : ''))
    return answer((labels.length ? 'Possible ingredients\n' + labels.join(', ') + '\n\n' : '') +
      'Which ingredients have you checked and want to use? Include any allergies or dietary restrictions. A tag cannot confirm freshness or edibility.')
  }
  const limit = boundsFor(facts.context.task, query)
  if (limit) return answer(limit)
  if (facts.context.task === 'recipes') {
    const recipe = closedRecipe(query)
    if (recipe) return recipe
  }
  const live = 'coverage' in facts.context ? facts.context : null
  const reported = !!live && reportTask(question, history)
  if (live) {
    if (requiresDemonstration(question)) return answer(demonstrationCheck)
    // These questions depend on observations not present in the live summary.
    // A matched tag can still help people check the underlying object.
    const calculation = reportedCalculation(question, history) ?? reportedInterval(question, history)
    if (calculation) return answer(calculation)
    const previous = history.findLast(m => m.role === 'user')?.content
    if (/\bcompare\b.*\b(?:counts?|flags?|sightings?|tags?)\b.*\b(?:message|turn|question)\b/.test(query)) {
      // Past messages can scope the subject, never supply a baseline count.
      const kinds = mentionedKinds(query)
      const subjects = kinds.size ? kinds : mentionedKinds(previous ?? '')
      const rows = index.filter(row => subjects.has(row.kind))
      return answer(['I have only the current tag snapshot. A previous chat reply is not a saved scan.',
        ...rows.slice(0, 6).map(row => row.kind + ' · ' + row.uncertain + ' flagged of ' + row.count + ' sightings'),
        'Compare two saved scans or provide both sets of counts.'].join('\n'))
    }
    const check = recallReport(question, history) ?? liveCheck(query, previous)
    if (check) return answer(check)
    const breakdown = groupBreakdown(facts, liveCountRequest(query), previous)
    if (breakdown) return breakdown
    const missing = missingInput(query, previous)
    if (missing) return answer(missing)
    const inventory = inventoryPlan(live.inventory, question, previous)
    if (inventory) return answer(inventory)
    const note = reportedCount(question)
    if (note) return answer(note)
    // A short handoff separates a check reported by this user from a label
    // still needing a look. Never promote a statement from history to fact.
    const statement = /^(I (?:checked|measured|inspected) [a-z ]{3,90})\. (?:give me|write|draft|make) (?:a )?(?:two-line |short )?(?:[a-z]+ )?note with (?:the |an )?open question[.!]?$/i.exec(question)
    if (statement) {
      const pending = index.find(row => row.uncertain && row.kind !== 'object')
      return answer('You reported “' + statement[1] + '”.\n' + (pending
        ? 'Still to check — is the tentative ' + pending.kind + ' label accurate?'
        : 'Still to check — which detail should we verify in person?'))
    }
    // A flag is attached to a sighting. Separating flagged and unflagged
    // sightings is valid. Neither total proves identity, repair or removal.
    const split = /^(?:(?:i|we|[a-z ]{1,35} and i) tagged [a-z]{2,22}\. )?(?:split|separate|break down) (?:the )?([a-z ]{1,44}) (?:tags?|sightings?|detections?)(?: counts?)? by (?:review|flag) status[.!?]?$/.exec(query)
    const subject = split && requestedKind(split[1])
    if (subject || /\b(?:how many (?:review )?flags (?:remain|are left)|separate .*\b(?:no review flag|unflagged)|breakdown of (?:the )?(?:review )?flags)\b/.test(query)) {
      const kinds = subject ? new Set([subject]) : mentionedKinds(query)
      const scoped = kinds.size ? index.filter(row => kinds.has(row.kind)) : index
      const lines = scoped.slice(0, 6).map(row => row.kind + ' · ' + row.uncertain + ' flagged · ' +
        (row.count - row.uncertain) + ' unflagged · ' + row.count + ' total')
      const partial = live.inventory.truncated || scoped.length > lines.length
      return answer([partial ? 'Sightings in this partial list' : 'Sightings in this list',
        ...(lines.length ? lines : ['No matching review counts here.']),
        'Sightings can repeat. A flag change cannot establish a repair or confirm identity.'].join('\n'))
    }
    if (/\b(?:stop looking|stop searching|rule out|prove (?:that )?(?:someone|it was removed))\b/.test(query)) {
      const first = query.split(/,?\s+and\s+(?:can|could|should|may) (?:i|we)\b/)[0]!
      const request = /\bhow many (.+)$/.exec(first)
      const names = [...mentionedKinds(request?.[1] ?? '')]
      const row = names.length === 1 && index.find(item => item.kind === names[0])
      const summary = request && first !== query
        ? row ? row.kind + ' · ' + row.uncertain + ' of ' + row.count + ' sightings flagged for review. '
          : names.length ? 'I have no matching review count. ' : needsReview(facts).answer + ' '
        : ''
      return answer(summary + 'A missing tag cannot prove absence or removal. Check the area from another angle and compare the actual objects.')
    }
    if (/\b(?:least (?:sure|certain|confident)|which (?:tags|labels) (?:still )?need (?:checking|review))\b/.test(query))
      return needsReview(facts)
    if (/\b(?:change sides|changed sides|viewpoint change|swapped places|moved since)\b/.test(query))
      return answer('I cannot distinguish a change of viewpoint from object movement here. Compare two saved scans aligned to the same fixed point.')
    if (/\b(?:same (?:object|item) (?:in|seen)|tags? (?:be|refer to) the same|check for duplicates|could .+ be the same)\b/.test(query))
      return answer('Sightings can repeat. Use Things to inspect each tag, then capture both positions in one view. Check a distinguishing feature before merging any records.')
    if (/\b(?:combine|merge) (?:them|these|those|the (?:tags|items|objects))\b/.test(query))
      return answer('In the saved editor, a merge hides one tag and keeps its link to the surviving tag in that scan. Review the pair before confirming. Undo can reverse the merge. I have changed nothing.')
    if (/\b(?:hiding spot|clue (?:for|to) find(?:ing)?)\b/.test(query))
      return answer('Here’s a clue without guessing a location. “Find my name among the tags, then follow my highlight.” Check the match in Things first.')
    if (!reported && /\b(?:which|mine|identify|whose)\b/.test(query) && /\b(?:color|colour|blue|red|green|yellow|black|white|purple|pink|orange)\b/.test(query))
      return answer('These tags do not establish color or ownership. Use Things to inspect each match and compare a distinctive detail in person.')
    if (/\b(?:is|are|was)\b.*\b(?:running|switched on|turned on|powered on|still hot)\b/.test(query))
      return answer('Tags cannot show the current operating state. Check the controls and indicators directly.')
    if (!reported && /\b(?:posted|noticeboard|what time|without guessing from the clock)\b/.test(query))
      return answer('I have no readable text or schedule in this summary. Take a straight-on photo of the whole notice and a close-up of the date and time. Verify the wording before relying on it.')
  }
  if (live && facts.context.task === 'party' && /\b(?:party of|guests?|people|seating)\b/.test(query) && /\b(?:move|rearrange|seat)\b/.test(query)) {
    const labels = index.filter(row => ['sofa', 'chair', 'stool', 'table', 'bench', 'couch'].includes(row.kind))
    return answer((labels.length ? 'Check the possible ' + labels.map(row => row.kind).join(', ') + ' tags. ' : '') +
      'Which items are actually movable? Measure the furniture, open floor and paths to exits, and count usable seats before planning for guests.')
  }
  if (live && facts.context.task === 'remodel' && /\bwhat (?:should|do|must) (?:i|we) measure\b/.test(query)) {
    const checks = index.filter(row => row.uncertain).slice(0, 4).map(row => row.kind)
    if (checks.length) return answer('Verify these tentative tags first — ' + checks.join(', ') + '. ' +
      'Measure each opening, wall length, floor area and ceiling height on site before ordering. Tags provide no dimensions. ' + live.coverage.next)
  }
  if ('readiness' in facts.context && facts.context.readiness.unverifiedEdges &&
      /\b(?:gaps?|missed|missing|rescan|scan (?:next|again)|verify (?:the )?(?:plan|walls?))\b/.test(query)) {
    return answer('Open the floor plan and check the dashed orange edge. Capture both ends and include the floor junction. ' +
      'Save the new walk, then compare the wall against the original before relying on the outline.')
  }
  if (/\b(?:can (?:i|we) (?:conclude|assume)|does (?:this|that) mean)(?: that)? (?:there (?:are|were) (?:none|no\b)|nothing\b)/.test(query))
    return answer('Missing tags cannot establish absence. Check the area from another angle and review the photos.')
  if (live && /\b(?:how many (?:met(?:er|re)s?|feet|inches|cm|mm) apart|distance between|how far apart)\b/.test(query))
    return answer('I have no measured distance between those objects. Measure the gap between two points in the same scaled room, or check it in person.')
  if (live && /\bhow far (?:was|did|has|is)\b/.test(query))
    return answer('This live summary has no measured distance. Check the scale and compare two aligned saved scans to measure a change.')
  if (live && /\b(?:does|can|will|would)\b.+\bfit (?:in|into|through|inside|under)\b/.test(query))
    return answer('I can’t verify a fit from tags. Measure the object, the opening and the space to turn before moving it.')
  if (live && /\b(?:move[ds]?|shift(?:ed)?|chang(?:e|ed))\b.*\b(?:previous|last|earlier|prior) (?:visit|walk|scan)\b/.test(query))
    return answer(movementLimit)
  if (live && !reported) {
    if (/^(?:where (?:is|are|was|were)|is|are|was|were)\b[^?.!]{1,96}\b(?:relative to|(?:north|south|east|west|(?:north|south)[ -]?(?:east|west)|left|right|in front) of)\b/.test(query))
      return answer(bearingLimit)
    if (/^(?:did|has|have|was|were) (?:the |this |that |those |these )?(?:[a-z]+ ){1,4}(?:move|moved|shift|shifted|change position|changed position)\??$/.test(query))
      return answer(movementLimit)
  }
  if (/\b(?:am i holding|i(?:'m| am) holding|in my (?:(?:left|right) )?hands?)\b/.test(query)) {
    const held = live?.spatial?.held
    return answer(held ? 'You marked ' + held + ' as held. I can’t verify your grip or which hand.'
      : 'I can’t tell what you’re holding. A visible tag does not show that it’s in your hand.')
  }
  if (facts.context.task === 'fort' && /\b(build|make|plan|start|set up|put together)\b/.test(query)
      && /\bfort\b/.test(query) && !/\b(how many|count|confirm(?:ed)?)\b/.test(query)) {
    const materials = index.filter(row => ['blanket', 'pillow', 'sheet', 'cushion'].includes(row.kind))
    const check = materials.filter(row => row.uncertain)
    if (check.length) {
      const options = materials.filter(row => row.count > row.uncertain).map(row => row.kind)
      return { ...answer('First, check these tentative tags before using anything — ' +
        check.map(row => row.kind).join(', ') + '. ' +
        (options.length ? 'Other sightings to check for a soft base — ' + options.join(', ') + '. ' : '') +
        'Start with a low outline on the floor and leave a clear way out. Which materials do you actually have?'),
        kind: check[0]!.kind, toolsUsed: ['find_kind'] }
    }
  }
  // A live inventory supplies categories, never the spatial relations between them.
  if (live && !reported && /\b(?:is|are|was|were|whether)\b.*\b(?:in|inside|under|behind|above|below|beside|next to|on top of)\b/.test(query)) {
    const kinds = mentionedKinds(query)
    if (kinds.size >= 2) {
      const check = index.filter(row => kinds.has(row.kind) && row.uncertain).map(row => row.kind)
      return answer('I can’t tell where one item is relative to another from live tag counts.' +
        (check.length ? ' Check the uncertain tag' + (check.length > 1 ? 's' : '') + ' first — ' + check.join(', ') + '.' : '') +
        ' Look at both items together and check their positions in person.')
    }
  }
  if (/\b(model|serial|part) numbers?\b/.test(query))
    return answer('This summary contains no product numbers. Check the label on the item and record its identifier separately.')
  const suppliedUnits = reported && /\b\d+(?:\.\d+)? *(?:mm|cm|m|ft|inches|feet|met(?:er|re)s?)\b/i.test(question)
  if (live && !suppliedUnits && (/\b(width|height|length|how (?:wide|tall))\b/.test(query) ||
      (/\bhow long\b/.test(query) && !/\bhow long (?:ago|until|before|since|did|will|does|would|have|has|was i|were we)\b/.test(query) &&
        !/\bhow long\b[^?.!]*\b(?:wait|duration|time|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/.test(query))))
    return answer('This live summary contains no dimensions. Measure the opening or object in person before relying on its size.')
  if (/\bwhat if (?:the |that )?.+ (?:tag|label) is wrong\b/.test(query)) {
    const kinds = mentionedKinds(query)
    const match = kinds.size === 1 && index.find(row => kinds.has(row.kind))
    if (match) return {
      answer: 'Leave “' + match.kind + '” out of the plan until you can confirm the label. Check it from a different angle and review the tag.',
      kind: match.kind, mode: 'evidence', toolsUsed: ['find_kind'],
    }
  }
  if (live && asksForChanges(query)) {
    return answer('I only have the current walk snapshot. ' + live.coverage.next +
      ' Compare two saved scans to check how the recorded labels changed.')
  }
  if (/^(what (?:did you miss|is missing|should i (?:re)?scan next)|missed (?:objects?|items?|labels?)|coverage gaps?)\b/.test(query)) {
    return answer('A missing label cannot tell me what was missed. ' + (live?.coverage.next ??
      'Compare the photos with positioned objects and photograph obscured areas from another angle.'))
  }
  if (/\b(?:which|what) (?:objects?|items?|labels?|tags?|ones|detections)\b.*\b(?:uncertain|dubious|wrong|review|check|another angle|unsure|suspect)\b/.test(query) && !focus)
    return needsReview(facts)
  // A repeat sighting can be the same animal or item. Never turn a request
  // to review one category into a claim about the number of individuals.
  if (live) {
    const request = /^(?:please )?(?:help me )?(?:review|record|check) (?:the |my )?(.+?)(?: before i return them| without (?:double[- ]counting|counting .+ twice))?[.!?]*$/.exec(query)
    const subject = request?.[1]?.replace(/ in (?:the|my) garden$/, '')
    const requested = subject && requestedKind(subject)
    const row = requested && lookupKind(requested, name => index.find(item => item.kind === name))
    if (row && (row.uncertain || row.count > 1)) {
      const flags = row.uncertain === 1 ? '1 needs review.' : row.uncertain + ' need review.'
      return { answer: 'I see ' + row.count + (row.count === 1 ? ' tag' : ' tags') + ' for “' + row.kind + '”. ' +
        flags + ' These sightings can repeat. Use Find to compare the matches before recording a count.',
        mode: 'evidence', toolsUsed: ['find_kind'], kind: row.kind }
    }
  }
  // "Confirmed" is sometimes used to exclude flagged guesses. There
  // is no verified-object count here, only the review status of each tag.
  const request = live ? liveCountRequest(query) : query
  const subset = live && reviewSubset(request)
  const noun = subset ? subset[1] : countSubject(request)
  if (!noun) return null
  const pronoun = /^(?:of )?(?:them|these|those|these ones|those ones|now)$/.test(noun)
  const kind = pronoun ? focus : requestedKind(live
    ? noun.replace(/ (?:sightings?|detections?|tags?)(?: in (?:the )?current (?:walk|scan))?$/, '') : noun)
  const surface = /^(wall|ceiling|floor)(?: planes?|s)?$/.exec(pronoun && focus ? focus : noun)?.[1]
  if (live && surface && !subset) {
    const { planes, next } = live.coverage
    if (!planes) return answer('I don’t have live plane counts. ' + next)
    const count = surface === 'wall' ? planes.walls : surface === 'ceiling' ? planes.ceilings : planes.floors
    const hint = count ? 'One surface can produce several planes. This does not establish room closure.'
      : 'The surface may still be there. ' + next
    return answer('This walk has detected ' + count + ' ' + surface + (count === 1 ? ' plane. ' : ' planes. ') + hint)
  }
  if (!kind) return pronoun ? answer('Which label do you mean? Name one category to check its current count.') : null
  const match = lookupKind(kind, name => index.find(row => row.kind === name))
  if (!match) {
    if ('dimensions' in facts.context && facts.context.inventory.photoCluesOnly.includes(kind))
      return answer('“' + kind + '” appears only as a photo clue. I cannot count it as a positioned object. Review the photos.')
    // A headset sends no tags while tracking is lost, so an empty list then
    // says nothing about the room. A list kept from before the loss can still
    // answer, but a new angle only helps once tracking is back.
    const lost = live && !live.coverage.tracking
    if (lost && !index.length) return answer('Tracking is lost, so I have no live tags to count. ' + live.coverage.next)
    const partial = live?.inventory.truncated ? ' The live list is partial.' : ''
    return answer('There is no “' + kind + '” match in the current list.' + partial + ' It may have been missed. ' +
      (lost ? 'Recover tracking first, then try another angle.' : 'Try another angle.'))
  }
  if (live && subset) {
    const scope = live.inventory.truncated ? 'Partial list. ' : ''
    return { ...answer(scope + 'For “' + match.kind + '” I have ' + (match.count - match.uncertain) +
      ' unflagged and ' + match.uncertain + ' for review out of ' + match.count +
      (match.count === 1 ? ' sighting.' : ' sightings.') + ' Unflagged tags can repeat and cannot confirm a physical count.'),
      kind: match.kind, toolsUsed: ['find_kind'] }
  }
  const description = live
    ? (live.inventory.truncated ? 'The live list is partial. ' : '') + 'Live detections can repeat the same item.'
    : 'These are positioned objects. Walks can overlap.'
  const matches = match.count === 1 ? '1 match' : match.count + ' matches'
  const review = match.uncertain === 1 ? '1 needs review.' : match.uncertain + ' need review.'
  return { answer: 'I found ' + matches + ' for “' + match.kind + '”. ' + review + ' ' + description +
    ' Use Find to inspect the matches.', mode: 'evidence' as const, toolsUsed: ['find_kind'], kind: match.kind }
}
