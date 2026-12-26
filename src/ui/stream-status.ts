/**
 * What the scanner says of its camera-frame stream (src/capture/keyframes.ts). Here rather than in main.ts so that the
 * words are tested without the scanner.
 */
import { SignInRequiredError, type StreamerStatus } from '../capture/keyframes.ts'

/**
 * Said for a start the server refused for sign-in, an automatic one too: the person expects frames to be sent. Null
 * otherwise. Only the status of that refusal says it: a stop after refused frames is not one (those are kept, and that
 * was said with the first).
 */
export function startRefusedNotice(status: Pick<StreamerStatus, 'startRefused'>): string | null {
  return status.startRefused ? '⚠ Camera frames are not being sent\n• Sign in, then turn on Photos for 3D under More' : null
}

/**
 * What turning on Photos for 3D says when the start failed. Null for a refused sign-in: the status has said what to do.
 * `loginAsks`: a login in front of the server turned it away, which the stream takes for no answer.
 */
export function startFailedNotice(error: unknown, loginAsks = false): string | null {
  if (loginAsks) return startRefusedNotice({ startRefused: true })
  return error instanceof SignInRequiredError ? null : '✕ Streaming failed\n• Is the server up?'
}
