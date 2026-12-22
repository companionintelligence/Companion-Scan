/** A bounded snapshot reported by the scanner at question time. No room, run, target ID or coordinates. */
import { z } from 'zod'
import { MAX_CAPTURE_POSE_AGE_MS } from '../../src/shared/keyframe-epoch.ts'
import { BLOCKED_VIEW_HINT, GUIDE_QUESTION } from '../../src/shared/scene-tasks.ts'
import type { captureSchema } from '../agent_mcp/capture_diagnostics.ts'

const age = z.number().int().min(0).max(86_400_000).nullable()
export const liveCaptureSchema = z.strictObject({
  epoch: z.number().int().nonnegative(), poseAgeMs: age,
  acceptedPhotos: z.number().int().min(0).max(100_000), lastAcceptedAgeMs: age,
  target: z.enum(['floor', 'wall', 'ceiling', 'object']).nullable(),
  state: z.enum(['pending', 'angles', 'support', 'changed', 'unknown']),
  repeatedBlock: z.literal(true).optional(),
}).refine(c => c.acceptedPhotos > 0 || c.lastAcceptedAgeMs === null)
  .refine(c => !c.repeatedBlock || c.state === 'pending' && !!c.target && c.acceptedPhotos >= 2)
  .refine(c => !['support', 'angles'].includes(c.state) || !!c.target && c.acceptedPhotos >= (c.state === 'angles' ? 2 : 1))

const another = 'Keep the marked feature in view and take another photo from a different position.'
const unknown = 'I can’t match a named spot to an accepted photo here.'

export function liveDiagnostic(tracking: boolean, capture?: z.infer<typeof liveCaptureSchema>) {
  if (!capture) return {
    evidence: 'This summary has no camera timing or upload receipts.',
    next: tracking ? another : 'Recover tracking before you continue.',
  }
  const { acceptedPhotos, epoch, lastAcceptedAgeMs: age, poseAgeMs, state, target } = capture
  const photos = acceptedPhotos + (acceptedPhotos === 1 ? ' photo' : ' photos')
  const latest = age === null ? '' : ' Latest acknowledgement ' + (age < 1000 ? 'under a second' : Math.floor(age / 1000) + ' s') + ' ago.'
  const pose = !tracking ? 'Tracking unavailable.' : poseAgeMs == null ? 'Pose age unknown.' : 'Pose age ' + poseAgeMs + ' ms.'
  const evidence = 'At question time the scanner reported ' + photos + ' acknowledged in tracking segment ' + epoch + '. ' + pose + latest
  const stale = poseAgeMs === null || poseAgeMs > MAX_CAPTURE_POSE_AGE_MS
  const next = state === 'changed' ? 'Tracking changed. Re-establish alignment and select the target again.'
    : !tracking ? 'Recover tracking before you continue.'
    : stale ? 'Wait for a fresh camera pose before capturing the next view.'
    : capture.repeatedBlock ? BLOCKED_VIEW_HINT
    : state === 'support' ? 'The scanner reports depth support at the selected ' + target + ' patch. Check the photo shown in the guide.'
    : state === 'angles' ? 'Two angles include the selected ' + target + ' patch. Depth remains uncertain. Check the photo shown in the guide.'
    : !acceptedPhotos ? 'Check the upload queue, then take an overlapping photo of the target.'
    : !target ? 'Open Guide rescan and select a spot to check.' : another
  return { evidence, next, needsPose: !tracking || stale, selected: !!target && state !== 'unknown' }
}

export function savedDiagnostic(capture?: z.infer<typeof captureSchema>) {
  if (!capture) return { evidence: 'No single walk selected.', next: 'Select one saved walk to check its uploads and tracking.' }
  const { retainedPhotos: n, lastReceivedAt, tracking, registrationStale } = capture
  const photos = n === null ? 'No retained photo count available.' : 'This saved walk retains ' + n + (n === 1 ? ' photo.' : ' photos.')
  const received = lastReceivedAt ? ' Last received ' + lastReceivedAt + '.' : ' Receipt time unavailable.'
  const frame = registrationStale ? ' Place alignment changed.' : tracking === 'different-frames'
    ? ' Different tracking frames are recorded.' : tracking === 'unknown' ? ' Tracking continuity is unknown.' : ' One tracking frame is recorded.'
  return { evidence: photos + received + frame, next: capture.next }
}

/** Give capture questions a deterministic answer. A mark on a wall never identifies
 * the wall a person named, even when the device reports valid depth on that mark. */
export function captureAnswer(question: string, diagnostic: ReturnType<typeof liveDiagnostic>) {
  const q = question.toLowerCase().trim().replace(/[.?!]+$/, '').trim()
  // Only an explicit reference to the guide can use its selected patch.
  // A named doorway or a material in a photograph needs separate evidence.
  const pinned = /^(?:did (?:i|we) (?:get|capture|scan)|have (?:i|we) (?:got|captured|scanned)) (?:the |this )(?:marked|selected|pinned) (?:spot|target|patch)(?: yet)?$/.test(q) ||
    /^is (?:the |this )(?:marked|selected|pinned) (?:spot|target|patch) (?:captured|verified|in the scan)(?: yet)?$/.test(q)
  const followUp = /^(?:do (?:i|we) (?:still )?need (?:another|a second) (?:angle|view|photo)|(?:what|where) should (?:i|we) (?:scan|rescan|photograph) next)$/.test(q) ||
    (question.trim().toLowerCase() === GUIDE_QUESTION.toLowerCase() && !!diagnostic.selected)
  if (pinned || followUp) {
    const lead = pinned && !diagnostic.selected ? 'I can’t verify a marked spot from this summary. ' : ''
    return { answer: lead + diagnostic.next + ' ' + diagnostic.evidence, toolsUsed: [], mode: 'evidence' as const }
  }
  const status = /\b(?:scan|capture|upload|tracking) (?:diagnostics|status)\b/.test(q) ||
    /\btracking (?:lost|shift(?:ed)?|reset|changed?|epoch|frame|segment|working)\b|\b(?:did|has|is) (?:my |the )?tracking\b/.test(q) ||
    /\b(?:(?:pose|camera) (?:age|freshness)|how (?:old|fresh) is (?:the |my )?(?:camera )?pose)\b/.test(q) ||
    (/\b(?:photos?|frames?|images?)\b/.test(q) && /\b(?:acknowledged|upload(?:ed)?|received?|arrive[ds]?|accepted)\b/.test(q))
  // “Is the floor covered by a rug?” is about materials. Require capture
  // language for passive descriptions, even if a named surface is present.
  const scanning = /\b(?:(?:re)?scans?|scanning|scanned|camera|photos?|frames?|capture|depth|tracking|upload)\b/.test(q)
  const surface = /\b(?:walls?|floors?|ceiling|doorway|door|target|patch|gap|rescan|surface)\b/.test(q) &&
    (/\b(?:did|have) (?:i|we|you) (?:get|got|scan|scanned|captur(?:e|ed)|cover(?:ed)?|miss(?:ed)?|finish(?:ed)?)\b/.test(q) ||
      /\bcaptured\b/.test(q) || (scanning && /\b(?:covered|verified|resolved|filled|closed the gap|complete)\b/.test(q) &&
        !/\bcovered (?:with|by|in) (?!the scan\b|my scan\b)/.test(q)))
  if (!status && !surface) return null
  return { answer: [diagnostic.evidence, ...(surface ? [unknown] : []), diagnostic.next].join(' '),
    toolsUsed: [], mode: 'evidence' as const }
}
