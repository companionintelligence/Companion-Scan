/** The same pre-session choices in a headset, a WebXR phone and the scanner. No XR permission or UA check is needed. */
import { signInBrowser, type BrowserChallenge, type BrowserPairOptions, type BrowserPairStart } from './browser-pair.ts'
import { icon } from './icons.ts'
import { iconEl } from './fp/dom.ts'
import { qrCodeSvg } from './qr-code.ts'
import { readCamera } from './read-sign-in-qr.ts'
import { manualPairInvite, scannedPairInvite } from './scan-pair.ts'
import { openShellDialog } from './shell-dialog.ts'

const LABEL = 'Sign in with QR or code'

function text(value: string): HTMLParagraphElement {
  const line = document.createElement('p')
  line.textContent = value
  return line
}

function button(label: string, run: () => void): HTMLButtonElement {
  const control = document.createElement('button')
  control.className = 'cs-btn'
  control.type = 'button'
  control.textContent = label
  control.addEventListener('click', run)
  return control
}

export function browserPairButton(options: BrowserPairOptions, compact = false): HTMLButtonElement {
  const entry = button(LABEL, () => openBrowserPair(options))
  entry.setAttribute('aria-haspopup', 'dialog')
  entry.classList.add('cs-pair')
  entry.innerHTML = icon('qr', { size: '22px' })
  const name = document.createElement('span')
  name.textContent = LABEL
  entry.append(name)
  if (compact) {
    entry.classList.add('cs-pair-icon')
    entry.setAttribute('aria-label', LABEL)
    entry.title = LABEL
  }
  return entry
}

function problem(status: unknown): string {
  switch (status) {
    case 410: return 'This code expired or was declined. Get a new code and try again.'
    case 409: return 'That code is already in use. Get a new code for this device.'
    case 429: return 'Too many attempts. Wait a few minutes and try again.'
    case 403: return 'This account cannot sign in to this server. Check the selected Hub or try a different account.'
    case 400: return 'This sign-in request could not be verified. Get a new code and try again.'
    default: return 'Could not reach your Scan server. Check your connection and try again.'
  }
}

