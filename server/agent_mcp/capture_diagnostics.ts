/** Read-only capture facts. An upload receipt says nothing about which wall a photo shows. */
import { z } from 'zod'
import type { ScanInput } from './place_facts.ts'

const integer = z.number().int().nonnegative()
const receiveTime = z.iso.datetime()
export const captureSchema = z.strictObject({
  retainedPhotos: integer.nullable(),
  lastReceivedAt: receiveTime.nullable().describe('Last server receipt among retained photos, UTC. A retry can arrive after capture.'),
  lastReceivedEpoch: integer.nullable(),
  floorEpoch: integer.nullable(),
  tracking: z.enum(['different-frames', 'one-recorded-frame', 'unknown']),
  registrationStale: z.boolean(),
  patchVerified: z.null().describe('Neither a receipt nor the absence of a plan warning verifies a particular surface.'),
  next: z.string(),
})

type Frame = { epoch: number | null; run: string | null; at: number | null }
export type ReceiptSummary = Pick<z.infer<typeof captureSchema>, 'lastReceivedAt' | 'lastReceivedEpoch' | 'tracking'> & {
  // Used only to compare the floor and retained frames, even when receipts are missing.
  photoEpoch: number | null
}

const epochOf = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null

/** Join by the original filename and index, never log order or post-purge ordinal.
 * Keep only the small fields needed for comparing retained frames. */
export function receiptReader(files: readonly string[], meta: Record<string, unknown>) {
  const retained = new Set(files)
  const frames = new Map<string, Frame | null>()
  return {
    add(row: Record<string, unknown>) {
      const { file, index, receivedAt, epoch, arRunId } = row
      if (typeof file !== 'string' || !retained.has(file)) return
      if (frames.has(file) || index !== Number(file.slice(3, 8))) {
        frames.set(file, null)
        return
      }
      frames.set(file, {
        epoch: epochOf(epoch),
        run: typeof arRunId === 'string' && arRunId.trim() ? arRunId : null,
        at: typeof receivedAt === 'number' && Number.isSafeInteger(receivedAt) && receivedAt > 0 && receivedAt <= Date.now()
          ? receivedAt : null,
      })
    },
    summary(): ReceiptSummary {
      const epochs = new Set<number>()
      const runs = new Set<string>()
      let complete = frames.size === files.length && !!files.length
      let timed = complete
      let newest = 0, lastReceivedEpoch: number | null = null
      for (const frame of frames.values()) {
        if (frame?.epoch == null) complete = false
        else epochs.add(frame.epoch)
        if (frame?.run) runs.add(frame.run)
        else complete = false
        if (!frame?.at) timed = false
        else if (frame.at > newest) {
          newest = frame.at
          lastReceivedEpoch = frame.epoch
        } else if (frame.at === newest && lastReceivedEpoch !== frame.epoch) lastReceivedEpoch = null
      }
      // An epoch number is local to a run. Compare both recorded floor/run
      // references before discarding identifiers. Never export a run ID.
      const walk = meta.walk as { arRunId?: unknown } | null
      for (const id of [meta.arRunId, walk?.arRunId]) {
        if (id == null) continue
        if (typeof id === 'string' && id.trim()) runs.add(id)
        else complete = false
      }
      return {
        lastReceivedAt: timed ? new Date(newest).toISOString() : null,
        lastReceivedEpoch: timed ? lastReceivedEpoch : null,
        tracking: runs.size > 1 || epochs.size > 1 ? 'different-frames' : complete ? 'one-recorded-frame' : 'unknown',
        photoEpoch: epochs.size === 1 ? [...epochs][0]! : null,
      }
    },
  }
}

export function savedCapture(input: ScanInput, unverifiedEdges = 0): z.infer<typeof captureSchema> {
  const sidecar = input.meta.frameEpochs as { version?: unknown; floorEpoch?: unknown } | null
  const floorEpoch = sidecar?.version === 1 ? epochOf(sidecar.floorEpoch) : null
  const receipts = input.receipts
  const tracking = floorEpoch !== null && receipts?.photoEpoch != null && receipts.photoEpoch !== floorEpoch
    ? 'different-frames' : receipts?.tracking ?? 'unknown'
  const retainedPhotos = input.frameCount ?? null
  const next = input.registrationStale || tracking === 'different-frames'
    ? 'Check alignment at the same floor marks before combining observations.'
    : unverifiedEdges ? 'Open the floor plan and capture both ends of the dashed edge with the floor junction in view.'
    : retainedPhotos === 0 ? 'Capture and save an overlapping pair of photos of the area.'
    : 'Review the photos against the target. Include the same feature from a second position.'
  return {
    retainedPhotos, lastReceivedAt: receipts?.lastReceivedAt ?? null, lastReceivedEpoch: receipts?.lastReceivedEpoch ?? null,
    floorEpoch, tracking, registrationStale: !!input.registrationStale, patchVerified: null, next,
  }
}
