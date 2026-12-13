/**
 * What the page says about the offline upload queue, whichever queue it was: the service worker's
 * (public/sw.js, through src/pwa.ts's message listener) or the page's own in a native shell
 * (src/page-upload-queue.ts). One table of words for both.
 *
 * FN-011: every queued write used to read "Offline - scan queued for sync", the keyframe uploads, Place
 * writes and processing requests included, and every one wrote "Saved offline - sync pending" into the
 * scan's autosave line. A queued write is now named by its kind. The worker records the kind in the
 * message, and in the queue id for a worker from before that. Only a scan upload touches the autosave
 * line, because only a scan upload is the scan being saved.
 *
 * FN-010: the status line is written through writeStatus() (./status-line.ts), so its hold applies.
 * A loss (dropped, gave up, rejected, not stored) is 'sticky', because it is an event the person must
 * be able to read. A queued or synced write is 'normal', so it does not hide a capture result that
 * just arrived; the autosave line carries the scan's state either way.
 *
 * An upload held because the server wants a sign-in also gets a banner, on the scanner's start screen and over the
 * editor, for as long as anything waits: what it is, why, and the sign-in the rest of the app uses. A status line is
 * soon written over, and the editor has none.
 */
import { RETRY_HELD_EVENT, queueKindOfId, type QueueKind } from '../page-upload-queue.ts'
import { apiUrl, isNativeShell } from '../shared/api-base.ts'
import { keepRunInNewTab } from '../shared/app-launch.ts'
import { UNSAID_DELETED_FRAMES_KEY } from '../shared/storage-keys.ts'
import { writeStatus, type StatusPriority } from './status-line.ts'

/** The fields of a queue message this module reads. Both queues post this shape. */
export interface QueueMessage {
  type?: string
  queueId?: string
  kind?: string
  status?: number
  message?: string
  /** On 'offline-queue-failed': 'queue-full' when held scans leave no room. */
  reason?: string
  /** On 'offline-held' (src/page-upload-queue.ts `QueueNotice`). */
  count?: number
  scans?: number
  what?: string
  here?: number
  elsewhere?: string[]
  added?: boolean
  /** On 'frames-held': why the frames for the server in use wait (src/capture/held-frames.ts `WaitReason`). */
  why?: string
  /** On the banner's own message: how many of what it names are camera frames, which are not kept past this run. */
  frames?: number
  /** ...and whether it names nothing else. */
  framesOnly?: boolean
}

export interface QueueNoticeLines {
  /** For #autosave-status, the scan's save line. Absent when the message is not about the scan. */
  autosave?: string
  /** For #status-text. Absent when the status line has nothing to add. */
  status?: string
  priority: StatusPriority
}

/** What a queued write of each kind is called in the status line. */
const QUEUED_STATUS: Record<QueueKind, string> = {
  scan: 'Offline — scan saved on this device\n• It syncs when you are back online',
  summary: 'Offline — summary saved on this device\n• It syncs when you are back online',
  session: 'Offline — camera session saved on this device\n• It syncs when you are back online',
  place: 'Offline — Place change saved\n• It syncs when you are back online',
  world: 'Offline — editor change saved\n• It syncs when you are back online',
  process: 'Offline — processing request held\n• It runs when you are back online',
  other: 'Offline — upload saved on this device\n• It syncs when you are back online',
}

/** The kind a message is about: the one it names, else the one in its queue id, else 'other'. */
export function noticeKind(message: QueueMessage): QueueKind {
  if (message.kind && Object.prototype.hasOwnProperty.call(QUEUED_STATUS, message.kind)) return message.kind as QueueKind
  return message.queueId ? queueKindOfId(message.queueId) : 'other'
}

