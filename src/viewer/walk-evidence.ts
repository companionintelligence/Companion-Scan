import { knownRoomLabel } from '../shared/quest-frame-tags.ts'
import { visibleTags, type Frame } from './walk-model.ts'

/** Built once from one reviewInput result. A gap in the original photo numbers
 * is normal. A tracking break (even on an untagged photo) ends a segment. */
export function photoEvidence(frames: readonly Frame[]) {
  const rows = frames.map((frame) => ({
    frame,
    strong: new Set(visibleTags(frame.tags, true, '').map(t => t.labels[0])),
  }))
  return (value: string, through: Frame) => {
    const label = knownRoomLabel(value)
    const end = frames.indexOf(through)
    const photos: Frame[] = []
    if (!label || end < 0) return { state: 'unavailable', photos } as const

    let epoch: number | undefined
    let first: Frame | undefined
    let unpaired = false, uncertain = false
    let lastIndex = -1
    for (let i = 0; i <= end; i++) {
      const { frame, strong } = rows[i]
      if (frame.index <= lastIndex) return { state: 'unavailable', photos: [] } as const
      lastIndex = frame.index
      const tracked = frame.device && frame.epochKnown
      if (!tracked || epoch !== frame.epoch) first = undefined
      epoch = tracked ? frame.epoch : undefined
      if (!tracked || !strong.has(label)) {
        if (frame.tags.some(t => t.label === label)) uncertain = true
        continue
      }
      // A repeated class is evidence about photos, never object identity or count.
      if (!first) {
        first = frame
        unpaired = true
      } else {
        if (photos.length === 0 || photos[photos.length - 1].index < first.index) photos.push(first)
        photos.push(frame)
      }
    }
    const state = photos.length ? 'supported' : unpaired ? 'single' : uncertain ? 'uncertain' : 'none'
    return { state, photos } as const
  }
}
