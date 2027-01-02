// Positions and box sizes use metres in Scan's right-handed Y-up frame.
// Only the recorded points in observed came from the source walk.
export type Kind = 'book' | 'chair' | 'table'
export type Vec = [number, number, number]
export type Triple<T> = { book: T; chair: T; table: T }
export type Recorded = { objectId: string; positionM: Vec; accuracyM: number }
export interface Observed {
  sourceId: string
  roomName: string
  observedAt: string
  simulated: boolean | null
  objects: Triple<Recorded>
}
export interface Inferred {
  method: 'support-boxes-v1'
  floorY: number
  sizesM: Triple<Vec>
  bookSupport: 'table' | 'floor' | 'unknown'
}
export interface Proposed {
  positionsM: Triple<Vec>
  bookSupport: 'table' | 'floor'
}
export interface Twin {
  schema: 'companion.twin.v1'
  observed: Observed
  inferred: Inferred
  proposed: Proposed
}
export interface Scene {
  positionsM: Triple<Vec>
  sizesM: Triple<Vec>
  floorY: number
}
