/**
 * A change the phone makes to a Place, written whole (PUT /projects/:id) on the Place as the server holds it (TAM-7).
 *
 * The phone keeps a copy of each Place, read when it was chosen, and a write sends the whole record back: a copy that
 * missed a change someone made since in the editor (a new name, a floor) wrote that change away. So the write names the
 * `updatedAt` it was made on (`expectedUpdatedAt`, a body field as the georeference's `expectedVersion` is: the phone is
 * on another origin, and the server's CORS admits no If-Match header), and the server answers 409 with the Place as it
 * is now when it changed since. The change is then made again on that Place and sent once more, so both people's
 * changes are kept. A second 409 is the caller's to report.
 *
 * Node-API-free (ADR 0002).
 */
import { capturePlaceRequest } from '../shared/api-base.ts'
import { captureDestination, destinationCurrent, type ScanDestination } from '../shared/scan-destination.ts'
import type { Project } from '../world/types.ts'

/** A whole Place to write, with the `updatedAt` of the Place it was made on. */
export type PlaceUpdate = Project & { expectedUpdatedAt?: number }

/** Sends one whole Place as the JSON body of PUT /projects/:id. Null when it could not be sent at all. */
export type PlaceSend = (update: PlaceUpdate, owner?: ScanDestination | null) => Promise<Response | null>

/**
 * Writes `change(place)`, naming the version `place` is, and when the server says the Place changed since, writes
 * `change` of the Place it answered with once more. Answers with the last response, for readCreatedPlace.
 */
export async function putPlaceChange(
  send: PlaceSend,
  place: Project,
  change: (place: Project) => Project,
): Promise<Response | null> {
  const active = capturePlaceRequest()
  const owner = captureDestination()
  const valid = () => active() && (!owner || destinationCurrent(owner))
  const updateOf = (base: Project): PlaceUpdate => ({ ...change(base), expectedUpdatedAt: base.updatedAt })
  if (!valid()) return null
  const first = await send(updateOf(place), owner)
  if (!valid()) return null
  if (first?.status !== 409) return first
  // Read from a copy, so the caller can still read the answer it is handed.
  const answer = await first.clone().json().catch(() => null) as { current?: Project } | null
  if (!valid()) return null
  const current = answer?.current
  if (!current || current.projectId !== place.projectId) return first
  const second = await send(updateOf(current), owner)
  return valid() ? second : null
}
