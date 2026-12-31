/**
 * The words of what goes wrong (docs/factory/29-footprint-redesign/0016): a walk that can't start (A32), the server's
 * cards on Home and a job that didn't build (A33). They are the design's, word for word, where it has them. DOM-free, so
 * tests/unit/node/footprint_problems.test.ts reads them as the screens do.
 */
import type { StartProblem } from '../../ar/preflight.ts'
import type { JobProblemReason } from '../../project/job-problem.ts'
import type { MakeKind } from '../../project/room-model.ts'
import type { ServerProblem } from '../../project/server-problem.ts'
import type { LucideName } from '../icons.ts'
import type { AppShell } from '../platform-advice.ts'
import { dayWords } from './home-copy.ts'

// ─── A32: a walk that can't start ────────────────────────────────────────────

export const CANT_START_COPY = {
  openSettings: 'Open Settings',
  uploadInstead: 'Use a video or photos instead',
  tripod: 'Use a tripod',
  tripodInstead: 'Use a tripod instead',
  video: 'Film a video',
  photos: 'Choose photos',
  tryAgain: 'Try again',
  details: 'Details',
} as const

export interface CantStartWords {
  icon: LucideName
  title: string
  body: string
}

/** Where the camera is turned on. Only a browser's line isn't the design's: it has none for one. */
function cameraFix(shell: AppShell, platform: string): string {
  switch (shell) {
    case 'android':
      return 'Turn it on in Settings > Apps > Companion Scan > Permissions, then come back.'
    case 'ios':
      return 'Turn it on in Settings > Companion Scan > Camera, then come back.'
    case 'desktop':
      return /win/i.test(platform)
        ? 'Turn it on in Settings > Privacy & security > Camera, then open Companion Scan again.'
        : 'Turn it on in System Settings > Privacy & Security > Camera, then open Companion Scan again.'
    case null:
      return 'Allow it for this site in your browser\'s settings, then try again.'
  }
}

/** The icon, the title and the line of one of A32's screens. `platform` is the browser's name for the computer. */
export function cantStartWords(problem: StartProblem, shell: AppShell, platform = ''): CantStartWords {
  switch (problem) {
    case 'camera':
      return { icon: 'camera-off', title: 'Companion Scan can\'t use the camera', body: cameraFix(shell, platform) }
    case 'motion':
      return {
        icon: 'move-3d',
        title: 'Motion access is off',
        // Only WebKit on iOS and iPadOS asks for motion access, so a browser that refuses it is Safari or one built on
        // WebKit there. Safari has no page for this site in Settings, so its line names the setting (the design has only
        // the app's). The app's web view grants the page's request without a prompt (tests/unit/node/
        // mobile_shell_config.test.ts), so no run has seen the app's line yet: it needs an iPhone.
        body: shell === 'ios'
          ? 'The scan can\'t follow your phone without it. Turn it on in Settings for Companion Scan, then come back.'
          : 'The scan can\'t follow your phone without it. Turn it on in Settings > Safari > Motion & Orientation Access, then try again.',
      }
    case 'no-live':
      return { icon: 'circle-alert', title: shell === 'ios' || shell === 'android' ? 'This phone can\'t scan as you walk' : 'Live scanning isn’t available here',
        body: 'You can still get the room\'s shape from a tripod, a video or photos.' }
    case 'didnt-start':
      return { icon: 'circle-alert', title: 'Live scanning didn\'t start', body: 'On some phones it takes a second try.' }
  }
}

/** What this page tried before it gave up on live scanning. */
export interface StartTried {
  /** The phone's own AR in the apps and whether the phone has it; null in a browser. */
  native: { engine: 'arcore' | 'arkit', supported: boolean } | null
  /** One of the web's two engines was tried, or waited for. */
  browser: boolean
}

/** Details on This phone can't scan as you walk: one line for each way that was tried. */
export function triedLines(tried: StartTried): string[] {
  const lines: string[] = []
  if (tried.native) {
    const name = tried.native.engine === 'arcore' ? 'ARCore' : 'ARKit'
    lines.push(tried.native.supported ? `${name} didn't start.` : `${name} isn't supported on this phone.`)
  }
  if (tried.browser) lines.push('The browser engine didn\'t start.')
  return lines
}

// ─── A33: the server's cards on Home ─────────────────────────────────────────

