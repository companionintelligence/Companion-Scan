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
  return status.startRefused ? '⚠ Camera frames are not being sent\n• Sign in, then tap Stream' : null
}

/** The Stream button's title. */
export function streamButtonTitle(status: Pick<StreamerStatus, 'active' | 'sent' | 'offline' | 'signInNeeded'>): string {
  if (!status.active) return 'Stream keyframes to server'
  return `Streaming keyframes · ${status.sent} sent${status.offline ? ' · OFFLINE' : ''}${status.signInNeeded ? ' · SIGN IN' : ''}`
}

/** What a tap on Stream that failed says. Null for a refused sign-in: the status has said what to do. */
export function startFailedNotice(error: unknown): string | null {
  return error instanceof SignInRequiredError ? null : '✕ Streaming failed\n• Is the server up?'
}
