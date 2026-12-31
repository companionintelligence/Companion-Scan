/**
 * When a walk can't start (A32, wave 29's 0016): one page over Home that says why, with the fix and a way round it. The
 * four reasons share one layout: a 32 px icon in Text colour, the title and one line, then the buttons at the foot where
 * the thumb is. Nothing on it is red, because nothing the person did failed.
 *
 * Which reason it is comes from `startProblem` (src/ar/preflight.ts) and what each button does from src/main.ts.
 */
import type { StartProblem } from '../../ar/preflight.ts'
import type { AppShell } from '../platform-advice.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { namingDevice } from './device-word.ts'
import { h, iconEl, uid, type Child } from './dom.ts'
import { openPage, type PageHandle } from './page.ts'
import { simulationLink } from './simulation-link.ts'
import { CANT_START_COPY, cantStartWords } from './problem-copy.ts'

export interface CantStartOptions {
  problem: StartProblem
  shell: AppShell
  pico?: {
    browser?: string
    url: string | null
    open: ((url: string) => Promise<void>) | null
    connect(): void
  }
  /** What was tried, for Details on This phone can't scan as you walk. */
  tried: readonly string[]
  /** Opens the app's page in the phone's settings; null in a browser, which has none and then Try again is offered. */
  openSettings: (() => void) | null
  tryAgain(): void
  tripod(): void
  video(): void
  photos(): void
  /** Use a video or photos instead: Home's ways to scan, where both are. */
  otherWays(): void
  /** The page closed, by any route. */
  onClose?: () => void
}

export function openCantStart(doc: Document, options: CantStartOptions, stack: BackStack = backStack()): PageHandle {
  const { problem, pico } = options
  const words = cantStartWords(problem, options.shell, doc.defaultView?.navigator?.platform ?? '')
  const browser = pico?.browser ?? 'PICO Browser'
  if (pico) {
    words.title = problem === 'camera' ? 'Camera access unavailable' : 'Live tracking unavailable'
    words.body = options.shell !== 'android'
      ? 'This browser couldn’t start AR. Choose a recording or explore a simulated room without the camera.'
      : pico.url
        ? `Try this server in ${browser}, import a saved recording or explore a simulated room without the camera.`
        : `Connect a Scan server to try ${browser}, or explore a simulated room without the camera.`
  }
  const heading = h(doc, 'h1', 'fp-t-title', {}, [namingDevice(words.title)])
  const button = (id: string, label: string, onClick: () => void, primary = false, icon?: 'rotate-3d' | 'video' | 'images'): HTMLButtonElement => {
    const made = fpButton(doc, { label, kind: primary ? 'primary' : 'secondary', block: true, onClick, ...(icon ? { icon } : {}) })
    made.id = `cant-start-${id}`
    return made
  }

  const foot: Child[] = []
  if (!pico && (problem === 'camera' || problem === 'motion')) {
    foot.push(
      options.openSettings
        ? button('settings', CANT_START_COPY.openSettings, options.openSettings, true)
        : button('again', CANT_START_COPY.tryAgain, options.tryAgain, true),
      button('other', CANT_START_COPY.uploadInstead, options.otherWays),
    )
  } else if (!pico && problem === 'didnt-start') {
    foot.push(
      button('again', CANT_START_COPY.tryAgain, options.tryAgain, true),
      button('tripod', CANT_START_COPY.tripodInstead, options.tripod, false, 'rotate-3d'),
    )
  } else {
    if (pico) {
      const { url, open } = pico
      if (problem !== 'no-live') foot.push(button('again', CANT_START_COPY.tryAgain, options.tryAgain))
      if (url) {
        const manual = `Open this address in ${browser}: ${url}`
        const address = h(doc, 'p', 'fp-t-body', { role: 'status' }, [open ? url : manual])
        address.style.overflowWrap = 'anywhere'
        foot.push(address)
        if (open) {
          foot.push(button('browser', 'Try headset browser', () => {
            void open(url).catch(() => { address.textContent = manual })
          }, true))
        }
      } else if (options.shell === 'android') {
        foot.push(button('connect', 'Connect a server', pico.connect, true))
      }
      foot.push(simulationLink(doc, 'cant-start-simulation'))
    } else {
      foot.push(button('tripod', CANT_START_COPY.tripod, options.tripod, true, 'rotate-3d'))
    }
    if (!pico || pico.url || options.shell !== 'android') {
      foot.push(
        button('video', pico ? 'Choose a video' : CANT_START_COPY.video, options.video, false, 'video'),
        button('photos', CANT_START_COPY.photos, options.photos, false, 'images'),
      )
    }
    if (options.tried.length > 0) {
      const tried = h(doc, 'p', 'fp-cant-start-tried', { id: uid('fp-tried') }, options.tried.map((line) => h(doc, 'span', '', {}, [namingDevice(line)])))
      tried.hidden = true
      const details = fpButton(doc, { label: CANT_START_COPY.details, kind: 'text' })
      details.id = 'cant-start-details'
      details.classList.add('fp-details')
      details.append(iconEl(doc, 'chevron-down', 18))
      details.setAttribute('aria-expanded', 'false')
      details.setAttribute('aria-controls', tried.id)
      details.addEventListener('click', () => {
        tried.hidden = !tried.hidden
        details.setAttribute('aria-expanded', String(!tried.hidden))
      })
      foot.push(details, tried)
    }
  }

  const page = openPage(doc, {
    heading,
    body: [
      h(doc, 'div', 'fp-cant-start-say', {}, [iconEl(doc, words.icon, 32), heading, h(doc, 'p', 'fp-t-body', {}, [namingDevice(words.body)])]),
      h(doc, 'div', 'fp-cant-start-acts', {}, foot),
    ],
    back: { label: 'Home' },
    className: 'fp-cant-start',
    ...(options.onClose ? { onClose: options.onClose } : {}),
  }, stack)
  page.element.id = 'cant-start'
  page.element.dataset['problem'] = problem
  return page
}