export const SERVER_PROBLEM_COPY = {
  signIn: 'Sign in',
  openSettings: 'Open Settings',
  tryAgain: 'Try again',
  trying: 'Trying again',
  sendNow: 'Send now',
  sending: 'Sending',
  details: 'Details',
  /** On a site without a server, as No server yet? has it (./first-run.ts). */
  setUpServer: 'How to set one up',
} as const

/**
 * The card's words. No server is HOME_COPY.noServer (A06). `sends` false: whose scan it would be isn't confirmed since the
 * app opened, so one made now stays on the device and nothing is promised.
 */
export function serverProblemText(problem: Exclude<ServerProblem, { kind: 'no-server' }>, server: string, device: 'phone' | 'headset' = 'phone', sends = true): string {
  switch (problem.kind) {
    case 'site-without-server':
      return `No server here. Scans stay on this ${device} and nothing gets named.`
    case 'sign-in':
      return `${server} asks you to sign in again.`
    case 'wrong-server':
      return `Something answered at ${server}'s address, but it isn't a Companion Scan server. Check the address in Settings.`
    case 'not-answering':
      return `${server} isn't answering. ${sends ? `Scans save on this ${device} and send when it's back.` : `Scans made now stay on this ${device}.`}`
    case 'offline':
      return `You're offline. ${sends ? `Scans save on this ${device} and send when you're back online.` : `Scans made now stay on this ${device}.`}`
    case 'waiting':
      return problem.scans === 1
        ? `1 scan is waiting to send. It goes when ${server} answers.`
        : `${problem.scans} scans are waiting to send. They go when ${server} answers.`
  }
}

/** Details on Not answering: Last answer at 21:14. Tried https://…/health. */
export function notAnsweringDetails(problem: { status: number | null, lastAnswerAt: number | null }, address: string, now: number = Date.now()): string {
  const parts: string[] = []
  if (problem.lastAnswerAt !== null) {
    const day = dayWords(problem.lastAnswerAt, now)
    const time = new Date(problem.lastAnswerAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    parts.push(`Last answer ${day === 'today' ? '' : `${day} `}at ${time}.`)
  }
  // The server is there and couldn't list the places: its own status says more than the address.
  if (problem.status !== null) parts.push(`It answered ${problem.status} to ${address}/projects.`)
  else parts.push(`Tried ${address}/health.`)
  return parts.join(' ')
}

// ─── A33c: a job that didn't build ───────────────────────────────────────────

export const JOB_PROBLEM_COPY = {
  didntBuild: 'Didn\'t build',
  scanAgain: 'Scan again',
  tryAgain: 'Try again',
  details: 'Details',
  fewPhotos: 'The walk sent too few photos for 3D. Scan the room again with Photos for 3D on.',
  /** The same for a video, photos or a tripod, which have no walk and no Photos for 3D to turn on. */
  fewPictures: 'Too few photos were usable for 3D. Scan the room again.',
} as const

/** What each Make more row builds, in its sentence. */
const BUILDS: Record<MakeKind, { build: string, building: string }> = {
  model: { build: 'build the 3D model', building: 'building the 3D model' },
  photoReal: { build: 'build the photo-real 3D', building: 'building the photo-real 3D' },
  floorPlan: { build: 'draw the floor plan', building: 'drawing the floor plan' },
  deeper: { build: 'finish the deeper analysis', building: 'doing the deeper analysis' },
}

/**
 * beta-red couldn't build the 3D model. The walk sent too few photos for 3D. … `fromPictures`: the scan came from a video,
 * photos or a tripod, whose too few photos weren't a walk's.
 */
export function jobProblemText(kind: MakeKind, reason: JobProblemReason, server: string, fromPictures = false): string {
  if (reason === 'stopped') return `${server} stopped while ${BUILDS[kind].building}.`
  const couldnt = `${server} couldn't ${BUILDS[kind].build}.`
  if (reason === 'unclear-views') return `${couldnt} Too few photos were clear. Use even light and pause briefly at each angle.`
  if (reason === 'no-baseline') return `${couldnt} The photos were taken too close together. Walk around the subject and keep it in view.`
  if (reason !== 'few-photos') return couldnt
  return `${couldnt} ${fromPictures ? JOB_PROBLEM_COPY.fewPictures : JOB_PROBLEM_COPY.fewPhotos}`
}
