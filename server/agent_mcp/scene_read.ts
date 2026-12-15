/** Only reviewed current claims and safe identity fields cross this boundary. Never forward raw graph extras. */
import { z } from 'zod'
import { querySceneGraph, sceneNeighbors } from '../scene_graph/graph.ts'
import { NOT_PLACE_CONTENTS } from './place_facts.ts'
import { normalizeThingLabel } from '../thing_match.ts'
import { figure, figureSchema, positionFigureSchema } from './answer_contract.ts'
import type { SceneGraph, SceneGraphQuery } from '../../src/world/scene-graph.ts'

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
      state: z.array(z.object({ key: z.string(), value: z.string(), observedAt: z.string() })),
      overlays: z.array(z.object({ kind: z.string(), title: z.string() })),
    }),
  ),
  relations: z.array(
    z.object({ from: id, to: id, relation: z.string(), category: z.string(), observedAt: z.string() }),
  ),
  neighbors: z.array(z.object({ id, label: z.string(), reviewRequired: z.boolean(), distance: figureSchema })),
  notes: z.array(z.string()),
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
        state: [...state.values()].slice(-16).map(({ key, value, observedAt }) => ({ key, value, observedAt })),
        overlays: selected.annotations
          .filter((a) => a.nodeId === n.id && !a.stale)
          .slice(0, 8)
          .map(({ kind, title }) => ({ kind, title })),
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
    ],
  }
}
