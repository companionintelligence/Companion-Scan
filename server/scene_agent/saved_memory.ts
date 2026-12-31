/** Answer explicit last-sighting / nearby questions from the selected scans only.
 * A model can never supply an anchor, a coordinate, or an additional scan. */
import { briefKind, requestedKind } from '../../src/shared/scene-tasks.ts'
import { combinedErrorM, displacementClaim, type DisplacementClaim } from '../../src/shared/displacement.ts'
import { lowestConfidence } from '../agent_mcp/answer_contract.ts'
import { nearbySightings } from '../agent_mcp/nearby_memory.ts'
import { kindOf } from '../agent_mcp/place_facts.ts'
import type { SavedCitation, SavedSightings } from './saved_sightings.ts'

function request(question: string, focus?: string) {
  const ask = question.trim().toLowerCase().replace(/[?.!]+$/, '')
  const near = /^what (?:is|was|did you see) (?:near|next to|within (\d{1,3}(?:\.\d{1,3})?) ?(?:m|metres?|meters?) of) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const where = /^(?:where did (?:i|we) (?:leave|put)|(?:where|when) did (?:i|you|we) last see) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const seen = /^(?:where|when) (?:was|were) (?:the |my |our )?([a-z ]{1,60}) last (?:seen|recorded|scanned)$/.exec(ask)
  const timeline = /^(?:(?:show(?: me)?|trace) (?:the )?(?:history|visits|sightings) (?:of|for)|(?:when|where) did (?:i|we|you) first see) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const movement = /^(?:how )?(?:has|did) (?:the |my |our )?([a-z ]{1,60}) (?:move|change)d?(?: (?:across|between) (?:my |the )?(?:visits?|scans?))?$/.exec(ask)
  const history = timeline?.[1] ?? movement?.[1]
  const dated = /^where was (?:the |my |our )?([a-z ]{1,60}) on (\d{4}-\d\d-\d\d)$/.exec(ask)
  const locate = /^where (?:is|are) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const noun = near?.[2] ?? where?.[1] ?? seen?.[1] ?? history ?? dated?.[1] ?? locate?.[1]
  if (!noun) return
  const kind = ['it', 'them', 'that one'].includes(noun) ? focus : requestedKind(noun)
  if (locate && !kind) return
  const radiusM = near?.[1] === undefined ? 2 : Number(near[1])
  return { kind, radiusM, history: !!history, day: dated?.[2] }
}

const date = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
type Citation = SavedCitation & { distanceM?: number, from?: string, fromReference?: string, displacement?: DisplacementClaim }

/** Before one object's description in its answer (described.ts `withoutDescriptions` looks for it). */
export const SAID_OF_ONE = '\nIts saved description: '

