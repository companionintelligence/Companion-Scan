import { qrCodeSvg } from '../ui/qr-code.ts'

const get = (id: string) => document.getElementById(id)!
const title = get('title')
const message = get('message')
const actions = get('actions')
const qr = get('qr')
const zoom = get('qr-zoom')
const code = get('code') as HTMLInputElement
const quest = /OculusBrowser|Quest/i.test(navigator.userAgent)
// Some headsets only identify themselves as Android. Name both apps there.
const webXrHeadset = /PICO|XREAL|Android[ -]?XR|Galaxy[ -]?XR/i.test(navigator.userAgent)
const invite = location.hash.slice(1)
const params = new URLSearchParams(location.search)
const headset = params.has('headset')
const recipient = !!invite || params.has('enter') || headset
const selected = params.get('mode')
const mode = selected === 'server' || selected === 'portal' ? selected : 'quick'
const authority = mode === 'portal' ? 'CI-Portal' : 'Scan server'
if (invite) history.replaceState(null, '', '/pair.html?enter=1')

let pending: { invite: string } | { deviceCode: string } | undefined
let expires = 0
let timer = 0
let poll = 0
let turn = 0
/** Another login is in front of this server, so a QR can't sign an app in (behindLogin). */
let guarded = false
const restart = recipient ? '/pair.html?enter=1' : mode === 'quick' ? '/pair.html' : '/pair.html?mode=' + mode

// Resize the same SVG in place. A second tab or a page navigation would
// invalidate the invitation, including the letters someone may be typing.
function enlarge(expanded: boolean) {
  zoom.setAttribute('aria-expanded', String(expanded))
  get('qr-size').textContent = expanded ? 'Back to instructions' : 'Enlarge QR code'
}
zoom.addEventListener('click', () => enlarge(zoom.getAttribute('aria-expanded') !== 'true'))
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && zoom.getAttribute('aria-expanded') === 'true') enlarge(false)
})

function show(heading: string, detail = '') {
  enlarge(false)
  title.textContent = heading
  document.title = heading + ' · Companion Scan'
  message.textContent = detail
  actions.replaceChildren()
  for (const id of ['steps', 'invitation', 'manual', 'match', 'enter', 'methods']) get(id).hidden = true
  qr.replaceChildren()
  get('fallback').textContent = ''
  get('server').textContent = ''
  title.focus({ preventScroll: true })
}

function action(label: string, target: string | (() => void), primary = false) {
  const element = typeof target === 'string' ? document.createElement('a') : document.createElement('button')
  if (typeof target === 'string') (element as HTMLAnchorElement).href = target
  else element.addEventListener('click', target)
  element.textContent = label
  if (primary) element.className = 'primary'
  actions.append(element)
  return element
}

async function request(path: string, body: object, keepalive = false) {
  const response = await fetch('/authenticate/pair/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Scan-Pair': '1' },
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', keepalive,
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw response.status
  return response
}

/**
 * Whether this server takes a sign-in code: false only when /authenticate/status says sign-in is off. A server that
 * could not say is asked by the code itself, and its answer says what is wrong.
 */
