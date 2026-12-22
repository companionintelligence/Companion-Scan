/** Replay a bounded timestamp export on stdin. No ROS runtime, bag deserialization,
 * arbitrary topics, file destinations, robot commands or live Scan server. */
import { z } from 'zod'
import { MAX_CAPTURE_POSE_AGE_MS } from '../src/shared/keyframe-epoch.ts'
import { liveCaptureSchema, liveDiagnostic } from '../server/scene_agent/capture.ts'

const ms = z.number().int().min(0).max(86_400_000)
const sequence = z.number().int().nonnegative()
const base = { atMs: ms, epoch: sequence }
const header = z.strictObject({
  kind: z.literal('start'), atMs: z.literal(0), epoch: sequence, receipts: z.boolean(),
  cameraFreshMs: z.number().int().min(1).max(10_000),
})
const event = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('odom'), stampMs: ms }),
  z.strictObject({ ...base, kind: z.literal('camera'), stampMs: ms, frame: sequence }),
  z.strictObject({ ...base, kind: z.literal('ack'), frame: sequence }),
  z.strictObject({ ...base, kind: z.literal('reset') }),
  z.strictObject({ ...base, kind: z.literal('disconnect') }),
  z.strictObject({ ...base, kind: z.literal('check') }),
])
const MAX_BYTES = 8 * 1024 * 1024
const invalid = () => new Error('Expected a bounded timestamp export in recording order.')

export function replayTelemetry(text: string) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw invalid()
  const lines = text.trimEnd().split('\n', 60_002)
  if (lines.length > 60_001) throw invalid()
  const row = (line: string) => {
    if (line.length > 512) throw invalid()
    try { return JSON.parse(line) as unknown } catch { throw invalid() }
  }
  const start = header.safeParse(row(lines[0]!))
  if (!start.success) throw invalid()
  const { receipts, cameraFreshMs, epoch: initialEpoch } = start.data
  let epoch = initialEpoch
  let clock = 0, resetAt = 0, disconnectedAt: number | null = null
  let pose: number | null = null, camera: number | null = null, acknowledged: number | null = null
  const pending = new Set<number>()
  let latestFrame = -1, acceptedPhotos = 0
  const dropped = { olderEpoch: 0, lateSample: 0, unpairedAck: 0, disconnected: 0 }
  const age = (stamp: number | null) => stamp === null ? null : clock - stamp
  function snapshot() {
    const poseAgeMs = age(pose), cameraAgeMs = age(camera)
    const poseFresh = poseAgeMs !== null && poseAgeMs <= MAX_CAPTURE_POSE_AGE_MS
    const cameraFresh = cameraAgeMs !== null && cameraAgeMs <= cameraFreshMs
    // A camera message is never a Scan upload. Only emit the capture shape
    // when the export explicitly includes successful server acknowledgements.
    const capture = receipts ? liveCaptureSchema.parse({
      epoch, poseAgeMs, acceptedPhotos, lastAcceptedAgeMs: age(acknowledged),
      target: null, state: epoch === initialEpoch ? 'unknown' : 'changed',
    }) : null
    const diagnostic = liveDiagnostic(poseFresh && disconnectedAt === null, capture ?? undefined)
    const next = disconnectedAt !== null ? 'Disconnected. Check the last recorded times and reconnect before scanning.'
      : epoch !== initialEpoch ? 'Tracking changed. Re-establish alignment before comparing observations.'
      : !poseFresh ? 'Wait for fresh odometry.'
      : !cameraFresh ? 'Wait for a fresh camera image.'
      : !capture ? 'No upload receipts in this recording. Check the saved walk.'
      : acceptedPhotos ? 'Review the saved photos before confirming a particular surface.' : diagnostic.next
    return { atMs: clock, epoch, disconnectedAt, poseAgeMs, cameraAgeMs, capture,
      evidence: capture ? diagnostic.evidence : 'No Scan upload receipts provided.', next, patchVerified: null }
  }
  const checks: ReturnType<typeof snapshot>[] = []
  for (const line of lines.slice(1)) {
    const parsed = event.safeParse(row(line))
    if (!parsed.success) throw invalid()
    const e = parsed.data
    if (e.atMs < clock || ('stampMs' in e && e.stampMs > e.atMs)) throw invalid()
    clock = e.atMs
    if (e.kind === 'reset') {
      if (e.epoch <= epoch) throw invalid()
      epoch = e.epoch
      resetAt = clock
      pose = camera = acknowledged = disconnectedAt = null
      acceptedPhotos = 0
      latestFrame = -1
      pending.clear()
      continue
    }
    if (e.epoch > epoch || (e.kind === 'ack' && !receipts)) throw invalid()
    if (e.epoch < epoch) { dropped.olderEpoch++; continue }
    if ('stampMs' in e && e.stampMs < resetAt) { dropped.lateSample++; continue }
    if (e.kind === 'check') {
      if (checks.length >= 500) throw invalid()
      checks.push(snapshot())
    } else if (disconnectedAt !== null) dropped.disconnected++
    else if (e.kind === 'disconnect') disconnectedAt = clock
    else if (e.kind === 'odom') {
      if (pose !== null && e.stampMs <= pose) dropped.lateSample++
      else pose = e.stampMs
    } else if (e.kind === 'camera') {
      if (e.frame <= latestFrame || (camera !== null && e.stampMs <= camera)) dropped.lateSample++
      else {
        camera = e.stampMs
        latestFrame = e.frame
        if (receipts) pending.add(e.frame)
      }
    } else if (pending.delete(e.frame)) {
      acknowledged = clock
      acceptedPhotos++
    } else dropped.unpairedAck++
  }
  if (!checks.length) throw invalid()
  return { source: 'recorded-telemetry', checks, dropped }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 2) throw invalid()
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of process.stdin) {
      bytes += chunk.length
      if (bytes > MAX_BYTES) throw invalid()
      chunks.push(chunk)
    }
    const result = replayTelemetry(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch {
    // Malformed recordings can contain arbitrary names, paths or credentials.
    process.stderr.write('Invalid telemetry. Supply a timestamp-only JSONL export on stdin.\n')
    process.exitCode = 1
  }
}
