/** "Where are the chairs?" and "What do they look like?" from what people wrote of the objects themselves.
 *
 * Answered here, without the Hub: a model's scene summary still has no free text (scene.ts `savedFacts`), and
 * `withoutDescriptions` takes these answers out of the recent chat before a later question goes to it. Only a person's
 * own words are read (PlaceThing `said`), for a vision model's can quote what it read in a frame. */
import { briefKind, requestedKind } from '../../src/shared/scene-tasks.ts'
import { kindOf } from '../agent_mcp/place_facts.ts'
import { savedMemoryAnswer, SAID_OF_ONE } from './saved_memory.ts'
import type { SavedSightings } from './saved_sightings.ts'

/** About a dozen objects: more is for Things to list. */
const ANSWER_MAX = 950
const LINE_MAX = 160
const TAIL = '\nThese are the descriptions saved with the labels. Use Find to see each one in the scan.'

/** What people wrote of the selected objects, in the inventory's order, '' for none. Redact it before it is matched or cut. */
export function personDescriptions(memory: SavedSightings): string[] {
  return memory.inventory.things.map(thing => thing.said ?? '')
}

/** The kinds people described, for a model to say what can be asked. Never the words themselves. */
export function describedNote(memory: SavedSightings): string[] {
  const kinds = new Set(memory.inventory.things.flatMap(({ object, said }) => said ? [briefKind(kindOf(object))] : []))
  kinds.delete('object')
  return kinds.size ? ['People described these kinds: ' + [...kinds].slice(0, 6).join(', ') +
    '. Their words are not in this data. Suggest asking “Where is it?” or “What does it look like?” about one kind.'] : []
}

type Turn = { role: 'user' | 'assistant'; content: string }
/** The recent chat for a model: an answer that has people's descriptions in it is left out, whichever client sent it back. */
export function withoutDescriptions(history: readonly Turn[]): Turn[] {
  return history.map(turn => turn.role === 'assistant' && [TAIL, SAID_OF_ONE].some(mark => turn.content.includes(mark.trim()))
    ? { ...turn, content: 'Saved descriptions shown in the editor.' } : turn)
}

const their = '(?:(?:all|each|every) )?(?:of )?(?:(?:the|my|our|this|that|these|those) )?'
const looks = '(?: and what (?:do|does) (?:it|they|each) look like)?'
const wheres = '(?: and where (?:is it|are they))?'
const askWhere = [
  new RegExp('^where (?:is|are) ' + their + '(.+?)' + looks + '$'),
  new RegExp('^(?:tell|show) me where ' + their + '(.+?) (?:is|are)$'),
]
const askLook = [
  new RegExp('^what (?:do|does) ' + their + '(.+?) look like' + wheres + '$'),
  new RegExp('^(?:describe|list|tell me (?:more )?about) ' + their + '(.+)$'),
  new RegExp('^what (?:kinds?|sorts?|types?) of (.+?) (?:is there|are there|are here|do (?:i|we) have)$'),
]
const askWhich = /^which (?:of (?:the|my|our) )?(.+?) (is|are|has|have) (.+)$/
const askCount = /^how many (.+?)(?: (?:is|are) there| are here| do (?:i|we) have)?$/
const pronoun = /^(?:it|them|they|these|those|that one|each)$/
/** What a description leaves out, a choice of two and a comparison are more than finding words in it. */
const unanswerable = /\b(?:not?|without|never|missing|lack(?:s|ing)?|cannot|except|other than|or|than|most|least|best|nearest|closest|furthest|farthest|biggest|largest|smallest|tallest|oldest|newest)\b|n't\b/

/** Words that don't have to be in a description. "Under", "left" and "opposite" do: they are what is asked. */
const fill = new Set(['a', 'an', 'the', 'my', 'our', 'its', 'it', 'them', 'is', 'are', 'of', 'to', 'that', 'there', 'here', 'and',
  'this', 'these', 'those', 'with', 'has', 'have', 'in', 'inside', 'at', 'on', 'by', 'near', 'beside', 'next', 'against', 'around',
  // Where everything asked about is: they narrow nothing.
  'house', 'home', 'place', 'scan', 'scene'])
/** Words that ask about a kind and don't say which of them: "Did I scan any chairs?", "And in the whole house?" */
const asking = new Set(['how', 'many', 'what', 'where', 'when', 'about', 'any', 'some', 'do', 'does', 'did', 'can', 'was', 'were', 'i', 'we', 'you',
  'they', 'me', 's', 'show', 'find', 'count', 'number', 'see', 'seen', 'scanned', 'leave', 'put', 'last', 'whole'])