/** `said` is what people wrote of the objects (described.ts `personDescriptions`), redacted. */
export function savedMemoryAnswer(memory: SavedSightings, question: string, focus?: string, said: readonly string[] = []) {
  const query = request(question, focus)
  if (!query) return null
  const { kind, radiusM } = query
  const response = (answer: string, find = false, citations: Citation[] = []) => ({
    answer, mode: 'evidence' as const, toolsUsed: find ? ['find_kind'] : [], ...(find ? { kind } : {}), citations,
    about: undefined as string | undefined, savedText: answer.includes(SAID_OF_ONE),
  })
  if (!kind || kind === 'object') return response('Which saved object label should I look for? Choose one from Things.')
  if (!(radiusM > 0 && radiusM <= 100)) return response('Please give a distance above zero and up to 100 metres.')
  const { inventory, rows, points } = memory
  const categories = new Map(inventory.things.map(({ object }) => [object.id, briefKind(kindOf(object))]))
  const matches = inventory.things.filter(({ object }) => categories.get(object.id) === kind)
  if (!matches.length) return response('I found no positioned “' + kind + '” match in the selected scans. Check Photos for clues or try another angle.')
  const sightings = rows.filter(row => row.citation.kind === kind &&
    (!query.day || row.citation.capturedAt.startsWith(query.day + 'T')))
  if (matches.length !== 1 || matches[0]!.object.needsReview)
    return response('The “' + kind + '” matches need a closer look. Use Find to identify the one you mean before comparing positions.', true,
      sightings.slice(0, 6).map(row => ({ ...row.citation, needsReview: true, confidence: 'low' })))
  const last = sightings[0]
  if (!last && query.day) return response('No dated match for “' + kind + '” on that UTC date. This does not establish absence.')
  if (!last || last.time === sightings[1]?.time || matches[0]!.sightings.some(s => memory.undated.has(s.scanId)))
    return response('I can’t isolate one dated sighting for “' + kind + '”. Select a single dated scan and try again.', true)
  const words = said[inventory.things.indexOf(matches[0]!)]
  const lead = 'The latest match for “' + kind + '” in this selection was recorded on ' + date(last.time) + '.' +
    (words ? SAID_OF_ONE + (words.length > 200 ? words.slice(0, 199).trimEnd() + '…' : words) : '')
  const tail = '\nThis is a past sighting. Check the spot before assuming it is still there.'
  const anchor = last.point
  if (query.history) {
    const first = sightings.at(-1)!
    const cards = (sightings.length > 6 ? [...sightings.slice(0, 5), first] : sightings).map(row => row.citation)
    if (first === last) return response(lead + '\nOne dated sighting cannot establish a change.', true, cards)
    const summary = 'I found ' + sightings.length + ' sightings of “' + kind + '” from ' + date(first.time) + ' to ' + date(last.time) + '.'
    const a = first.point
    if (!a || !anchor || first.time === sightings.at(-2)?.time || a.objectId !== anchor.objectId ||
        a.scope !== anchor.scope || a.scan === anchor.scan || (a.session && a.session === anchor.session))
      return response(summary + '\nI can’t compare the positions. Check that both visits use the same room and measured reference.', true, cards)
    const distanceM = Math.hypot(...a.xyz.map((x, i) => x - anchor.xyz[i]!))
    const displacement = displacementClaim(distanceM, combinedErrorM(a.accuracyM,anchor.accuracyM), 'shared')
    const conclusion = displacement.status === 'moved'
      ? 'This change reaches 15 cm and exceeds the combined measurement error. I can’t tell when it moved.'
      : displacement.status === 'within_error'
        ? 'The difference is within the measurement threshold. I can’t confirm a move.'
        : 'I can’t verify movement because the measurement accuracy is unknown. Check both calibrations.'
    const confidence = lowestConfidence([a.confidence, anchor.confidence])
    const apart = distanceM < 0.01 ? 'under 0.01' : String(Number(distanceM.toFixed(2)))
    return response(summary + '\nThe earliest and latest measured points are ' + apart + ' m apart (' + confidence +
      ' confidence). ' + conclusion, true, [
        { ...last.citation, from: 'first sighting', fromReference:first.citation.reference,
          distanceM, displacement, confidence }, ...cards.slice(1),
      ])
  }
  if (!anchor) return response(lead + '\nI can’t verify distances in that scan. Check its alignment and measured depth.' + tail, true, [last.citation])
  // Do not imply proximity across different visits. Other visits are available via object_history.near.
  const nearby = nearbySightings(points.filter(p => p.scan === anchor.scan), anchor, radiusM)
  const named = nearby.filter(({ point }) => categories.has(point.objectId) && categories.get(point.objectId) !== 'object')
  const examples = named.slice(0, 3).flatMap(({ point, distance }) => {
    const label = categories.get(point.objectId)
    if (!label || label === 'object') return []
    const metres = Number(distance.value.toFixed(2))
    const match = rows.find(row => row.point === point)
    if (!match) return []
    return [{ label: label + ' · ' + (metres < 0.01 ? 'under 0.01' : metres) + ' m',
      citation: { ...match.citation, distanceM: distance.value, from: kind, fromReference: last.citation.reference,
        confidence: distance.confidence } }]
  })
  const context = examples.length
    ? 'Nearest measured points in that scan within ' + radiusM + ' m, ignoring walls\n' + examples.map(e => e.label).join('\n')
    : 'I found no named, measured neighbours within ' + radiusM + ' m in that scan. Coverage can be incomplete.'
  return response(lead + '\n' + context + tail, true, [last.citation, ...examples.map(e => e.citation)])
}
