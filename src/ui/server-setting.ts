/**
 * The Scan server address in a native shell: the form that sets it, tests it and
 * changes it. The first-run Server row (src/ui/ftue-status.ts) opens the form in
 * place. The editor and the locar viewer open it in a dialog (changeServer in
 * src/viewer/shell-menu.ts).
 *
 * The address is kept on the device by src/shared/api-base.ts, which every server
 * request already goes through. A test asks the server's /health, the one route a
 * Scan server answers without a session. The hosted web app never shows the form:
 * its server is the page's own origin.
 */
import {
  apiBase,
  isCapacitorShell,
  isNativeShell,
  parseServerAddress,
  saveServerAddress,
  type ServerAddress,
  type ServerAddressProblem,
} from '../shared/api-base.ts'
import { boundedSignal } from '../shared/bounded-signal.ts'
import { portalTransport } from '../shared/portal-http.ts'
import { ensureShellStyles, openShellDialog } from './shell-dialog.ts'

/** Runs the detector with an explicitly requested synthetic frame. No camera, session photo or queued write. */
export async function checkInference(origin: string, sample: Blob, fetchFn: typeof fetch = fetch) {
  const start = Date.now()
  const failure = (message: string) => ({ok:false,message})
  const form = new FormData()
  form.set('image', sample, 'synthetic.jpg')
  try {
    const response = await fetchFn(origin + '/infer', {
      method:'POST', body:form, redirect:'error',cache:'no-store',signal:AbortSignal.timeout(80000),
    })
    if (response.status === 401 || response.status === 403) return failure('Sign in to test recognition.')
    if (response.status === 504) return failure('Recognition timed out. Check worker load and retry.')
    if (response.status === 503 && response.headers.has('Retry-After')) return failure('Recognition is busy. Wait for the current frame, then retry.')
    if (response.status === 503) return failure('The model is unavailable or still loading. Retry shortly.')
    if (!response.ok) return failure('Recognition failed. Check the server and retry.')
    const detections: unknown = await response.json()
    if (!Array.isArray(detections) || detections.some(d=>!d || typeof d.label !== 'string')) return failure('Unexpected detector response.')
    const mock = response.headers.get('X-Scan-Engine') === 'mock' ? 'Test engine' : 'Recognition'
    const profile = response.headers.get('X-Scan-Profile') === 'compact' ? ' · Compact mode, fewer details' : ''
    return {ok:true,message:mock+profile+' answered in '+((Date.now()-start)/1000).toFixed(1)+' s · 1280 × 720 synthetic image.'}
  } catch {
    return failure('Recognition did not answer. Check server load and retry.')
  }
}

function sampleFrame(doc: Document) {
  const canvas = doc.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.resolve(null)
  ctx.fillStyle = '#e7e5dd'
  ctx.fillRect(0,0,1280,720)
  ctx.fillStyle = '#d29363'
  ctx.fillRect(250,300,780,85)
  ctx.fillRect(295,380,42,250)
  ctx.fillRect(945,380,42,250)
  ctx.fillStyle = '#456176'
  ctx.fillRect(490,80,300,205)
  return new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',.9))
}

/**
 * What a test found at an address: a Scan server, a redirect to another page, something else, or nothing. A redirect is
 * how a Companion Hub's login answers a request that brings no sign-in, /health included
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 */
export type ServerCheck = 'ok' | 'redirected' | 'not-scan' | 'no-answer'

const CHECK_TIMEOUT_MS = 8_000
let formCount = 0

const isRedirect = (status: number): boolean => status >= 300 && status < 400

/**
 * Whether an address the phone's page got no answer from does answer, with a redirect. The Hub's login doesn't admit the
 * phone apps' origins, so the page can't read its redirect, and the request fails as if nothing were there. The app's
 * own HTTP has no such rule. It doesn't follow the redirect, and the request carries no token: the address may be
 * anyone's. False outside the phone apps.
 */
export async function answersWithRedirect(url: string): Promise<boolean> {
  if (!isCapacitorShell()) return false
  try {
    return isRedirect((await portalTransport({ pinned: true, timeoutMs: CHECK_TIMEOUT_MS })({ url, method: 'GET' })).status)
  } catch {
    return false
  }
}

/**
 * Whether /health is asked with a cookie: only by a browser, of the page's own site, as the page asks it everything
 * else. A Companion Hub's login passes a request by that site's cookie and redirects one that leaves it out. Any other
 * address, such as one that a person typed, gets no cookie.
 */
const asksWithCookie = (origin: string): boolean => !isNativeShell() && origin === globalThis.location?.origin

/**
 * Asks `origin` for /health. A Scan server answers `{ status: 'ok', model }`. A
 * redirect is noticed and never followed. A network failure, a timeout, and a
 * server that refuses this app's origin all look the same from the page, so they
 * are one answer: no answer. `stop` ends the check early, as when the person cancels
 * it. The answer is then no answer.
 */