/** The lines a queue message puts on screen, or null for a message that is not a queue notice. */
export function queueNoticeLines(message: QueueMessage): QueueNoticeLines | null {
  const kind = noticeKind(message)
  const aboutScan = kind === 'scan'
  switch (message.type) {
    case 'offline-queued':
      return { autosave: aboutScan ? 'Saved offline - sync pending' : undefined, status: QUEUED_STATUS[kind], priority: 'normal' }
    case 'offline-flushed':
      // sw.js only posts this for a delivered upload now; an older worker still controlling the page can post a 4xx through it.
      if (typeof message.status === 'number' && message.status >= 400) {
        return { autosave: 'Sync needs review', status: `Queued upload rejected (${message.status})`, priority: 'sticky' }
      }
      return { autosave: aboutScan ? 'Offline scan synced' : undefined, priority: 'normal' }
    case 'offline-queue-failed':
      return {
        autosave: message.reason === 'queue-full' ? 'Not saved - sign in to free the queue' : 'Not saved - storage full',
        status: message.message ?? 'Could not save this upload for later - device storage is full.',
        priority: 'sticky',
      }
    case 'offline-held':
      // Said when something new is held. A later pass that finds it still waiting only keeps the banner up.
      if (!message.added || !message.count) return null
      return {
        autosave: message.scans ? 'Waiting for sign-in' : undefined,
        status: `The server asked you to sign in\n• ${message.what} kept on this device`,
        priority: 'sticky',
      }
    case 'frames-held':
      // Said as a wait begins, and as it turns into one for a sign-in. Frames kept for another server, or with no yes
      // for this one, are no news: nothing that just happened put them there.
      if (!message.added || !message.count) return null
      if (message.why === 'sign-in') return { status: 'The server asked you to sign in\n• Camera frames are kept while the app stays open', priority: 'sticky' }
      if (message.why !== 'offline') return null
      return { status: 'Offline — camera frames kept on this device\n• Sent when you are back online, if the app is still open', priority: 'normal' }
    case 'frames-full':
      return { status: 'This device keeps no more camera frames\n• New ones are not kept until these are sent', priority: 'sticky' }
    case 'frames-dropped':
      return { status: message.message, priority: 'sticky' }
    case 'offline-dropped':
      return { autosave: 'Queue full - oldest uploads dropped', status: message.message ?? 'Dropped queued upload(s) - the offline queue is full.', priority: 'sticky' }
    case 'offline-gave-up':
      return { autosave: 'Upload failed - not synced', status: message.message ?? 'Gave up on a queued upload after repeated failures.', priority: 'sticky' }
    case 'offline-rejected':
      return { autosave: 'Upload rejected - not synced', status: message.message ?? 'The server rejected a queued upload - it could not be saved.', priority: 'sticky' }
    default:
      return null
  }
}

/** What the banner for held uploads says: what is waiting, why, and what to do about it. */
export function heldBannerText(message: QueueMessage): string {
  const it = message.count === 1 ? 'it' : 'them'
  const waiting = `${message.what} ${message.count === 1 ? 'is' : 'are'} waiting on this device`
  const hosts = (message.elsewhere ?? []).join(' and ')
  let why: string
  if (!hosts) why = `: the server asked you to sign in. Sign in to send ${it}.`
  else if (!message.here) why = ` for ${hosts}. Set that server as your Scan server again and sign in to send ${it}.`
  else why = `: the server asked you to sign in. Sign in to send what is for this server, and set ${hosts} as your Scan server again for the rest.`
  const deleted = 'deleted, unsent, the next time you open the app.'
  const kept = message.framesOnly ? `${message.count === 1 ? 'It is' : 'They are'} ${deleted}`
    : message.frames ? `Camera frames are ${deleted} Everything else is kept for 30 days.`
      : 'Kept for 30 days.'
  return `${waiting}${why} ${kept}`
}

/**
 * What the banner has to say of the kept camera frames: those that want a sign-in here, or their server set back.
 * Frames waiting for a server that has not answered are sent by themselves and ask nothing of the person.
 */
function askedOfFrames(frames: QueueMessage | undefined): QueueMessage | undefined {
  if (!frames?.count) return undefined
  const here = frames.why === 'sign-in' ? frames.here ?? 0 : 0
  const count = here + frames.count - (frames.here ?? 0)
  if (count === 0) return undefined
  return { count, here, elsewhere: frames.elsewhere ?? [], what: `${count} camera ${count === 1 ? 'frame' : 'frames'}` }
}

/**
 * One banner for what the upload queue holds and for the camera frames kept beside it (src/capture/held-frames.ts).
 * `added` is the caller's: it says whether what was just heard is new.
 */
