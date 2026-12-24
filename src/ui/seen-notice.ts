/**
 * Where a warning is seen (CI-Engineering#614). `#status-text` is hidden on the phone (./fp/camera.ts), so a line
 * written there alone is never read. These were: the storage nearly full, a walk kept after the app closed and what the
 * scan outbox says of a waiting scan the server refused or the phone gave up sending, or of one it had no room to keep.
 *
 * Each is said where the person is as it happens. While a walk shows the camera it is a toast over it, the way a
 * sticky line is (main.ts `setStatus`). Anywhere else it is a card on Home (./fp/home.ts `notice`), which stays until
 * its action or Not now closes it: a toast is gone in 4 s and Home has no camera to hide it. The status line still gets
 * the same words, written where it always was, for the side panel and the specs that read it.
 *
 * A scan that Finish's own save couldn't keep is said by the toast after the save's reload instead, on the page the
 * save goes to (./scan-summary.ts `savedNews`).
 */
import { eventToast } from './fp/camera.ts'
import { FINISH_COPY } from './fp/finish-copy.ts'
import { HOME_NOTICE_COPY } from './fp/home-copy.ts'
import type { HomeNotice } from './fp/home.ts'
import type { ErrorTone } from './fp/notices.ts'
import { SERVER_PROBLEM_COPY } from './fp/problem-copy.ts'
import type { ToastKind } from './fp/toast.ts'
import { previousRunNotice } from './previous-run.ts'
import { queueNoticeLines, type QueueMessage } from './queue-notice.ts'

export interface SeenNotice {
  /** What it is about: a newer notice with the same id takes the place of an older card. */
  id: string
  /** The status line's words: a headline, then `•` lines. */
  text: string
  tone: ErrorTone
  /** The card's action. The toast has none: a walk is under way and the action would take the person away from it. */
  action?: HomeNotice['action']
}

export interface NoticePlaces {
  /** The walk's camera, which says a notice while it shows. */
  camera: { readonly element: { readonly hidden: HTMLElement['hidden'] }, say(text: string, kind?: ToastKind): void } | null
  home: { notice(notice: HomeNotice): void } | null
}

const TOAST_KIND: Readonly<Record<ErrorTone, ToastKind>> = { error: 'err', warn: 'warn', neutral: 'info' }

/** A status line as a card's words: its headline, with its other lines as one sentence under it. */
export function cardWords(text: string): { message: string, note?: string } {
  const [first = '', ...rest] = text.split('\n')
  const message = eventToast(first).message
  const note = eventToast(rest.join('\n')).message
  return note ? { message, note } : { message }
}

/** Says `notice` where it is seen: over the camera while it shows, else on Home. Which, or null with neither here. */
export function sayWhereSeen(notice: SeenNotice, places: NoticePlaces): 'camera' | 'home' | null {
  if (places.camera && !places.camera.element.hidden) {
    places.camera.say(eventToast(notice.text).message, TOAST_KIND[notice.tone])
    return 'camera'
  }
  if (!places.home) return null
  places.home.notice({ id: notice.id, ...cardWords(notice.text), tone: notice.tone, ...(notice.action ? { action: notice.action } : {}) })
  return 'home'
}

/**
 * The storage check's warning (main.ts `checkStorageQuota`). With the AI model a large share of what is used it names
 * the model as the thing to remove. Open Settings is where Remove is.
 */
export function storageNotice(modelHeavy: boolean, openSettings: () => void): SeenNotice {
  return modelHeavy
    ? {
        id: 'storage',
        text: 'Storage nearly full\n• Remove the AI model in Settings to free space',
        tone: 'warn',
        action: { label: SERVER_PROBLEM_COPY.openSettings, run: openSettings },
      }
    : { id: 'storage', text: 'Storage nearly full\n• Old sessions may not save', tone: 'warn' }
}

/** The walk the store kept after the app closed (DetectionStore.resumeLatestSession), with the drawer it is in. */
export function keptWalkNotice(count: number, openPastScans: () => void): SeenNotice {
  return { id: 'kept-walk', text: previousRunNotice(count), tone: 'neutral', action: { label: HOME_NOTICE_COPY.pastScans, run: openPastScans } }
}

/** The scan outbox's notices that are news, by type, with whether Scans on this phone is where to go next. */
const OUTBOX_NEWS: Readonly<Partial<Record<string, { id: string, scans: boolean }>>> = {
  'offline-rejected': { id: 'scan-refused', scans: true },
  'offline-gave-up': { id: 'scan-gave-up', scans: true },
  // From the scan outbox only one thing says this (src/capture/scan-outbox.ts): it had no room to keep the scan.
  'offline-queue-failed': { id: 'scan-not-kept', scans: false },
}

/**
 * What the scan outbox said of a scan it couldn't send or keep, in the status line's own words (./queue-notice.ts
 * `queueNoticeLines`). Null for the rest: a scan kept to send later, or sent, is no failure to warn of.
 */
export function outboxNews(message: QueueMessage, openScans: () => void): SeenNotice | null {
  const news = message.type ? OUTBOX_NEWS[message.type] : undefined
  const text = news ? queueNoticeLines(message)?.status : undefined
  if (!news || !text) return null
  return { id: news.id, text, tone: 'error', ...(news.scans ? { action: { label: FINISH_COPY.scansOnPhone, run: openScans } } : {}) }
}