export async function probeScanServer(origin: string, fetchFn: typeof fetch = fetch, stop?: AbortSignal): Promise<{ check: ServerCheck, confirmsSync: boolean }> {
  const url = `${origin}/health`
  const signal = boundedSignal(CHECK_TIMEOUT_MS, stop)
  let res: Response
  try {
    res = await fetchFn(url, { credentials: asksWithCookie(origin) ? 'same-origin' : 'omit', redirect: 'manual', cache: 'no-store', signal })
  } catch {
    // One that ran out of time, or was stopped, was silent. There is nothing more to ask it.
    return { check: !signal.aborted && await answersWithRedirect(url) ? 'redirected' : 'no-answer', confirmsSync: false }
  }
  // A page sees only that there was a redirect, with no status.
  if (res.type === 'opaqueredirect' || isRedirect(res.status)) return { check: 'redirected', confirmsSync: false }
  if (!res.ok) return { check: 'not-scan', confirmsSync: false }
  const body = await res.json().catch(() => null) as { status?: unknown, model?: unknown, captureProtocol?: { syncPointReceipt?: unknown } } | null
  if (body?.status !== 'ok' || typeof body.model !== 'string') return { check: 'not-scan', confirmsSync: false }
  return { check: 'ok', confirmsSync: body.captureProtocol?.syncPointReceipt === 1 }
}

export async function checkServer(origin: string, fetchFn: typeof fetch = fetch, stop?: AbortSignal): Promise<ServerCheck> {
  return (await probeScanServer(origin, fetchFn, stop)).check
}

/**
 * Whether a request of an app to its server failed because a login in front of the server asks for a sign-in. `status` is
 * what the request got, 0 for no answer: a Companion Hub's login redirects a request with no sign-in, which the page can't
 * read, and refuses a sign-in it doesn't take (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * A Scan server answers /health with or without a sign-in, so if that fails too, the refusal is not the server's own.
 * False in a browser, which meets that login before the page.
 */
export async function loginAsks(status: number): Promise<boolean> {
  const server = isNativeShell() ? apiBase() : ''
  const refused = status === 401 || status === 403
  if (!server || !(refused || status === 0)) return false
  const check = await checkServer(server)
  return check === 'redirected' || (refused && check === 'not-scan')
}

/** Why an address was refused, in the form's words. */
export const PROBLEM_TEXT: Record<ServerAddressProblem, string> = {
  'empty': 'Enter the address of your Scan server.',
  'not-a-url': 'That is not a web address.',
  'not-https': 'Use an https:// address. The app does not send your sign-in over plain http.',
  'has-path': 'Enter the address alone, with nothing after the host name, like https://scan.example.ts.net.',
  'has-credentials': 'Leave out the user name and password.',
  'own-origin': 'That is this app\'s own address, not a server.',
}

/**
 * The address in the form's field: the one this device already uses (`current`, which the field starts with) as it is,
 * else what was typed, which must be https (parseServerAddress). In the desktop app the one in use may be its own
 * computer's server at http://localhost, which only a Portal sign-in sets (savedServerAddress in
 * src/shared/api-base.ts), and testing it again must not be refused as plain http.
 */
export function formAddress(value: string, current: string, ownOrigin?: string): ServerAddress {
  if (current !== '' && value.trim() === current) return { ok: true, origin: current }
  return parseServerAddress(value, ownOrigin)
}

/** What a test found, in the form's words. */
export const CHECK_TEXT: Record<ServerCheck, string> = {
  'ok': 'A Scan server answered.',
  // A redirect alone doesn't say whose page it is, so neither do the words.
  'redirected': 'This address sends the app to another page first. A Companion Hub does that until you sign in with your Companion Account.',
  'not-scan': 'Something answered, but not a Scan server.',
  'no-answer': 'No answer. Check the address, the network, that the server is up to date, and that this device trusts its certificate.',
}

/** What the form says after a test, or after a save that was then tested. */
export function checkMessage(check: ServerCheck, saved: boolean): string {
  return saved ? `Saved. ${CHECK_TEXT[check]}` : CHECK_TEXT[check]
}

export const STORAGE_BLOCKED = 'This device did not keep the address. Its storage may be blocked.'

export interface ServerFormOptions {
  /** Called after an address is saved, with what its test found. */
  onSaved?: (origin: string, check: ServerCheck) => void
  /** Moves focus to the address field once the form is drawn. */
  autofocus?: boolean
  /** The fetch the test uses. Tests pass a stand-in. */
  fetchFn?: typeof fetch
  /**
   * Adds "Sign in to find it", which calls this: a shell opens the Companion Account screen, and the Portal names the
   * person's Scan server (src/ui/portal-sign-in-dialog.ts). The address typed here stays the way in without it.
   */
  portalSignIn?: () => void
}

/**
 * Draws the form into `container`: the address, Test, Save, and a line that says
 * what happened. Text goes in with textContent, so nothing typed or answered is
 * read as HTML.
 */
