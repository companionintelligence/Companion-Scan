// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
type Guide = 'oscar' | 'june' | 'iris'
import { honestReply } from './honestReply.ts'
import { urgentReply } from './urgentReply.ts'
import { analyzeAlignment } from '../visit-alignment.ts'
import { answerVisitQuestion, visitPrompts } from './visitQuestions.ts'
import {
  alignmentSummary,
  changeText,
  distanceText,
  isUploadTime,
  roomLabel,
  uploadNotice,
  usesUploadTimes,
  type Comparison,
  type Observation,
  type Visit,
} from './spatialVisits.ts'

export type { Guide }

export type Turn = {
  id: string
  guide: Guide
  question: string
  answer: string
  objectId: string | null
  record: 'a' | 'b'
}

type Reply = Pick<Turn, 'answer' | 'objectId' | 'record'>
type Focus = { objectId: string | null; record: Turn['record'] }
type Landmark = Comparison['changes'][number]
// A local-only marker avoids interpreting quoted text, labels or repeated replies
// as new requests. It never gets copied into a turn or sent to Memory.
const unknown = Symbol('unresolved room question')

export function needsInterpretation(reply: Reply) {
  return unknown in reply
}

const names = { oscar: 'Oscar', june: 'June', iris: 'Iris' }
const invitation = {
  oscar: 'Let’s walk through the room. Which two points would you pass between?',
  june: 'Pick a landmark. We can check one record, then the other.',
  iris: 'Pick a point. How far apart do you think its two marks are?',
}

