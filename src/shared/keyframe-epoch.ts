/**
 * The tracking epoch of keyframe records, as the server and the editor read it. A session's frames are in one coordinate
 * frame only while the runtime's tracking holds (src/ar/frame-epoch.ts), so a reader that places frames together uses
 * one epoch's (server/register/session_priors.ts, server/splat/splat_train_dataset.ts, src/viewer/mac-splat-plan.ts).
 *
 * Node-API-free (ADR 0002): both runtimes import it.
 */

/** Maximum held-pose age for capture, diagnostics and offline replay (ADR 0005). */
export const MAX_CAPTURE_POSE_AGE_MS = 200

/**
 * The epoch a record was taken in. A record with none (a session streamed by a build from before epochs, or a provider
 * with no signal) is in epoch 0, which is what the streamer writes for a provider that never reports one.
 */
export function recordEpoch(record: { epoch?: unknown }): number {
  const raw = record.epoch
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0
}

/** The epoch with the most frames, the lowest on a tie, or null for no frame. */
export function majorityEpoch(epochs: readonly number[]): number | null {
  const counts = new Map<number, number>()
  for (const epoch of epochs) counts.set(epoch, (counts.get(epoch) ?? 0) + 1)
  let best: number | null = null
  for (const [epoch, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (best === null || count > counts.get(best)!) best = epoch
  }
  return best
}
