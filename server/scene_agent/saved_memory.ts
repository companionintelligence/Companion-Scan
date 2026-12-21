/** Answer explicit last-sighting / nearby questions from the selected scans only.
 * A model can never supply an anchor, a coordinate, or an additional scan. */
import { briefKind, requestedKind } from '../../src/shared/scene-tasks.ts'
import type { WorldProject } from '../../src/world/types.ts'
import { measuredMemory, nearbySightings } from '../agent_mcp/nearby_memory.ts'
import { kindOf, placeObjects, walkEnds, type ScanInput } from '../agent_mcp/place_facts.ts'

function request(question: string, focus?: string) {
  const ask = question.trim().toLowerCase().replace(/[?.!]+$/, '')
  const near = /^what (?:is|was|did you see) (?:near|next to|within (\d{1,3}(?:\.\d{1,3})?) ?(?:m|metres?|meters?) of) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const where = /^(?:where did (?:i|we) (?:leave|put)|(?:where|when) did (?:i|you|we) last see) (?:the |my |our )?([a-z ]{1,60})$/.exec(ask)
  const seen = /^(?:where|when) (?:was|were) (?:the |my |our )?([a-z ]{1,60}) last (?:seen|recorded|scanned)$/.exec(ask)
  const noun = near?.[2] ?? where?.[1] ?? seen?.[1]
  if (!noun) return
  const kind = ['it', 'them', 'that one'].includes(noun) ? focus : requestedKind(noun)
  const radiusM = near?.[1] === undefined ? 2 : Number(near[1])
  return { kind, radiusM }
}

export function savedMemoryAnswer(world: WorldProject, inputs: readonly ScanInput[], question: string, focus?: string) {
  const query = request(question, focus)
  if (!query) return null
  const { kind, radiusM } = query
  const response = (answer: string, find = false) => ({
    answer, mode: 'evidence' as const, toolsUsed: find ? ['find_kind'] : [], ...(find ? { kind } : {}),
  })
  if (!kind || kind === 'object') return response('Which saved object label should I look for? Choose one from Things.')
  if (!(radiusM > 0 && radiusM <= 100)) return response('Please give a distance above zero and up to 100 metres.')
  const inventory = placeObjects(world, inputs)
  const categories = new Map(inventory.things.map(({ object }) => [object.id, briefKind(kindOf(object))]))
  const matches = inventory.things.filter(({ object }) => categories.get(object.id) === kind)
  if (!matches.length) return response('I found no positioned “' + kind + '” match in the selected scans. Check Photos for clues or try another angle.')
  if (matches.length !== 1 || matches[0]!.object.needsReview)
    return response('The “' + kind + '” matches need a closer look. Use Find to identify the one you mean before comparing positions.', true)

  const ends = walkEnds(inputs)
  const dates = new Map(inputs.filter(i => !ends.has(i.scan.scanId)).map(i => [i.scan.scanId, Date.parse(i.scan.capturedAt ?? '')]))
  const sightings = matches[0]!.sightings.filter(s => dates.has(s.scanId)).map(s => ({ s, time: dates.get(s.scanId)! }))
    .sort((a, b) => b.time - a.time)
  const last = sightings[0]
  if (!last || sightings.some(row => !Number.isFinite(row.time)) || last.time === sightings[1]?.time)
    return response('I can’t isolate one dated sighting for “' + kind + '”. Select a single dated scan and try again.', true)
  const when = new Date(last.time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const lead = 'The latest match for “' + kind + '” in this selection was recorded on ' + when + '.'
  const tail = '\nThis is a past sighting. Check the spot before assuming it is still there.'
  const points = measuredMemory(world.worldId, inventory, inputs, ends)
  const anchor = points.find(p => p.id === last.s.observationId && p.scan === last.s.scanId && p.objectId === matches[0]!.object.id)
  if (!anchor) return response(lead + '\nI can’t verify distances in that scan. Check its alignment and measured depth.' + tail, true)
  // Do not imply proximity across different visits. Other visits are available via object_history.near.
  const nearby = nearbySightings(points.filter(p => p.scan === anchor.scan), anchor, radiusM)
  const examples = nearby.flatMap(({ point, distance }) => {
    const label = categories.get(point.objectId)
    if (!label || label === 'object') return []
    const metres = Number(distance.value.toFixed(2))
    return [label + ' · ' + (metres < 0.01 ? 'under 0.01' : metres) + ' m']
  }).slice(0, 3)
  const context = examples.length
    ? 'Nearest measured points in that scan within ' + radiusM + ' m, ignoring walls\n' + examples.join('\n')
    : 'I found no named, measured neighbours within ' + radiusM + ' m in that scan. Coverage can be incomplete.'
  return response(lead + '\n' + context + tail, true)
}