export function mergedHeld(uploads: QueueMessage | undefined, frames: QueueMessage | undefined, added: boolean): QueueMessage {
  const asked = askedOfFrames(frames)
  const [first, second] = [uploads, asked].filter((message): message is QueueMessage => !!message?.count)
  const camera = { frames: asked?.count ?? 0, framesOnly: !uploads?.count && !!asked }
  if (!first || !second) return { type: 'offline-held', ...(first ?? { count: 0 }), ...camera, added }
  return {
    type: 'offline-held',
    count: (first.count ?? 0) + (second.count ?? 0),
    what: `${first.what}${first.what?.includes(' and ') ? ', plus' : ' and'} ${second.what}`,
    here: (first.here ?? 0) + (second.here ?? 0),
    elsewhere: [...new Set([...first.elsewhere ?? [], ...second.elsewhere ?? []])],
    ...camera,
    added,
  }
}

/** What each last said it holds. */
let heldUploads: QueueMessage | undefined
let heldFrames: QueueMessage | undefined

const HELD_BANNER_ID = 'queue-held-banner'
const HELD_BANNER_STYLE = 'flex:none;width:min(360px,calc(100% - 24px));box-sizing:border-box;padding:12px 14px;border-radius:5px;text-align:left;'
  + 'font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;color:#fff;background:rgba(8,28,38,0.96);border:1px solid rgba(114,221,212,0.4)'
/** Where there is no start screen to sit in (the editor): over the top of the page, under the onboarding card's layer. */
const HELD_BANNER_OVER = ';position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top,0px) + 62px);z-index:19;pointer-events:auto'

/** What the banner said when the person closed it: it stays closed until something new is held, or it would say otherwise. */
let closedBanner = ''
/** How long after the sign-in button is used that coming back to this page tries the held uploads. */
const SIGN_IN_WAIT_MS = 10 * 60_000
/** Until when it does: a sign-in that was given up must not send an upload on every visit after it. */
let signingInUntil = 0
let watchingForReturn = false

function showHeldBanner(message: QueueMessage): void {
  const current = document.getElementById(HELD_BANNER_ID)
  if (!message.count) {
    current?.remove()
    closedBanner = ''
    signingInUntil = 0
    return
  }
  // On the scanner it sits on the start screen, in its flow, so that it covers nothing. With that screen gone a scan
  // is under way, and a sign-in would take the person away from the camera: the status lines say it, and the banner
  // is there when the start screen is again.
  const start = document.getElementById('start-screen')
  if (!start && document.getElementById('status-text')) return
  const words = heldBannerText(message)
  // Left alone while it says the same, so a screen reader is not told again on every pass.
  if (current?.getAttribute('data-words') === words || (closedBanner === words && !message.added)) return
  closedBanner = ''
  current?.remove()
  const banner = document.createElement('div')
  banner.id = HELD_BANNER_ID
  banner.setAttribute('role', 'status')
  banner.setAttribute('data-words', words)
  banner.style.cssText = start ? HELD_BANNER_STYLE : HELD_BANNER_STYLE + HELD_BANNER_OVER
  const text = document.createElement('div')
  text.textContent = words
  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px'
  // Signing in from this page sends only what is for this server.
  if (message.here) actions.append(signInControl())
  const later = document.createElement('button')
  later.type = 'button'
  later.className = 'cs-btn cs-btn-quiet'
  later.textContent = 'Not now'
  later.addEventListener('click', () => {
    closedBanner = words
    banner.remove()
  })
  actions.append(later)
  banner.append(text, actions)
  if (!start) {
    document.body.appendChild(banner)
    return
  }
  const question = document.getElementById('capture-intent')
  start.insertBefore(banner, question?.parentElement === start ? question : null)
}

