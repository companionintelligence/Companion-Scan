/**
 * Only reviewed current claims and safe identity fields cross this boundary. Never forward raw graph extras.
 * The answer goes to the agent's model, which may be hosted, so the text a person typed on an object stays here. An
 * overlay (a dashboard, a label or a note, each with a typed title) passes as its kind alone. A state value passes only
 * when it is true, false, a number or one of the few words in STATE_WORDS. Object names and state keys are names and
 * still pass (docs/operations/AGENT_MCP.md, "What an agent's model can see").
 */
import { z } from 'zod'
import { querySceneGraph, sceneNeighbors } from '../scene_graph/graph.ts'
import { NOT_PLACE_CONTENTS } from './place_facts.ts'
import { normalizeThingLabel } from '../thing_match.ts'
import { figure, figureSchema, positionFigureSchema } from './answer_contract.ts'
import type { SceneGraph, SceneGraphQuery } from '../../src/world/scene-graph.ts'

/**
 * The words a state value may be and still reach the agent, as the editor's own example ("Power", "Off") writes one. A
 * closed list carries no more than which of these words was typed, so no text a person wrote rides on it. Each goes as
 * the word itself: as a boolean "closed" would need a reading the key does not give (closed is false for "open" and
 * true for "shut"), and the word says what it means. True and false are booleans already and go as booleans.
 */
export const STATE_WORDS = ['on', 'off', 'open', 'closed', 'yes', 'no', 'locked', 'unlocked'] as const
type StateWord = (typeof STATE_WORDS)[number]
const STATE_WORD: ReadonlySet<string> = new Set(STATE_WORDS)

const id = z.string()
export const sceneOutput = {
  notice: z.string(),
  place: id,
  version: id,
  revision: z.number().int(),
  matched: z.number().int(),
  nodes: z.array(
    z.object({
      id,
      label: z.string(),
      reviewRequired: z.boolean(),
      stale: z.boolean(),
      position: positionFigureSchema.nullable(),
      state: z.array(
        z.object({
          key: z.string(),
          value: z.union([z.boolean(), z.number(), z.enum(STATE_WORDS)]).nullable(),
          observedAt: z.string(),
        }),
      ),
      overlays: z.array(z.object({ kind: z.string() })),
    }),
  ),
  relations: z.array(
    z.object({ from: id, to: id, relation: z.string(), category: z.string(), observedAt: z.string() }),
  ),
  neighbors: z.array(z.object({ id, label: z.string(), reviewRequired: z.boolean(), distance: figureSchema })),
  notes: z.array(z.string()),
}

/** A plain decimal with no leading zero, so that the number sent reads as what was typed. */
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
/** The most digits a JSON number keeps exactly. A longer one would reach the agent rounded. */
const DIGITS_MAX = 15

/**
 * A state value as the agent may see it: true, false, a number or one of STATE_WORDS, in lower case. Anything else is a
 * person's text and is withheld (null). So is a number that would change on the way: "0042" would arrive as 42 and a
 * 20-digit serial rounded.
 */
function stateValueForAgent(value: string): boolean | number | StateWord | null {
  const word = value.trim().toLowerCase()
  if (word === 'true' || word === 'false') return word === 'true'
  if (STATE_WORD.has(word)) return word as StateWord
  if (!NUMBER.test(word) || word.replace(/[-.]/g, '').replace(/^0+/, '').length > DIGITS_MAX) return null
  return Number(word)
}

export function sceneGraphForAgent(place: string, graph: SceneGraph, query: SceneGraphQuery) {
  const nodes = graph.nodes.filter((n) => !n.temporal && !NOT_PLACE_CONTENTS.has(normalizeThingLabel(n.label)))
  const ids = new Set(nodes.map((n) => n.id))
  const safe = {
    ...graph,
    nodes,
    relations: graph.relations.filter((r) => !r.stale && ids.has(r.from) && ids.has(r.to)),
  }
  const selected = querySceneGraph(safe, { ...query, limit: query.limit ?? 20 })
  return {
    place,
    version: graph.version,
    revision: graph.revision,
    matched: selected.total,
    nodes: selected.nodes.map((n) => {
      const sighting = n.observations[0]
      const state = new Map(n.history.filter((e) => !e.stale).map((e) => [e.key, e]))
      return {
        id: n.id,
        label: n.label,
        reviewRequired: n.reviewRequired,
        stale: n.stale,
        position:
          !n.stale && sighting?.placed && sighting.metric
            ? {
                ...figure(n.position, 'm', 'estimated', 'scene-object-centre', n.reviewRequired ? 'low' : 'medium', [
                  sighting.scanId,
                ]),
                frame: 'place',
              }
            : null,
        state: [...state.values()]
          .slice(-16)
          .map(({ key, value, observedAt }) => ({ key, value: stateValueForAgent(value), observedAt })),
        overlays: selected.annotations
          .filter((a) => a.nodeId === n.id && !a.stale)
          .slice(0, 8)
          .map(({ kind }) => ({ kind })),
      }
    }),
    relations: selected.relations
      .slice(0, 100)
      .map(({ from, to, relation, category, observedAt }) => ({ from, to, relation, category, observedAt })),
    neighbors: query.id
      ? sceneNeighbors(safe, query.id).map((n) => ({
          id: n.id,
          label: n.label,
          reviewRequired: n.reviewRequired,
          distance: figure(n.distanceM, 'm', 'estimated', 'scene-centre-distance', 'medium', [query.id!, n.id]),
        }))
      : [],
    notes: [
      'A candidate needs review. Relations and state are operator observations. Distance by itself does not establish a relationship.',
      'Positions are in the Place display scene. Positions without a shared metric frame are omitted.',
      `Overlay text and state values written as words stay in the Place editor. An overlay shows only its kind. A state value is true, false, a number or one of ${STATE_WORDS.join(', ')}; any other a person wrote is null.`,
    ],
  }
}
