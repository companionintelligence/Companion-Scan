import type { SceneAnnotationKind, SceneGraphNode, SceneGraph, SceneAnnotation } from '../world/scene-graph.ts'
import type { Vec3 } from '../world/types.ts'

export interface OverlayDraft {
  kind: SceneAnnotationKind
  offset: Vec3
  title: string
}

export interface DisplayOverlay extends OverlayDraft {
  node: SceneGraphNode
  position: Vec3
  detail: string
  preview: boolean
}

/** A small, deterministic command language. An unsupported or mismatched target never gets a fallback object. */
export function overlayIntent(request: string, selected: SceneGraphNode, number: number): OverlayDraft {
  const text = request.trim()
  const title = text.match(/["“]([^"“”]+)["”]/)?.[1]?.trim()
  const phrase = text
    .replace(/["“][^"“”]+["”]/, '')
    .replace(/[.!?]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
  const match = phrase.match(
    /^(?:(?:add|put|create|place|show|display|pin) )?(?:a |an |the )?(?:floating )?(dashboard|label|note)(?: (?:saying|named|called|reading))?(?: (above|over|on|under|below|beside|left of|right of)(?: (.+))?)?$/i,
  )
  if (!match) throw new Error('Try “Show a dashboard above this object” or “Add a label \"Office\"”.')
  const [, kind, direction, target] = match
  const name = target?.toLowerCase().replace(/^(?:(?:this|the|selected) )+/, '')
  const generic = ['this', 'it', 'object', 'thing', 'selection', '#' + number]
  const words = selected.label.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  if (name && !generic.includes(name) && name !== selected.label.toLowerCase() && !words.includes(name)) {
    throw new Error('That name does not match the selected object. Pick the object by number, then use “this object”.')
  }
  const offset = { x: 0, y: 0.4, z: 0 }
  switch (direction?.toLowerCase()) {
    case 'under':
    case 'below':
      offset.y = -0.4
      break
    case 'on':
      offset.y = 0
      break
    case 'beside':
    case 'right of':
      offset.y = 0
      offset.x = 0.45
      break
    case 'left of':
      offset.y = 0
      offset.x = -0.45
      break
  }
  if (kind.toLowerCase() === 'note' && !title) throw new Error('Add the text of your note in double quotes.')
  if (title && (title.length > 120 || /[<>\n\r]/.test(title)))
    throw new Error('Use a single line of up to 120 characters without angle brackets.')
  return { kind: kind.toLowerCase() as SceneAnnotationKind, offset, title: title || selected.label }
}

export function displayOverlay(node: SceneGraphNode, draft: OverlayDraft, preview = true): DisplayOverlay {
  const p = node.position,
    d = draft.offset
  const state = Object.entries(node.state).map(([key, value]) => key + ' · ' + value)
  const count = node.observations.length
  const detail =
    draft.kind === 'dashboard'
      ? state.length
        ? state.slice(0, 3).join('   /   ')
        : count + (count === 1 ? ' observation' : ' observations') + ' · ' + node.label
      : draft.kind === 'note'
        ? node.label
        : ''
  return { ...draft, node, position: { x: p.x + d.x, y: p.y + d.y, z: p.z + d.z }, preview, detail }
}

export function savedOverlays(graph: SceneGraph): DisplayOverlay[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  return graph.annotations.flatMap((entry: SceneAnnotation) => {
    const n = nodes.get(entry.nodeId)
    return n && !entry.stale && !n.stale && !n.reviewRequired && !n.temporal ? [displayOverlay(n, entry, false)] : []
  })
}