/** A later question that can settle on some of them: "Which ones are red?", "And the other one?" */
const picks = /^(?:and|(?:what|how) about|how many)\b|\b(?:which|ones?|others?|another|rest|of (?:them|these|those))\b/i

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** What a plural can be the plural of: "vases" is not "vas", so each spelling is tried. */
const singulars = (word: string) => word.length > 3
  ? [word.replace(/ies$/, 'y'), word.replace(/(?<=s|x|z|ch|sh|o)es$/, ''), word.replace(/(?<!s)s$/, '')].filter(form => form.length > 2 && form !== word) : []
const sameWord = (a: string, b: string) => a === b || singulars(a).includes(b) || singulars(b).includes(a)
/** "The two chairs" says how many were counted. "The two seat sofa" and "the 2026 calendar" say which one. */
const number = /^(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|both)$/

/** A kind and the words before it: "red camp chairs" is a chair called red and camp. The longest of `kinds` that fits. */
function named(phrase: string, kinds: ReadonlySet<string>): { kind: string; before: string; several?: boolean } | undefined {
  const parts = phrase.split(' ')
  for (let i = 0; i < parts.length; i++) {
    const kind = requestedKind(parts.slice(i).join(' '))
    if (kind && kinds.has(kind)) return { kind, before: parts.slice(0, i).join(' '), several: /[^s]s$/.test(phrase) }
  }
}

