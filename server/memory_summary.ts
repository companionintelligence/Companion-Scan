/** Companion Memory summaries intentionally have no shape for media, position, or free text. */
import { knownFrameLabel, type QuestFrameTags } from '../src/shared/quest-frame-tags.ts'
import { legacyObjectName } from '../src/shared/object-id.ts'
import type { ScanObjectEdits } from '../src/shared/scan-object-edits.ts'
import { readSidecarDetections } from './world/sidecar_detections.ts'

// Common room labels outside the camera detector's vocabulary. Exact matches only, even for a user's edit.
const furniture = new Set(['armchair', 'cabinet', 'carpet', 'counter', 'curtain', 'desk', 'door', 'drawer', 'dresser',
  'lamp', 'light', 'mirror', 'monitor', 'plant', 'rug', 'shelf', 'sofa', 'stool', 'table', 'wardrobe', 'window'])

function commonNoun(label: string) {
  const name = label.trim().toLowerCase()
  return knownFrameLabel(name) ?? (furniture.has(name) ? name : 'other')
}

export function memoryLabelSummary(capture: Record<string, unknown>, edits: ScanObjectEdits, photos: QuestFrameTags[]) {
  const counts = new Map<string, { label: string; user_tags: number; capture_tags: number; photo_sightings: number }>()
  function row(label: string) {
    const name = commonNoun(label)
    let value = counts.get(name)
    if (!value) {
      value = { label: name, user_tags: 0, capture_tags: 0, photo_sightings: 0 }
      counts.set(name, value)
    }
    return value
  }
  for (const [index, detected] of readSidecarDetections(capture['detections']).entries()) {
    const edit = edits.byKey.get(detected.objectId ?? legacyObjectName(detected.label, index + 1))
    const label = edit?.label ?? detected.label
    if (edit?.hidden || !label.trim()) continue
    if (edit?.label || detected.labelSource === 'user') row(label).user_tags++
    else row(label).capture_tags++
  }
  for (const object of edits.added) if (!object.edit.hidden) row(object.label).user_tags++
  for (const frame of photos) for (const detection of frame.detections) row(detection.label).photo_sightings++

  const labels = [...counts.values()].sort((a, b) => a.label < b.label ? -1 : a.label === b.label ? 0 : 1)
  const describe = (field: 'user_tags' | 'capture_tags' | 'photo_sightings') =>
    labels.filter(item => item[field]).map(item => `${item.label} × ${item[field]}`).join(', ') || 'none'
  const description = [
    `User labels — ${describe('user_tags')}.`,
    `Capture labels — ${describe('capture_tags')}.`,
    `Unreviewed photo sightings — ${describe('photo_sightings')}.`,
    'These counts can include repeated views of the same object. Locations and unique object counts are unknown.',
  ].join(' ')
  return { labels, description }
}