async function signInOn(): Promise<boolean> {
  try {
    const response = await fetch('/authenticate/status', {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return true
    return (await response.json() as { enabled?: unknown } | null)?.enabled !== false
  } catch {
    return true
  }
}

/**
 * Whether another login is in front of this server, as a Companion Hub's is. This page is past it, with a cookie. An app
 * that has read a QR has nothing for it yet and is sent to its sign-in page instead, so this asks as that app does.
 */
async function behindLogin(): Promise<boolean> {
  try {
    const response = await fetch('/authenticate/pair/status', {
      credentials: 'omit', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    })
    return response.type === 'opaqueredirect'
  } catch {
    return false
  }
}

/** What to do on the other device. Without a `code` on this page, behind another login, only the way into an app is left. */
function steps(code: boolean) {
  get('steps').hidden = false
  for (const id of ['by-qr', 'by-webxr']) get(id).hidden = guarded
  for (const id of ['guarded', 'by-account']) get(id).hidden = !guarded
  get('by-letters').hidden = !guarded || !code
  for (const id of ['keep', 'confirmation']) get(id).hidden = !code
}

function stop(cancel = false) {
  turn++
  window.clearTimeout(poll)
  window.clearInterval(timer)
  get('time').textContent = ''
  if (cancel && pending) {
    void request('invite' in pending ? 'deny' : 'cancel', pending, true).catch(() => {})
  }
  pending = undefined
}

function failure(status: unknown) {
  stop()
  if (status === 401 && !recipient) {
    show('Sign in on this computer', guarded
      ? 'Sign in once to show a code for another browser. An app needs no code from this computer.'
      : 'Sign in once to show a QR code. Then you can sign in your phone or headset without typing your password there.')
    if (guarded) steps(false)
    action(guarded ? 'Sign in to show a code' : 'Sign in to show QR code', '/authenticate/oidc?redirect=' + encodeURIComponent(restart), true)
    get('enter').hidden = false
    return
  }
  if (status === 404) {
    show('Device sign-in is unavailable', 'This server needs Companion Account sign-in enabled and a version of Scan that supports QR sign-in.')
    action('Back to Scan', '/', true)
    return
  }
  if (status === 410) show('This code is no longer active', recipient
    ? 'Check the eight letters under the current QR on your computer. Leaving that page or getting a new code cancels the previous one. Keep the QR page open and try again here.'
    : 'This code expired or was cancelled. If you opened a new code in another tab, use that one. Otherwise, get a new QR here and keep this tab open.')
  else if (status === 409) show('Someone already scanned this code', 'Get a new code for each device. Decline any request you don’t recognize.')
  else if (status === 429) show('Too many requests', 'Wait a few minutes, then try again.')
  else if (status === 426) show('Update Companion Scan', 'Install the latest app for device login, or use Quick approval.')
  else if (status === 403) show('Sign-in unavailable', 'Open the Scan server directly and check that your account and the selected Hub have access.')
  else if (status === 502) show('Could not request a device code', 'Check your connection to the Scan server and CI-Portal.')
  else show('Can’t reach Scan', 'Check that both devices can reach this server, then try again.')
  action(recipient ? 'Enter a new code' : 'Show a new QR code', restart, true)
  if (mode !== 'quick') action('Quick approval', '/pair.html')
  action('Back to Scan', '/')
}

function countdown(seconds: number) {
  expires = Date.now() + seconds * 1000
  const tick = () => {
    const left = Math.ceil((expires - Date.now()) / 1000)
    if (left <= 0) return failure(410)
    get('time').textContent = 'Code expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
  }
  timer = window.setInterval(tick, 1000)
  tick()
}

function compare(match: string) {
  get('match').textContent = match.slice(0, 3) + ' ' + match.slice(3)
  get('match').hidden = false
}

function decline() {
  stop(true)
  show('Sign-in cancelled', 'Close any approval tab you opened. You can start again with a new code.')
  action(recipient ? 'Enter a new code' : 'Show a new QR code', restart, true)
  action('Back to Scan', '/')
}

function waiting() {
  show('Finishing sign-in…', 'Keep Companion Scan open on the other device.')
}

async function start() {
  const sequence = turn
  const started = request('start', mode === 'quick' ? {} : { mode })
  started.catch(() => {})
  guarded = await behindLogin()
  const result = await (await started).json()
  if (mode !== 'quick' && result.mode !== mode) return failure(426)
  if (turn !== sequence) return
  const { invite, userCode, expiresIn, email } = result
  pending = { invite }
  show('Sign in another device')
  get('account').textContent = email
  get('methods').hidden = false
  get('portal-mode').hidden = !result.portal
  // A navigation retires this invitation. Selecting the current method again
  // must not silently rotate the QR while someone is typing its letters.
  const current = get(mode === 'quick' ? 'quick' : mode + '-mode')
  current.setAttribute('aria-current', 'page')
  current.removeAttribute('href')
  if (mode !== 'quick') get('confirmation').textContent = 'Compare the new letters on both screens, then approve ' + (mode === 'portal' ? 'in CI-Portal.' : 'on the Scan server.')
  // Manual entry belongs on the receiving device. A same-tab link to that
  // form would cancel the very code the user is trying to enter.
  steps(true)
  get('invitation').hidden = false
  zoom.hidden = guarded
  qr.innerHTML = qrCodeSvg(location.origin + '/pair.html#' + invite, { size: 640, label: 'One-time sign-in QR code' })
  get('fallback').textContent = userCode
  get('server').textContent = location.host
  action('Get a new code', restart)
  if (guarded) {
    get('letters-for').textContent = 'Letters for another browser'
    // A browser that is past the login too can read the QR as well.
    const reveal = action('Show a QR code for a browser', () => {
      zoom.hidden = false
      reveal.remove()
    })
  }
  countdown(expiresIn)
  let state = 'waiting'
  const watch = async () => {
    try {
      const data = await (await request('status', { invite })).json()
      if (turn !== sequence) return
      if (data.state === 'waiting') message.textContent = ''
      if (data.state === 'done') {
        stop()
        show('Device signed in', 'You can continue on your device or sign in another one.')
        action('Sign in another device', restart, true)
        action('Back to Scan', '/')
        return
      }
      if (data.state === 'cancelled') return decline()
      if (data.state === 'claimed' && mode !== 'quick' && state !== 'linked') {
        if (data.userCode) {
          const letters = data.userCode
          if (!/^[ABCDEFGHJKMNPQRSTVWXYZ]{8}$/.test(letters)) return failure(403)
          const dest = mode === 'portal' ? result.portal + '/device' : location.origin + '/authenticate/device'
          const url = dest + '?user_code=' + letters
          if (data.verificationUriComplete !== url || (mode === 'portal' && !url.startsWith('https://'))) return failure(403)
          state = 'linked'
          show('Do the letters match?', 'If your device shows these letters, open ' + (mode === 'portal' ? 'CI-Portal' : 'the Scan server') + ' below and approve there. Keep this tab open.' +
            (mode === 'portal' ? ' Choose the Scan server shown below.' : ''))
          get('match').textContent = letters.slice(0, 4) + '-' + letters.slice(4)
          get('match').hidden = false
          get('server').textContent = location.host
          const open = action('Open ' + authority, url, true) as HTMLAnchorElement
          open.target = '_blank'
          open.rel = 'noopener noreferrer'
          action('Cancel', decline)
        } else if (state === 'waiting') {
          state = 'linking'
          show('Requesting a device code…', 'Keep Companion Scan open on the other device.')
          action('Cancel', decline)
        }
      } else if (data.state === 'claimed' && state === 'waiting') {
        state = 'claimed'
        const device = data.client === 'browser' ? 'a web browser' : data.client === 'quest' ? 'a headset' : 'a phone or tablet'
        show('Do the numbers match?', 'Approve only if you see these six digits on your device. This signs ' + device + ' in as ' + email + '.')
        compare(data.match)
        action('Approve sign-in', async () => {
          window.clearTimeout(poll)
          state = 'approved'
          waiting()
          try {
            await request('approve', { invite, match: data.match })
            if (turn !== sequence) return
            pending = undefined
            void watch()
          } catch (error) { if (turn === sequence) failure(error) }
        }, true)
        action('Decline', decline)
      }
      if (turn === sequence) poll = window.setTimeout(watch, 1500)
    } catch (error) {
      if (turn !== sequence) return
      if (typeof error === 'number') return failure(error)
      if (state === 'waiting') message.textContent = 'Connection interrupted. Retrying…'
      poll = window.setTimeout(watch, 2500)
    }
  }
  poll = window.setTimeout(watch, 1500)
}

async function join(value: string) {
  const sequence = turn
  show('Connecting to Scan…')
  const joined = await request('join', { invite: value, client: 'browser', deviceName: 'Scan web browser', routes: true })
  const { deviceCode, match, expiresIn, userCode, mode: route, interval } = await joined.json()
  if (turn !== sequence) return
  pending = { deviceCode }
  if (route === 'server' || route === 'portal') {
    show('Check your computer', 'Compare the letters, then open ' + (route === 'portal' ? 'CI-Portal' : 'Scan server') + ' on your computer to approve.')
    get('match').textContent = userCode.slice(0, 4) + '-' + userCode.slice(4)
    get('match').hidden = false
  } else {
    show('Check your computer', 'If the numbers match, choose Approve sign-in on your computer. Keep this page open.')
    compare(match)
  }
  const wait = interval ? Math.max(5, interval) * 1000 : 2000
  countdown(expiresIn)
  action('Cancel', decline)
  const check = async () => {
    try {
      const response = await request('token', { deviceCode })
      if (turn !== sequence) return
      if (response.status === 200) {
        stop()
        location.replace(quest ? '/quest.html' : '/scanner.html?world=default')
        return
      }
    } catch (error) {
      if (turn !== sequence) return
      if (typeof error === 'number' && error !== 429) return failure(error)
    }
    poll = window.setTimeout(check, wait)
  }
  poll = window.setTimeout(check, wait)
}

async function enter() {
  const sequence = turn
  // With sign-in off there is no code to type: the page says so first, as the computer's page does (start()).
  const on = await signInOn()
  if (turn !== sequence) return
  if (!on) return failure(404)
  show('Enter your sign-in code', 'On your computer, choose Sign in another device and keep the QR page open. Type the eight letters here. You’ll compare the confirmation code afterwards.')
  get('manual').hidden = false
  code.focus()
  code.addEventListener('input', () => code.setCustomValidity(''))
  get('manual').addEventListener('submit', event => {
    event.preventDefault()
    const value = code.value.trim().toUpperCase()
    if (!/^[ABCDEFGHJKMNPQRSTVWXYZ]{4}-?[ABCDEFGHJKMNPQRSTVWXYZ]{4}$/.test(value)) {
      code.setCustomValidity('Enter the eight letters under the QR code.')
      code.reportValidity()
      return
    }
    code.value = ''
    void join(value).catch(failure)
  })
  action('Back to Scan', '/')
}

window.addEventListener('pagehide', event => {
  const active = !!pending
  stop(true)
  if (event.persisted && !recipient && active) {
    // A restored sender must not display a cancelled QR, or start a new one
    // automatically and thereby invalidate an invitation in another tab.
    failure(410)
  }
})
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  if (recipient) location.reload()
  else if (!actions.hasChildNodes()) {
    // Navigation interrupted the initial request or the final status check.
    show('Check your device', 'If you still need to sign in, show a new QR code.')
    action('Show a new QR code', restart, true)
  }
})
if (window.top !== window.self) failure(403)
else if (invite) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(invite)) failure(410)
  else {
    // The invitation stays on this page. Any app can register the Scan apps' URL schemes. A link
    // that carried it there would hand the sign-in to whichever app answered. The app reads the QR
    // on the computer with its own camera instead.
    const app = quest ? 'Open Scan for Quest and choose Scan QR to read the code on your computer.'
      : webXrHeadset ? 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'
      // Scan WebXR always draws the headset button (headsetGuidance), never Scan sign-in QR.
      : /Android/i.test(navigator.userAgent) ? 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer. In Scan WebXR choose Enter code or scan QR.'
      : 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer.'
    show('Sign in on this device', app + ' Or continue in this browser.')
    action('Use this browser', () => { void join(invite).catch(failure) })
    get('enter').hidden = false
  }
} else if (headset) {
  void (async () => {
    const { browserPairOptions } = await import('../ui/browser-pair.ts')
    const options = await browserPairOptions()
    if (!options) {
      const who = await fetch('/authenticate/whoami', { credentials: 'same-origin', cache: 'no-store' })
      if (who.ok) {
        show('Signed in', 'This headset browser can now use Companion Scan.')
        action('Open Scan', quest ? '/quest.html' : '/webxr.html', true)
      } else failure(404)
      return
    }
    const { openBrowserPair } = await import('../ui/browser-pair-dialog.ts')
    show('Sign in on this headset', 'Scan a QR code from your computer or approve a device code with your phone.')
    action('Sign in with QR or code', () => openBrowserPair(options), true)
    action('Use Companion Account', '/authenticate/oidc?redirect=%2Fpair.html%3Fheadset%3D1')
    openBrowserPair(options)
  })().catch(failure)
} else if (recipient) void enter().catch(failure)
else void start().catch(failure)
