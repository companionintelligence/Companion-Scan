import { z } from 'zod'
import {
  SCENE_ANNOTATIONS,
  SCENE_RELATIONS,
  type SceneGraph,
  type SceneGraphNode,
  type SceneGraphPatch,
  type SceneGraphState,
} from '../../src/world/scene-graph.ts'
import { distanceM, relationCategory } from './geometry.ts'

export class SceneGraphError extends Error {
  status: 400 | 404 | 409 | 422 | 503
  constructor(status: SceneGraphError['status'], message: string) {
    super(message)
    this.name = 'SceneGraphError'
    this.status = status
  }
}

const line = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .regex(/^[^<>\u0000-\u001f\u007f]+$/)
const id = line(180),
  evidence = line(280),
  metres = z.number().min(-100).max(100)
const base = { id, expectedRevision: z.number().int().nonnegative(), expectedVersion: line(100) }
const operation = z.discriminatedUnion('op', [
  z.strictObject({ ...base, op: z.literal('split'), scanId: id, objectId: line(128) }),
  z.strictObject({ ...base, op: z.literal('confirm'), label: line(120).optional(), thingId: id.optional() }),
  z.strictObject({
    ...base,
    op: z.literal('state'),
    key: line(48)
      .regex(/^[a-zA-Z][a-zA-Z0-9 _-]*$/)
      .refine((k) => !(k in Object.prototype) && k !== 'prototype'),
    value: line(120),
    evidence: evidence.optional(),
  }),
  z.strictObject({ ...base, op: z.literal('relate'), to: id, relation: z.enum(SCENE_RELATIONS), evidence }),
  z.strictObject({
    ...base,
    op: z.literal('annotate'),
    kind: z.enum(SCENE_ANNOTATIONS),
    title: line(120),
    offset: z.strictObject({ x: metres, y: metres, z: metres }),
  }),
  z.strictObject({ ...base, op: z.literal('remove') }),
])

function requireNode(graph: SceneGraph, id: string, allowCandidate = false) {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) throw new SceneGraphError(404, 'This object is no longer visible in the Place.')
  if (node.temporal) throw new SceneGraphError(422, 'A transient sighting cannot anchor a persistent object.')
  if (node.stale) throw new SceneGraphError(409, 'Recheck the placement before editing this object.')
  if (!allowCandidate && (node.reviewRequired || !node.thingId))
    throw new SceneGraphError(422, 'Confirm this object first.')
  return node
}

function validateEdge(
  graph: SceneGraph,
  from: SceneGraphNode,
  to: SceneGraphNode,
  relation: (typeof SCENE_RELATIONS)[number],
) {
  if (from.id === to.id) throw new SceneGraphError(422, 'Choose two different objects.')
  if (relationCategory(relation) === 'spatial') {
    if (distanceM(from, to) === null) throw new SceneGraphError(422, 'These objects need a shared metric frame.')
    const height = from.position.y - to.position.y
    if ((relation === 'above' && height <= 0) || (relation === 'below' && height >= 0))
      throw new SceneGraphError(422, 'This direction disagrees with the object centres.')
  }
  if (relation === 'part-of' || relation === 'inside') {
    const parents = new Map<string, string[]>()
    for (const edge of graph.relations) {
      if (edge.stale || (edge.relation !== 'part-of' && edge.relation !== 'inside')) continue
      if (edge.relation === relation && edge.from === from.id && edge.to !== to.id)
        throw new SceneGraphError(422, 'Remove the previous parent first.')
      parents.set(edge.from, [...(parents.get(edge.from) ?? []), edge.to])
    }
    const visited = new Set<string>()
    const pending = [to.id]
    while (pending.length) {
      const current = pending.pop()!
      if (current === from.id) throw new SceneGraphError(422, 'A containment cycle is not allowed.')
      if (visited.has(current)) continue
      visited.add(current)
      pending.push(...(parents.get(current) ?? []))
    }
  }
}