function words(input: string) {
  return (
    input
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ')
}

function request(input: string) {
  return words(input)
    .replace(/^(?:(?:hey|hi|hello|okay|ok|please|oscar|june|iris|and|so|then|can you|could you|would you) )+/, '')
    .replace(/ please$/, '')
}

// Compare whole words, never partial IDs. Retain collisions so "handle" can't silently select
// the wrong one. An exact name takes precedence over a partial match for the same words.
function vocabulary(pair: Comparison) {
  const allowed = new Map(pair.changes.map((c) => [c.objectId, c]))
  const phrases = new Map<string, Set<Landmark>>()
  const terms = new Map<string, Set<Landmark>>()
  const add = (index: typeof phrases, key: string, item: Landmark) => {
    if (!index.has(key)) index.set(key, new Set())
    index.get(key)!.add(item)
  }
  for (const observation of [...pair.before.objects, ...pair.after.objects]) {
    const item = allowed.get(observation.objectId)
    if (!item || !observation.confirmed) continue
    const name = words(observation.label)
    add(phrases, name, item)
    for (const word of name.split(' ')) add(terms, word, item)
  }
  const aliases = new Map([
    ['fridge', 'refrigerator'],
    ['tap', 'faucet'],
  ])
  return (text: string) => {
    const tokens = text.split(' ')
    const found = new Set<Landmark>()
    let ambiguous = false
    for (let i = 0; i < tokens.length; i++) {
      const word = tokens[i]
      if (word.length < 2 || /^(?:my|our|the|this|that|in|on|by|is|of|at|it|to|for|and|from)$/.test(word)) continue
      let matches = terms.get(word) ?? terms.get(aliases.get(word) ?? '')
      if (!matches) continue
      let phrase = ''
      for (let j = i; j < tokens.length && phrase.length <= 160; j++) {
        phrase = phrase ? phrase + ' ' + tokens[j] : tokens[j]
        const exact = phrases.get(phrase)
        if (exact) {
          matches = exact
          i = j
        }
      }
      if (matches.size > 1) ambiguous = true
      else found.add([...matches][0])
    }
    return { ambiguous, items: [...found] }
  }
}

function note(input: string) {
  const text = input.trim().replace(/^(?:(?:hey|hi|oscar|june|iris|please)[, ]+)+/i, '')
  if (text.endsWith('?')) return
  if (/^(?:i (?:prefer|like|love|usually|always|keep)|my favou?rite)\b/i.test(text)) return text
  return text.match(/^(?:remember|make a note|note|keep in mind)(?: that)?[ ,:]+(.+)$/i)?.[1]
}

function dateOf(visit: Visit) {
  const date = new Date(visit.observedAt).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  return (isUploadTime(visit) ? 'was uploaded on ' : 'is dated ') + date + ' UTC'
}

// Two points in one registered visit are a straight-line separation. Neither walking distance,
// edge clearance nor a comparison across different coordinate frames follows from it.
export function separation(visit: Visit, a: Observation, b: Observation) {
  if (!visit.aligned || !visit.frameId || !a.confirmed || !b.confirmed || !a.positionM || !b.positionM) return null
  const [x, y, z] = a.positionM
  const [u, v, w] = b.positionM
  return Math.hypot(x - u, y - v, z - w)
}

export function spacing(visit: Visit, record: string, a: Observation, b: Observation, gap: number, guide: Guide) {
  const limits =
    a.accuracyM === null || b.accuracyM === null
      ? 'Measurement accuracy is unknown.'
      : 'The combined error bound is ' + distanceText(a.accuracyM + b.accuracyM) + '.'
  const between =
    'In ' + record + ', the marks for ' + a.label + ' and ' + b.label + ' are ' + distanceText(gap) + ' apart.'
  const qualify = {
    oscar: 'That’s a straight line. A walking route or a clear opening could be quite different.',
    june: 'I measured point to point. To check clearance, mark the nearest edges.',
    iris: 'Picture a thread stretched tight between the two marks. That’s the distance I measured.',
  }
  return (
    between +
    ' ' +
    limits +
    ' ' +
    qualify[guide] +
    (isUploadTime(visit) ? ' This record uses an upload time.' : '')
  )
}

/**
 * A short, local conversation over one authorized comparison. History supplies references and
 * attributed notes only. Recompute all measurements from the current records on every turn.
 */
export function replyToGuide(
  pair: Comparison,
  guide: Guide,
  prompt: string,
  history: readonly Turn[],
  focus?: Focus,
): Reply {
  const text = request(prompt)
  const last = history.at(-1)
  const prior = focus ?? last
  const previous = pair.changes.find((c) => c.objectId === prior?.objectId)
  const other = /\b(?:other|opposite) (?:record|visit|scan|upload)\b|^switch(?: records| visits)?$/.test(text)
  const explicit = text.match(
    /\b(?:record|visit|scan|upload) ([ab])\b|^(?:what about |show |in |switch to )?([ab])$/,
  )
  let record: Turn['record'] = prior?.record ?? 'a'
  if (other) record = record === 'a' ? 'b' : 'a'
  if (explicit) record = (explicit[1] ?? explicit[2]) === 'b' ? 'b' : 'a'
  const visit = record === 'a' ? pair.before : pair.after
  const which = 'record ' + record.toUpperCase()
  const respond = (answer: string, item = previous): Reply => ({
    answer,
    record,
    objectId: item?.objectId ?? null,
  })
  const safety = urgentReply(prompt)?.response ?? honestReply(prompt, names[guide])
  if (safety) return respond(safety)

  const named = vocabulary(pair)
  const { ambiguous, items } = named(text)
  const subject = items.at(-1) ?? previous
  const one = items[0]
  const uploads = usesUploadTimes(pair)
  const notice = uploads ? ' ' + uploadNotice : ''
  const landmarks = visit.objects.filter((o) => o.confirmed && pair.changes.some((c) => c.objectId === o.objectId))
  const list = landmarks
    .slice(0, 4)
    .map((o) => o.label)
    .join(', ')
  const overview = list
    ? 'In ' + roomLabel(visit) + ', ' + which + ' includes ' + list + '.'
    : 'I have no confirmed landmarks in ' + which + '.'

  if (
    /^(?:repeat(?: that| it| yourself)?|say (?:that|it) again|what did (?:you|oscar|june|iris) (?:say|tell me))$/.test(
      text,
    )
  ) {
    const who = text.match(/\b(oscar|june|iris)\b/)?.[1]
    const turn = [...history].reverse().find((t) => !who || t.guide === who)
    if (!turn) return respond('I don’t have that reply in this conversation.')
    return { answer: turn.answer, record: turn.record, objectId: turn.objectId }
  }
  if (
    /^(?:where were we|catch me up|continue|what did i ask(?: you)?|what were we (?:discussing|talking about))$/.test(
      text,
    )
  )
    return respond(
      last
        ? 'You said to ' +
            names[last.guide] +
            ', “' +
            last.question +
            '” ' +
            (previous ? 'Our focus is ' + previous.label + ' in ' + which + '.' : overview)
        : overview,
    )
  if (
    /^(?:what (?:did i (?:tell|say|mention|share)|do (?:i|you) (?:prefer|like|remember)|are my (?:notes|preferences))|do you remember|recall|read (?:back )?my note)\b/.test(
      text,
    )
  ) {
    const who = text.match(/\b(?:tell|ask|with) (oscar|june|iris)\b/)?.[1]
    const turn = [...history]
      .reverse()
      .find((t) => note(t.question) && (!who || t.guide === who) && (!one || t.objectId === one.objectId))
    if (!turn)
      return respond('I don’t have a matching note in this conversation. Say “Remember that” and tell me yours.')
    return respond(
      'You told ' +
        names[turn.guide] +
        ', “' +
        note(turn.question) +
        '” That’s your note. I can’t verify it from the scans.',
      pair.changes.find((c) => c.objectId === turn.objectId),
    )
  }
  if (note(prompt))
    return respond('I’ll treat that as your note in this conversation. The scan evidence stays separate.', subject)
  if (/^(?:hi|hey|hello|who are you|help|what can you do|how are you|oscar|june|iris)$/.test(text))
    return respond('I’m ' + names[guide] + '. ' + overview + ' ' + invitation[guide])
  if (/^(?:thanks|thank you|great|cool|ok|okay)$/.test(text))
    return respond('You’re welcome. ' + invitation[guide])
  if (ambiguous) return respond('More than one point matches. Which label do you mean? ' + overview)
  if (
    /\b(?:colou?r|photos?|images?|brand|model|material|people|who was|video|live|current|right now|today|now$|safe|hot|cold|turned on|off|open|closed|inside|contents)\b/.test(
      text,
    ) ||
    (one && /^what (?:s|is|was) in\b/.test(text))
  )
    return respond(
      'I can only check the reviewed landmarks in these two visits. I can’t establish that detail.',
      subject,
    )

  if (
    /\b(?:when|date|time|first|latest|earlier|later|most recent|order)\b/.test(text) &&
    !/\bnext time\b/.test(text)
  )
    return respond('Record A ' + dateOf(pair.before) + '. Record B ' + dateOf(pair.after) + '.' + notice, subject)

  const apart = (q: string) =>
    /\b(?:apart|between|spacing|from|distance|clearance|close to|far is|far are|next to)\b/.test(q)
  const reference = /\b(?:it|this|there|that|them|those two|they)\b/.test(text)
  let endpoints = items
  if (items.length === 1 && previous && previous !== one && reference && apart(text)) endpoints = [previous, one]
  if (
    !items.length &&
    (other || explicit || /\b(?:them|those two|they)\b/.test(text)) &&
    previous &&
    last?.objectId === previous.objectId
  ) {
    // A user can switch A → B → A on a second device. Recover the endpoints from the
    // question, never by parsing a distance or label out of the previous answer.
    for (const turn of [...history].reverse()) {
      if (turn.objectId !== previous.objectId) break
      const question = request(turn.question)
      const candidates = named(question)
      if (!candidates.items.length) continue
      if (!candidates.ambiguous && candidates.items.length === 2 && apart(question)) endpoints = candidates.items
      break
    }
  }
  if (endpoints.length === 2 && (apart(text) || endpoints !== items)) {
    const [a, b] = endpoints.map((c) => landmarks.find((o) => o.objectId === c.objectId))
    const gap = a && b && separation(visit, a, b)
    return respond(
      a && b && gap != null
        ? spacing(visit, which, a, b, gap, guide)
        : 'I need both confirmed points in the same measured room frame in ' + which + '.',
      endpoints[1],
    )
  }
  if (items.length > 1) return respond('Which point should we check first? ' + overview)
  if (
    !text.includes('farthest') &&
    /\b(?:apart|clearance|how far (?:is|are) .+ from|distance (?:to|from))\b/.test(text)
  )
    return respond('Which two points should I measure between? ' + overview, subject)

  if (
    /\b(?:tour|walk me|show me around|describe|overview|what (?:can you see|s here|is here|objects|points|landmarks|do you see|s in|is in)|where am i)\b/.test(
      text,
    ) &&
    !one
  )
    return respond(overview + ' ' + invitation[guide])
  const followUp = /\b(?:largest|biggest|most|farthest)\b/.test(text)
    ? visitPrompts[0]
    : /\b(?:sure|certain|confident|accuracy|accurate|trust|how do you know|why|tell me more|what does that mean)\b/.test(
          text,
        )
      ? visitPrompts[1]
      : /\b(?:next scan|next time|scan next|re ?scan|scan better|do next)\b/.test(text)
        ? visitPrompts[2]
        : undefined
  if (followUp) {
    const scoped = followUp === visitPrompts[1] && subject ? { ...pair, changes: [subject] } : pair
    const reply = answerVisitQuestion(scoped, followUp.question)
    return respond(
      reply.text,
      followUp === visitPrompts[0] && reply.sources.length === 1
        ? pair.changes.find((c) => c.objectId === reply.sources[0])
        : subject,
    )
  }

  const summary =
    /^(?:(?:did|has) (?:anything|something) (?:move|moved|change|changed)|(?:show me |tell me )?what (?:has |s )?(?:changes?|changed|moved|different)|what do you notice|compare (?:the |these |both )?(?:two )?(?:scans|records|visits))\b/
  if (!one && summary.test(text)) return respond(answerVisitQuestion(pair, 'What changed?').text)
  const locate = /\b(?:where|find|show|point|locate|closest|nearest|next to)\b/.test(text)
  const switchRecord =
    (explicit || other) && (!locate || one || reference || /^show (?:record |visit |scan )?[ab]$/.test(text))
  if ((switchRecord || ((one || reference) && locate)) && !/\b(?:move|moved|changed|shifted)\b/.test(text)) {
    if (!subject) return respond(overview)
    const point = landmarks.find((o) => o.objectId === subject.objectId)
    if (!point)
      return respond(
        'I can’t confirm ' + subject.label + ' in ' + which + '. A missing sighting doesn’t prove removal.',
        subject,
      )
    const nearest = landmarks
      .flatMap((o) => {
        if (o === point) return []
        const gap = separation(visit, point, o)
        return gap == null ? [] : [{ o, gap }]
      })
      .sort((a, b) => a.gap - b.gap)[0]
    return respond(
      nearest
        ? spacing(visit, which, point, nearest.o, nearest.gap, guide)
        : which + ' includes ' + point.label + '. I don’t have another confirmed point to measure from.',
      subject,
    )
  }
  if (subject && (one || reference || /^(?:how (?:far|much)|what (?:was|s) the gap)$/.test(text))) {
    const alignment = analyzeAlignment(pair.before, pair.after)
    const context =
      subject.status === 'unverified' && alignment.mode !== 'shared' ? ' ' + alignmentSummary(alignment) : ''
    return respond(changeText(subject, uploads, alignment) + context + notice, subject)
  }
  const reply = answerVisitQuestion(pair, text)
  if (reply.sources.length || /\b(?:moved|changed|missing|removed|gone|compare)\b/.test(text))
    return respond(reply.text)
  const fallback = respond('I don’t have evidence for that here. ' + overview + ' ' + invitation[guide])
  return Object.defineProperty(fallback, unknown, { value: true })
}
