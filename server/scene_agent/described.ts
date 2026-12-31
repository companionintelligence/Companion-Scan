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
  'with', 'has', 'have', 'in', 'inside', 'at', 'on', 'by', 'near', 'beside', 'next', 'against', 'around',
  // Where everything asked about is: they narrow nothing.
  'house', 'home', 'place', 'scan', 'scene'])

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** One spelling for a word and its plural. */
const stem = (word: string) => word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?<=s|x|ch|sh)es$/, '').replace(/(?<!s)s$/, '') : word

/** A kind and the words before it: "red camp chairs" is a chair called red and camp. The longest of `kinds` that fits. */
function named(phrase: string, kinds: ReadonlySet<string>): { kind: string; before: string } | undefined {
  const parts = phrase.split(' ')
  for (let i = 0; i < parts.length; i++) {
    const kind = requestedKind(parts.slice(i).join(' '))
    if (kind && kinds.has(kind)) return { kind, before: parts.slice(0, i).join(' ') }
  }
}

function request(question: string, kinds: ReadonlySet<string>, focus?: string) {
  const ask = question.trim().toLowerCase().replace(/’/g, '\'').replace(/\s+/g, ' ').replace(/[?.! ]+$/, '')
    .replace(/^(?:please |(?:can|could|would) you (?:please )?)/, '').replace(/^(where|what)'s /, '$1 is ')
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
  const subject = pronoun.test(noun) ? focus ? { kind: focus, before: '' } : undefined : named(noun, kinds)
  if (!subject) return
  const asked = words(subject.before + ' ' + rest.replace(/ ones?$/, '')).filter(word => !fill.has(word))
  // "The room" is where it all is. "The living room" isn't.
  if (asked.length === 1 && asked[0] === 'room') asked.pop()
  // A bare count is the inventory's (evidence.ts), and so is one that a word here can't narrow.
  if ((count || which) && !asked.length) return
  return { kind: subject.kind, asked: [...new Set(asked)], where: !!where }
}

const cut = (text: string) => text.length > LINE_MAX ? text.slice(0, LINE_MAX - 1).trimEnd() + '…' : text

/** `said` is `personDescriptions`, redacted. Null for a question this can't answer, which goes on as any other. */
export function describedAnswer(memory: SavedSightings, said: readonly string[], question: string, focus?: string) {
  const kinds = memory.inventory.things.map(({ object }) => briefKind(kindOf(object)))
  const query = request(question, new Set(kinds), focus)
  if (!query) return null
  const { kind } = query
  const all = kinds.flatMap((own, i) => own === kind ? [said[i] ?? ''] : [])
  const written = all.filter(Boolean)
  if (!written.length) return null
  // One dated object has a fuller answer to "where": when it was seen and what is near it.
  if (query.where && all.length === 1 && !query.asked.length) {
    const dated = savedMemoryAnswer(memory, 'where is the ' + kind, undefined, said)
    if (dated?.savedText) return dated
  }
  // Only whether the words are there. What each is said of (the chair, or the cabinet it stands by) is the reader's to see.
  const found = written.filter(text => {
    const own = words(text).map(stem)
    return query.asked.every(word => own.includes(stem(word)))
  })
  // Nobody wrote it down. That says nothing about the objects themselves.
  if (!found.length) return null
  const total = all.length + (all.length === 1 ? ' label' : ' labels') + ' for “' + kind + '”'
  const blank = all.length - written.length
  const lead = (query.asked.length
    ? found.length + ' of ' + total + (found.length === 1 ? ' has “' : ' have “') + cut(query.asked.join('” and “')) +
      '” in the description. That can be about something beside it, so read each one.'
    : 'I have ' + total + '.') + (blank ? ' ' + blank + (blank === 1 ? ' has' : ' have') + ' no description.' : '')
  const lines: string[] = []
  let left = ANSWER_MAX - lead.length - TAIL.length - 20
  for (const text of found) {
    const line = '\n' + (found.length > 1 ? lines.length + 1 + '. ' : '') + cut(text)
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
