/** Private field evidence. Project and room are labels, never authorization. */
export const OBSERVATIONS_PATH = '/api/scan/observations'

/** Coordinates are fractions of the upright, unmarked source image. */
export interface ObservationMark {
  kind: 'arrow' | 'circle'
  x: number
  y: number
  x2: number
  y2: number
}

export interface ObservationTask {
  id: string
  text: string
  review: 'needed' | 'attached' | 'verified'
}

export interface FieldObservation {
  id: string
  updatedAt: number
  capturedAt: number
  title: string
  room?: string
  project?: string
  note?: string
  media?: string
  audio?: string
  marks?: ObservationMark[]
  checklist: ObservationTask[]
}

export interface ObservationReceipt {
  id: string
  updatedAt: number
  receivedAt: number
}

export interface ObservationReference {
  id: string
  updatedAt: number
  receivedAt?: number
}

export interface ObservationBrief {
  draft: string
  sources: Array<ObservationReceipt & {
    reference: 'A' | 'B'
    capturedAt: number
    title: string
    media: 'photo' | 'video' | 'none'
    counts: { open: number; documented: number; approved: number }
    checklist: ObservationTask[]
  }>
}