export function openBrowserPair(options: BrowserPairOptions): void {
  const body = document.createElement('div')
  body.className = 'cs-browser-pair'
  const dialog = openShellDialog('Sign in to Scan', [body])
  const heading = dialog.querySelector('h2')!
  dialog.classList.add('cs-pair-dialog')
  const camera = typeof navigator.mediaDevices?.getUserMedia === 'function'
  let task: AbortController | undefined
  const stop = () => task?.abort()
  const start = () => {
    stop()
    task = new AbortController()
    return task.signal
  }
  const cancel = () => button('Cancel', close)
  const back = () => button('Back', () => choose())
  const show = (title: string, ...nodes: HTMLElement[]) => {
    heading.textContent = title
    body.replaceChildren(...nodes)
    body.parentElement?.scrollTo(0, 0)
    body.focus({ preventScroll: true })
  }
  // A method replaces the previous one in this dialog. Keep Close available
  // even when the camera is busy or approval is still pending.
  body.tabIndex = -1
  body.setAttribute('role', 'group')
  body.setAttribute('aria-labelledby', heading.id)
  dialog.addEventListener('close', () => {
    stop()
    window.removeEventListener('pagehide', close)
  })
  const close = () => { stop(); dialog.close() }
  window.addEventListener('pagehide', close, { once: true })

  function choose(error?: string): void {
    stop()
    if (!camera) return enterCode(error)
    const reader = button('Scan sign-in QR', scan)
    reader.classList.add('cs-btn-primary')
    reader.prepend(iconEl(document, 'qr-code'))
    const code = button('Enter a code', () => enterCode())
    code.prepend(iconEl(document, 'keyboard'))
    show('Sign in to Scan', text('On another screen, open ' + location.host + ' and choose “Sign in another device”.'), reader, code, phone())
    warn(error)
  }

  function warn(error?: string): void {
    if (!error) return
    const warning = text(error)
    warning.setAttribute('role', 'alert')
    body.prepend(warning)
  }

  function phone(): HTMLButtonElement {
    const choice = button('Use my phone', () => {
      if (!options.portal) return join({ mode: 'server' })
      show('Use my phone', text('Choose where to approve this sign-in.'),
        button('Scan server', () => join({ mode: 'server' })),
        button('CI-Portal', () => join({ mode: 'portal' })), back())
    })
    choice.prepend(iconEl(document, 'smartphone'))
    return choice
  }

  function enterCode(error?: string): void {
    stop()
    const form = document.createElement('form')
    form.className = 'cs-server-form'
    const label = document.createElement('label')
    label.textContent = 'Enter sign-in code'
    const input = document.createElement('input')
    input.placeholder = 'ABCD-EFGH'
    input.autocapitalize = 'characters'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.required = true
    input.maxLength = 9
    input.addEventListener('input', () => input.setCustomValidity(''))
    label.append(input)
    const submit = document.createElement('button')
    submit.className = 'cs-btn cs-btn-primary'
    submit.type = 'submit'
    submit.textContent = 'Continue'
    form.append(label, submit)
    form.addEventListener('submit', event => {
      event.preventDefault()
      const invite = manualPairInvite(input.value)
      if (!invite) {
        input.setCustomValidity('Enter the eight letters shown with the QR code.')
        input.reportValidity()
        return
      }
      input.value = ''
      join({ invite })
    })
    show('Sign in with a code', text('Use the eight letters beside the QR code on ' + location.host + '.'), form, camera ? back() : phone())
    warn(error)
  }

  function scan(): void {
    const signal = start()
    const video = document.createElement('video')
    video.className = 'cs-pair-camera'
    video.muted = true
    video.playsInline = true
    video.setAttribute('aria-label', 'Sign-in QR scanner')
    show('Scan the QR code', text('Point the camera at the code on ' + location.host + '.'), video, button('Use a code instead', () => enterCode()))
    document.addEventListener('visibilitychange', () => { if (document.hidden) choose() }, { signal })
    void readCamera(video, signal, value => {
      if (signal.aborted || !dialog.open) return
      const entry = scannedPairInvite(value, location.origin)
      if (!entry) return choose('Use a sign-in QR code from ' + location.host + '.')
      join({ invite: entry.invite })
    }).catch(() => {
      if (!signal.aborted && dialog.open) enterCode('Camera unavailable. Try a code instead.')
    })
  }

  function join(request: BrowserPairStart): void {
    const signal = start()
    const status = text('Connecting to Scan…')
    status.setAttribute('role', 'status')
    show('Signing in', status, cancel())
    void signInBrowser(request, options, signal, view => drawChallenge(view, signal)).then(() => {
      if (!signal.aborted && dialog.open) location.reload()
    }).catch(error => {
      if (!signal.aborted && dialog.open) choose(problem(error))
    })
  }

  function drawChallenge(view: BrowserChallenge, signal: AbortSignal): void {
    const code = document.createElement('output')
    code.className = 'cs-portal-code cs-pair-code'
    code.textContent = view.displayCode
    const remaining = text('')
    remaining.className = 'cs-portal-countdown'
    const tick = () => {
      const left = Math.max(0, Math.ceil((view.expiresAt - Date.now()) / 1000))
      remaining.textContent = 'Expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
    }
    tick()
    const timer = setInterval(tick, 1000)
    signal.addEventListener('abort', () => clearInterval(timer), { once: true })
    if (view.approval) {
      const label = view.approval.mode === 'server' ? 'Scan server' : 'CI-Portal'
      const qr = document.createElement('div')
      qr.className = 'cs-browser-qr'
      qr.innerHTML = qrCodeSvg(view.approval.url, { size: 240, label: label + ' approval QR code' })
      const fallback = text(label + ' · ' + view.approval.url.split('?')[0])
      fallback.className = 'cs-browser-address'
      show('Approve on your phone', text('Scan with your phone. Approve only if the letters match.'), qr, code, fallback, remaining, cancel())
    } else {
      show('Check the numbers', text('Approve on the other screen only if these numbers match.'), code, remaining, cancel())
    }
  }

  choose()
}
