/** JSON contract shared by the Place editor, the read-only agent and AR clients. */
import type { Vec3 } from './types.ts'

export const SCENE_RELATIONS = [
  'on',
  'inside',
  'near',
  'above',
  'below',
  'part-of',
  'controls',
  'opens',
  'powers',
  'connected-to',
] as const
export type SceneRelationKind = (typeof SCENE_RELATIONS)[number]
export const SCENE_ANNOTATIONS = ['dashboard', 'label', 'note'] as const
export type SceneAnnotationKind = (typeof SCENE_ANNOTATIONS)[number]

/** The only persisted records are operator decisions. Each read rebuilds geometry from the live scan tags. */
export interface SceneBinding {
  scanId: string
  objectId: string
  thingId: string
  label: string
  revision: number
}

export interface SceneStateEvent {
  nodeId: string
  key: string
  value: string
  evidence: string
  observedAt: string
  revision: number
  observationVersion: string
}
export interface StoredSceneRelation {
  id: string
  from: string
  to: string
  relation: SceneRelationKind
  evidence: string
  observedAt: string
  revision: number
  fromVersion: string
  toVersion: string
}

export interface StoredSceneAnnotation {
  id: string
  nodeId: string
  kind: SceneAnnotationKind
  title: string
  /** Translation relative to the current object centre, aligned to the scene's X/Y/Z axes. */
  offset: Vec3
  revision: number
  frameVersion: string
}

export interface SceneGraphState {
  revision: number
  bindings: SceneBinding[]
  /** Explicitly detached observations stay separate across automatic matching and export. */
  separated?: Array<Pick<SceneBinding, 'scanId' | 'objectId'>>
  events: SceneStateEvent[]
  relations: StoredSceneRelation[]
  annotations: StoredSceneAnnotation[]
}

export interface SceneObservation {
  /** Set only when detaching this observation leaves the original identity intact. */
  canSplit?: boolean
  /** Best supporting frame, fetched separately through the existing photo access check. */
  sourceView?: {
    file: string; imageSha256: string; bboxPx: number[]
    support?: { views: number; samples: number; coverage: number; maskSha256: string; index: number; source?: string }
  }
  scanId: string
  objectId: string
  targetId: string
  position: Vec3
  capturedAt: string | null
  confidence: number | null
  source: string
  stale: boolean
  metric: boolean
  /** May be compared across scans only in a current, shared placement. */
  placed: boolean
}

export interface SceneGraphNode {
  /** Stable even after confirming an individual candidate. Linking to a Thing uses that Thing's ID instead. */
  id: string
  thingId: string | null
  label: string
  position: Vec3
  earthPosition?: import('./scan-geo.ts').EarthPoint & { approximate: boolean; placementAccuracyM: number | null }
  reviewRequired: boolean
  temporal: boolean
  stale: boolean
  observations: SceneObservation[]
  state: Record<string, string>
  history: (SceneStateEvent & { stale: boolean })[]
  observationVersion: string
  frameVersion: string
}

export interface SceneRelation extends StoredSceneRelation {
  stale: boolean
  category: 'spatial' | 'functional' | 'part'
  distanceM: number | null
}
export interface SceneAnnotation extends StoredSceneAnnotation {
  position: Vec3
  stale: boolean
}

export interface SceneGraph {
  revision: number
  /** Includes frame, live geometry and state. Compare it together with revision on every edit. */
  version: string
  frame: 'scene'
  nodes: SceneGraphNode[]
  relations: SceneRelation[]
  annotations: SceneAnnotation[]
  total: number
}

export interface SceneGraphQuery {
  id?: string
  label?: string
  scanId?: string
  relation?: string
  limit?: number
}

type SceneGraphOperation =
  | { op: 'confirm'; id: string; label?: string; thingId?: string }
  | { op: 'split'; id: string; scanId: string; objectId: string }
  | { op: 'state'; id: string; key: string; value: string; evidence?: string }
  | { op: 'relate'; id: string; to: string; relation: SceneRelationKind; evidence: string }
  | { op: 'annotate'; id: string; kind: SceneAnnotationKind; title: string; offset: Vec3 }
  | { op: 'remove'; id: string }

export type SceneGraphPatch = SceneGraphOperation & { expectedRevision: number; expectedVersion: string }