export function mountServerForm(container: HTMLElement, options: ServerFormOptions = {}): HTMLFormElement {
  const doc = container.ownerDocument
  ensureShellStyles(doc)
  const fetchFn = options.fetchFn ?? fetch
  const ownOrigin = doc.defaultView?.location.origin

  const form = doc.createElement('form')
  form.className = 'cs-server-form'
  form.noValidate = true

  const label = doc.createElement('label')
  const caption = doc.createElement('span')
  caption.textContent = 'Scan server address'
  const input = doc.createElement('input')
  input.type = 'url'
  input.name = 'server'
  input.inputMode = 'url'
  input.setAttribute('autocomplete', 'url')
  input.spellcheck = false
  input.setAttribute('autocapitalize', 'off')
  input.placeholder = 'https://scan.example.ts.net'
  input.value = apiBase()
  label.append(caption, input)

  const actions = doc.createElement('div')
  actions.className = 'cs-actions'
  const test = doc.createElement('button')
  test.type = 'button'
  test.className = 'cs-btn cs-btn-quiet'
  test.textContent = 'Test'
  const save = doc.createElement('button')
  save.type = 'submit'
  save.className = 'cs-btn cs-btn-primary'
  save.textContent = 'Save'
  const inference = doc.createElement('button')
  inference.type = 'button'
  inference.className = 'cs-btn cs-btn-quiet'
  inference.textContent = 'Test recognition'
  actions.append(test, save, inference)
  if (options.portalSignIn) {
    const find = doc.createElement('button')
    find.type = 'button'
    find.className = 'cs-btn cs-btn-quiet cs-server-find'
    find.textContent = 'Sign in to find it'
    find.setAttribute('aria-haspopup', 'dialog')
    const portalSignIn = options.portalSignIn
    find.addEventListener('click', () => portalSignIn())
    actions.append(find)
  }

  const result = doc.createElement('p')
  result.className = 'cs-result'
  result.id = `cs-server-result-${++formCount}`
  input.setAttribute('aria-describedby', result.id)
  result.setAttribute('role', 'status')
  result.setAttribute('aria-live', 'polite')

  form.append(label, result, actions)
  container.append(form)

  const say = (text: string, tone: 'good' | 'bad' | 'neutral') => {
    result.textContent = text
    result.dataset['tone'] = tone
  }
  const busy = (on: boolean) => {
    // A check and its answer refer to one address. Keep the form stable until it answers.
    for (const button of actions.querySelectorAll('button')) button.disabled = on
    input.readOnly = on
    input.setAttribute('aria-busy', String(on))
  }
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid')
    say('', 'neutral')
  })
  /** The typed address, or null after saying why it cannot be used. */
  const address = (): string | null => {
    const parsed = formAddress(input.value, apiBase(), ownOrigin)
    if (!parsed.ok) {
      input.setAttribute('aria-invalid', 'true')
      say(PROBLEM_TEXT[parsed.problem], 'bad')
      input.focus()
      return null
    }
    input.value = parsed.origin
    return parsed.origin
  }

  inference.addEventListener('click', async () => {
    const origin = address()
    if (!origin) return
    if (origin !== apiBase()) return say('Save and connect to this server first.', 'neutral')
    busy(true)
    say('Testing a synthetic image. The camera stays off.', 'neutral')
    try {
      const sample = await sampleFrame(doc)
      if (!sample) return say('Could not prepare a test image.', 'bad')
      const reply = await checkInference(origin,sample,fetchFn)
      say(reply.message,reply.ok?'good':'bad')
    } catch { say('Could not prepare a test image.', 'bad') }
    finally { busy(false) }
  })

  test.addEventListener('click', async () => {
    const origin = address()
    if (!origin) return
    busy(true)
    say('Testing…', 'neutral')
    const { check, confirmsSync } = await probeScanServer(origin, fetchFn)
    busy(false)
    const details = confirmsSync ? ' It can confirm saved sync points.' : ' Sync point confirmation is unavailable.'
    say(checkMessage(check, false) + (check === 'ok' ? details : ''), check === 'ok' ? 'good' : 'bad')
  })

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const origin = address()
    if (!origin) return
    if (!saveServerAddress(origin)) {
      say(STORAGE_BLOCKED, 'bad')
      return
    }
    busy(true)
    say('Saved. Testing…', 'neutral')
    const check = await checkServer(origin, fetchFn)
    busy(false)
    say(checkMessage(check, true), check === 'ok' ? 'good' : 'bad')
    options.onSaved?.(origin, check)
  })

  if (options.autofocus) input.focus()
  return form
}

/** Opens the form in a dialog, for a page with no first-run row to hold it. */
export function openServerDialog(options: ServerFormOptions = {}): HTMLDialogElement {
  const intro = document.createElement('p')
  intro.textContent = 'A Scan server is optional. If you have your own, such as the one on your Companion Hub, '
    + 'enter its https address.'
  const holder = document.createElement('div')
  const dialog = openShellDialog('Scan server', [intro, holder])
  dialog.className += ' cs-server-dialog'
  mountServerForm(holder, { ...options, autofocus: true })
  return dialog
}
