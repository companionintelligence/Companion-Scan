/**
 * A Place's type: what New place makes (D7), and the words each type goes by.
 *
 * A Place is a whole building with its rooms as Areas, not one Place per room: the frame, the world and the
 * share boundary belong to the Place, and a house made of one Place per room is a chain of independent frames that
 * nothing relates (ADR 0011, F3). The form used to start on Room, which is what produced that chain. The scanner's New
 * place (src/project/place-list.ts, docs/factory/29-footprint-redesign/0004) makes a Building and asks only what the
 * place is used as (`placeKind`). Every Place already saved keeps its type.
 *
 * In its own module so the default is one value a test can read. Node-API-free and DOM-free (ADR 0002).
 */
import type { PlaceType } from '../world/types.ts'

/** The type New place makes. **Adopted, not measured (ADR 0005 rule 5):** the owner's recommendation (D7). */
export const NEW_PLACE_DEFAULT_TYPE: PlaceType = 'building'

/** The four types, in the order they are listed. */
export const NEW_PLACE_TYPE_OPTIONS: ReadonlyArray<{ value: PlaceType; label: string }> = [
  { value: 'building', label: 'Building' },
  { value: 'floor', label: 'Floor' },
  { value: 'room', label: 'Room' },
  { value: 'other', label: 'Other' },
]

/** The label of each type: the one the editor's Place picker names a Place's level by (`src/viewer/viewer.ts`). */
export const PLACE_TYPE_LABELS: Record<PlaceType, string> = Object.fromEntries(
  NEW_PLACE_TYPE_OPTIONS.map(({ value, label }) => [value, label]),
) as Record<PlaceType, string>
