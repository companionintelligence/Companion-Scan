import type { ObservationReference } from './field-observation.ts'

/** A manual reference. Only meaningful on the named geometry revision.
 * No scan filename, coordinate frame or Place access is conveyed by it. */
export interface WallPin extends Pick<ObservationReference, 'id' | 'updatedAt'> {
  source: string
  wall: number
  along: number
  up: number
}
export interface TeamTicket {
  ticket: string
  text: string
  expires: number
  reported: boolean
}
export interface TeamWork {
  sent: (TeamTicket & { id: string; taskId: string; updatedAt: number })[]
  received: TeamTicket[]
}