function request(question: string, kinds: ReadonlySet<string>, focus?: string) {
  const ask = question.trim().toLowerCase().replace(/’/g, '\'').replace(/\s+/g, ' ').replace(/[?.! ]+$/, '')
    .replace(/^(?:and )?(?:please |(?:can|could|would) you (?:please )?)?/, '').replace(/^(where|what)'s /, '$1 is ')
  if (unanswerable.test(ask)) return
  const first = (list: RegExp[]) => list.map(form => form.exec(ask)?.[1]).find(Boolean)
  const where = first(askWhere)
  const which = askWhich.exec(ask)
  const count = askCount.exec(ask)?.[1]
  let noun = where ?? first(askLook) ?? which?.[1] ?? count
  if (!noun) return
  let rest = which?.[3] ?? ''
  // "The chair with the scarf", "chairs are in the kitchen".
  const linked = /^(.+?) (?:(?:is|are) )?((?:with|in|inside|at|on|by|near|beside|next to|against|around|under|behind|opposite|across|between|above|below|to the) .+)$/.exec(noun)
  if (linked) [noun, rest] = [linked[1]!, linked[2]! + ' ' + rest]
  // "The chair and the table" are two questions.
  if (/,| and /.test(noun)) return
  const back = pronoun.test(noun)
  const subject = back ? focus ? { kind: focus, before: '' } : undefined : named(noun, kinds)
  if (!subject) return
  // "How many rooms have a chair" is about rooms, and "the other chairs" about what was said before.
  if (/\b(?:has|have|is|are|that|other|others|another|rest)\b/.test(subject.before)) return
  const before = words(subject.before).filter(word => !fill.has(word))
  const counted = subject.several && number.test(before[0] ?? '')
  if (counted && before.length === 1) before.pop()
  const asked = [...before, ...words(rest.replace(/ ones?$/, ''))].filter(word => !fill.has(word))
  // "The room" is where it all is. "The living room" isn't.
  if (asked.length === 1 && asked[0] === 'room') asked.pop()
  // "The two red chairs": the number is a word like any other until nothing has it.
  return { kind: subject.kind, asked: [...new Set(asked)], without: counted && before.length ? before[0] : undefined, where: !!where, place: !!where || !!first(askLook),
    back, bare: !!(count || which) && !asked.length }
}

/** "Which ones are red?" is about what was asked before it. */
const ones = /^\W*(?:and )?which (?:ones?|of (?:them|these|those))\b/i

/** What a question is about, where it names more than one kind: the chair in "Which chair has a scarf?", and what "they" are
 * (`back`) in "Where are they with a scarf?". Undefined where that can't be told, as with "the chair and the table". */
export function describedSubject(memory: SavedSightings) {
  const kinds = new Set(memory.inventory.things.map(({ object }) => briefKind(kindOf(object))))
  return (question: string): { kind?: string; back: boolean } | undefined => {
    if (ones.test(question)) return { back: true }
    const turn = request(question, kinds, 'object')
    return turn && (turn.back ? { back: true } : { kind: turn.kind, back: false })
  }
}

/** The words that say which ones "it" or "they" are, from the questions since the kind was named: none for all of them, and
 * undefined where it can't be told. */
function narrowed(questions: readonly string[], kinds: ReadonlySet<string>, kind: string) {
  const asked: string[] = []
  let without: string | undefined
  for (const [i, question] of questions.entries()) {
    const turn = request(question, kinds, i ? kind : undefined)
    if (turn) {
      if (turn.kind !== kind) return
      asked.push(...turn.asked)
      without ??= turn.without
      continue
    }
    const rest = words(question).filter(word => !fill.has(word) && !asking.has(word)).join(' ')
    if (i ? rest && picks.test(question.trim()) : requestedKind(rest) !== kind) return
  }
  return { asked, without }
}

const cut = (text: string) => text.length > LINE_MAX ? text.slice(0, LINE_MAX - 1).trimEnd() + '…' : text
/** The part of a long description that has the words asked for, and what is said just before them. */
function cutAround(text: string, asked: readonly string[]): string {
  const own = [...text.matchAll(/[\p{L}\p{N}]+/gu)]
  const end = Math.max(0, ...asked.map(word => {
    const at = own.find(match => sameWord(word, match[0].toLowerCase()))
    return at ? at.index + at[0].length : 0
  }))
  if (end < LINE_MAX) return cut(text)
  const from = own.find(match => match.index >= end - LINE_MAX + 25)?.index ?? 0
  return '…' + (from + LINE_MAX - 1 < text.length ? text.slice(from, from + LINE_MAX - 2).trimEnd() + '…' : text.slice(from))
}

/** `said` is `personDescriptions`, redacted. `limit` is what no scan can settle (evidence.ts `boundsFor`): said first where
 * only a place or a look is asked for, and otherwise the whole answer. `earlier` is what "it" goes back to (evidence.ts
 * `followUp`). Null for a question this can't answer. */
export function describedAnswer(memory: SavedSightings, said: readonly string[], question: string,
  earlier?: { kind: string; questions: readonly string[] }, limit?: string | null) {
  const kinds = memory.inventory.things.map(({ object }) => briefKind(kindOf(object)))
  const query = request(question, new Set(kinds), earlier?.kind)
  // A bare count is the inventory's (evidence.ts), and so is one that a word here can't narrow.
  if (!query || query.bare || (limit && !query.place)) return null
  const before = query.back && earlier ? narrowed(earlier.questions, new Set(kinds), earlier.kind) : undefined
  // One of them was meant, and which can't be told: listing them all would hide that.
  if (query.back && !before) return null
  const { kind } = query
  const all = kinds.flatMap((own, i) => own === kind ? [said[i] ?? ''] : [])
  const written = all.filter(Boolean)
  if (!written.length) return null
  // Only whether the words are there. What each is said of (the chair, or the cabinet it stands by) is the reader's to see.
  const having = (asked: readonly string[]) => written.filter(text => {
    const own = words(text)
    return asked.every(word => own.some(other => sameWord(word, other)))
  })
  const without = before?.without ?? query.without
  let asked: readonly string[] = [...new Set([...before?.asked ?? [], ...query.asked])]
  let found = having(asked)
  if (!found.length && without) {
    asked = asked.filter(word => word !== without)
    found = having(asked)
  }
  // Nobody wrote it down. That says nothing about the objects themselves.
  if (!found.length) return null
  // One dated object has a fuller answer to "where": when it was seen and what is near it.
  if (!limit && query.where && all.length === 1 && !query.asked.length) {
    const dated = savedMemoryAnswer(memory, 'where is the ' + kind, undefined, said)
    if (dated?.savedText) return dated
  }
  const total = all.length + (all.length === 1 ? ' label' : ' labels') + ' for “' + kind + '”'
  const blank = all.length - written.length
  const lead = (limit ? limit + '\n' : '') + (asked.length
    ? found.length + ' of ' + total + (found.length === 1 ? ' has “' : ' have “') + cut(asked.join('” and “')) +
      '” in the description. That can be about something beside it, so read each one.'
    : 'I have ' + total + '.') + (blank ? ' ' + blank + (blank === 1 ? ' has' : ' have') + ' no description from a person.' : '')
  const lines: string[] = []
  let left = ANSWER_MAX - lead.length - TAIL.length - 20
  const numbered = (i: number) => '\n' + (found.length > 1 ? i + 1 + '. ' : '')
  // What was asked about is in there somewhere, so whole where they all fit.
  const whole = asked.length > 0 && found.reduce((sum, text, i) => sum + numbered(i).length + text.length, 0) <= left
  for (const text of found) {
    const line = numbered(lines.length) + (whole ? text : cutAround(text, asked))
    if (line.length > left) break
    left -= line.length
    lines.push(line)
  }
  const more = found.length - lines.length
  return {
    answer: lead + lines.join('') + (more ? '\nAnd ' + more + ' more.' : '') + TAIL,
    mode: 'evidence' as const, toolsUsed: ['find_kind'], kind, about: kind, savedText: true, citations: [],
  }
}