/** The sign-in this build uses: the system browser in an app, the server's sign-in page in a browser. */
function signInControl(): HTMLElement {
  if (isNativeShell()) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cs-btn cs-btn-primary'
    button.textContent = 'Sign in'
    button.addEventListener('click', () => {
      startedSignIn()
      // Loaded on the tap: that module wraps the page's fetch as it loads, which is not something a notice should do.
      void import('../shared/shell-sign-in.ts')
        .then(({ beginShellSignIn }) => beginShellSignIn())
        .then(() => { button.textContent = 'Continue in your browser' }, (error: unknown) => {
          console.warn('[queue] sign-in could not start:', error)
          button.textContent = 'Sign-in failed. Try again.'
        })
    })
    return button
  }
  const link = document.createElement('a')
  link.className = 'cs-btn cs-btn-primary'
  link.style.cssText = 'display:inline-flex;align-items:center;text-decoration:none'
  link.textContent = 'Sign in'
  link.href = apiUrl(`/authenticate/oidc?redirect=${encodeURIComponent(`${location.pathname}${location.search}`)}`)
  // The start screen holds nothing a navigation would lose, so there this is the account row's link. Over the editor
  // it opens a tab of its own, so that unsaved work stays where it is; an installed web app may not share its cookies
  // with a window it opens, so there the sign-in stays in this one.
  const installed = globalThis.matchMedia?.('(display-mode: standalone)').matches === true
    || (navigator as Navigator & { standalone?: boolean }).standalone === true
  if (!installed && !document.getElementById('start-screen')) {
    link.target = '_blank'
    link.rel = 'noopener'
  }
  keepRunInNewTab(link)
  link.addEventListener('click', startedSignIn)
  return link
}

/** Watches for the person coming back from a sign-in, and has whichever queue holds the uploads try them then. */
function startedSignIn(): void {
  signingInUntil = Date.now() + SIGN_IN_WAIT_MS
  if (watchingForReturn) return
  watchingForReturn = true
  document.addEventListener('visibilitychange', () => {
    if (Date.now() >= signingInUntil || document.visibilityState !== 'visible') return
    globalThis.dispatchEvent(new Event(RETRY_HELD_EVENT))
    void navigator.serviceWorker?.ready.then((registration) => registration.active?.postMessage({ type: 'flushQueue' }))
  })
}

/**
 * Frames kept from before the app was last opened have been deleted: says so. A page with no status line (the editor,
 * the agent setup, the VR editor) keeps the count for the next one that has, so that it is said once and not lost.
 */
export function sayFramesFromBeforeLaunch(count: number): void {
  if (typeof document === 'undefined') return
  let total = Math.max(0, count)
  try {
    total += Number(localStorage.getItem(UNSAID_DELETED_FRAMES_KEY)) || 0
    if (total === 0) return
    if (!document.getElementById('status-text')) {
      localStorage.setItem(UNSAID_DELETED_FRAMES_KEY, String(total))
      return
    }
    localStorage.removeItem(UNSAID_DELETED_FRAMES_KEY)
  } catch { /* storage blocked: only this page's own count is known */ }
  if (total === 0) return
  showQueueNotice({ type: 'frames-dropped', message: `Deleted ${total} camera ${total === 1 ? 'frame' : 'frames'} not sent before the app closed.` })
}

/**
 * Show a queue message. The scanner (index.html) has both lines. The editor (viewer.html) has neither,
 * so there only the banner is shown, rather than the listener throwing.
 */
export function showQueueNotice(message: QueueMessage): void {
  // A queue can be filled where there is no page to say it on.
  if (typeof document === 'undefined') return
  if (message.type === 'offline-held') heldUploads = message
  if (message.type === 'frames-held') heldFrames = message
  if (message.type === 'offline-held' || message.type === 'frames-held') {
    showHeldBanner(mergedHeld(heldUploads, heldFrames, message.added === true))
  }
  const lines = queueNoticeLines(message)
  if (!lines) return
  if (lines.autosave !== undefined) {
    const autosave = document.getElementById('autosave-status')
    if (autosave) autosave.textContent = lines.autosave
  }
  if (lines.status !== undefined) {
    writeStatus(document.getElementById('status-text'), lines.status, lines.priority)
    // Frames are let go of as the page loads, and the start screen covers the status line: its own line says it too.
    const start = message.type === 'frames-dropped' && document.getElementById('start-screen')
      ? document.getElementById('upload-video-progress')
      : null
    if (start) start.textContent = lines.status
  }
}