/** Copy on write. Only the caller holding the world lock may persist this result. */
export function editSceneGraph(
  graph: SceneGraph,
  state: SceneGraphState | undefined,
  patch: unknown,
  observedAt = new Date().toISOString(),
): SceneGraphState {
  const parsed = operation.safeParse(patch)
  if (!parsed.success) throw new SceneGraphError(400, 'Invalid scene edit. Check the action, revision and fields.')
  const input: SceneGraphPatch = parsed.data
  if (
    graph.revision !== (state?.revision ?? 0) ||
    graph.revision !== input.expectedRevision ||
    graph.version !== input.expectedVersion
  )
    throw new SceneGraphError(409, 'The scene changed. Reload it and check the object before saving.')
  const revision = graph.revision + 1
  const next: SceneGraphState = { bindings: [], events: [], relations: [], annotations: [], ...state, revision }
  if (input.op === 'remove') {
    if (![...graph.relations, ...graph.annotations].some((item) => item.id === input.id))
      throw new SceneGraphError(404, 'This relation or annotation no longer exists.')
    next.annotations = next.annotations.filter((item) => item.id !== input.id)
    next.relations = next.relations.filter((item) => item.id !== input.id)
    return next
  }
  const node = requireNode(graph, input.id, input.op === 'confirm' || input.op === 'split')
  // Keep an observation binding even for a pre-existing Thing. It gives deletion and retention an owner.
  function bind(source: SceneGraphNode, thingId: string, label: string) {
    const chosen = new Set(source.observations.map((o) => JSON.stringify([o.scanId, o.objectId])))
    next.bindings = next.bindings.filter((b) => !chosen.has(JSON.stringify([b.scanId, b.objectId])))
    if (next.separated) next.separated = next.separated.filter((b) => !chosen.has(JSON.stringify([b.scanId, b.objectId])))
    for (const { scanId, objectId } of source.observations)
      next.bindings.push({ scanId, objectId, thingId, label, revision })
  }
  function preserve(source: SceneGraphNode) {
    if (!next.bindings.some((b) => b.thingId === source.id)) bind(source, source.id, source.label)
  }
  switch (input.op) {
    case 'split': {
      const { scanId, objectId } = input
      const source = node.observations.find(o => o.scanId === scanId && o.objectId === objectId)
      if (!source?.canSplit || node.observations.length < 2)
        throw new SceneGraphError(422, 'Choose a linked observation. Keep the original anchor with its object.')
      // Never confirm the remainder of an unreviewed automatic group as a side effect.
      if (!node.reviewRequired) preserve(node)
      const keep = (b: { scanId: string; objectId: string }) => b.scanId !== scanId || b.objectId !== objectId
      next.bindings = next.bindings.filter(keep)
      next.separated = [...(next.separated ?? []).filter(keep), { scanId, objectId }]
      break
    }
    case 'confirm': {
      const target = input.thingId && input.thingId !== node.id ? requireNode(graph, input.thingId) : node
      if (target !== node && !node.reviewRequired)
        throw new SceneGraphError(
          422,
          'Link a candidate to a confirmed object. Two confirmed objects cannot be merged.',
        )
      const label = input.label ?? target.label
      bind(node, target.id, label)
      if (target !== node) bind(target, target.id, label)
      break
    }
    case 'state':
      preserve(node)
      next.events = [
        ...next.events,
        {
          nodeId: node.id,
          key: input.key,
          value: input.value,
          evidence: input.evidence ?? 'Operator observation',
          observedAt,
          revision,
          observationVersion: node.observationVersion,
        },
      ]
      break
    case 'relate': {
      const target = requireNode(graph, input.to)
      validateEdge(graph, node, target, input.relation)
      preserve(node)
      preserve(target)
      const previous = next.relations.find(
        (r) => r.from === node.id && r.to === target.id && r.relation === input.relation,
      )
      next.relations = [
        ...next.relations.filter((r) => r !== previous),
        {
          id: previous?.id ?? 'rel-' + revision,
          from: node.id,
          to: target.id,
          relation: input.relation,
          evidence: input.evidence,
          observedAt,
          revision,
          fromVersion: node.observationVersion,
          toVersion: target.observationVersion,
        },
      ]
      break
    }
    case 'annotate':
      if (!node.observations[0]?.metric) throw new SceneGraphError(422, 'This object needs a metric placement.')
      preserve(node)
      next.annotations = [
        ...next.annotations,
        {
          id: 'annotation-' + revision,
          nodeId: node.id,
          kind: input.kind,
          title: input.title,
          offset: input.offset,
          revision,
          frameVersion: node.frameVersion,
        },
      ]
      break
  }
  return next
}

/** When the last source of an identity leaves a Place, its decisions leave too. */
export function pruneSceneGraph(state: SceneGraphState, validScanIds: ReadonlySet<string>): SceneGraphState {
  const bindings = state.bindings.filter((b) => validScanIds.has(b.scanId))
  const separated = state.separated?.filter((b) => validScanIds.has(b.scanId))
  if (bindings.length === state.bindings.length && separated?.length === state.separated?.length) return state
  const alive = new Set(bindings.map((b) => b.thingId))
  return {
    revision: state.revision + 1,
    bindings,
    ...(separated ? { separated } : {}),
    events: state.events.filter((event) => alive.has(event.nodeId)),
    relations: state.relations.filter((edge) => alive.has(edge.from) && alive.has(edge.to)),
    annotations: state.annotations.filter((a) => alive.has(a.nodeId)),
  }
}
