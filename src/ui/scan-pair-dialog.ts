/** Sign into the configured Scan server with an invitation from its web app. */
import { apiBase, isAndroidShell, isCapacitorShell, saveServerAddress, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { keepPhonePairSession, keepPhonePortalSession } from '../shared/shell-sign-in.ts'
import { manualPairInvite, pairPhone, scannedPairInvite, type PairResult } from './scan-pair.ts'
import { headsetGuidance } from './platform-advice.ts'
import { readCamera } from './read-sign-in-qr.ts'
import { openServerDialog } from './server-setting.ts'
import { openShellDialog } from './shell-dialog.ts'

export const PHONE_PAIRED_EVENT = 'companion-scan-phone-paired'

export interface ScanPairOptions {
  /** A typed server must match the QR host, including its port. */
  expectedServer?: string
  /** Only an explicit "Scan sign-in QR" button opts into opening the camera. */
  scan?: boolean
  /** A system browser link needs confirmation in the app before contacting the server. */
  invite?: string
}

const messages: Record<Exclude<PairResult, 'cancelled' | 'done'>, string> = {
  expired: 'This code expired or was cancelled. Get a new one on your computer.',
  refused: 'That code did not work. Check that both screens use the same Scan server and try a new code.',
  offline: 'Could not reach your Scan server. Check your connection and try again.',
  storage: 'This device could not save the sign-in. Check storage and try again.',
  busy: 'Too many attempts. Wait a moment before trying a new code.',
  denied: 'Sign-in was declined. Start again on your computer if you meant to approve it.',
  portal: 'The Portal or Hub does not match this Scan server. Check the Portal in Companion Account and select the same Hub on your computer.',
}

function text(value: string, style = ''): HTMLElement {
  const p = document.createElement('p')
  p.textContent = value
  p.className = style
  return p
}

function button(label: string, click: () => void, primary = false): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = primary ? 'cs-btn cs-btn-primary' : 'cs-btn'
  btn.textContent = label
  btn.addEventListener('click', click)
  return btn
}

let active: HTMLDialogElement | undefined

export function openScanPairDialog(options: ScanPairOptions = {}): HTMLDialogElement {
  if (active?.open) return active
  const body = document.createElement('div')
  body.className = 'cs-portal'
  const dialog = openShellDialog(options.scan ? 'Sign in with a QR code' : 'Sign in with a code', [body])
  active = dialog
  let task: AbortController | undefined
  const close = () => { task?.abort(); dialog.close() }
  const cancel = () => button('Cancel', close)
  const start = () => {
    task?.abort()
    task = new AbortController()
    return task.signal
  }
  const show = (...nodes: Node[]) => {
    body.replaceChildren(...nodes)
    body.parentElement?.scrollTo(0, 0)
  }
  const alert = (message: string) => {
    const p = text(message, 'cs-result')
    p.dataset['tone'] = 'bad'
    p.setAttribute('role', 'alert')
    return p
  }
  const setServer = () => {
    close()
    const setup = openServerDialog({ onSaved: () => {
      setup.close()
      openScanPairDialog({ ...options, scan: false })
    } })
  }

  const join = async (invite: string, server = apiBase()) => {
    const prior = apiBase()
    if ((prior && prior !== server) || (options.expectedServer && options.expectedServer !== server)) {
      choose('Use a sign-in code from the server you selected.')
      return
    }
    if (!server) { setServer(); return }
    const signal = start()
    const status = text('Checking your sign-in code…')
    status.setAttribute('role', 'status')
    show(status, cancel())
    window.addEventListener(SCAN_SERVER_CHANGE_EVENT, close, { once: true, signal })
    // An expired or cancelled invitation must leave server selection untouched. Only persist the
    // confirmed host once the matching server has actually granted access.
    const mayKeep = (): boolean => {
      if (!dialog.open || signal.aborted || prior !== apiBase()) return false
      window.removeEventListener(SCAN_SERVER_CHANGE_EVENT, close)
      return prior === server || saveServerAddress(server)
    }
    const result = await pairPhone({
      server, invite, signal,
      deviceName: isAndroidShell() ? 'Scan for Android' : 'Scan for iPhone',
      onMatch(match, expiresAt, mode) {
        const code = text(match, mode ? 'cs-portal-code cs-pair-code' : 'cs-portal-code')
        code.setAttribute('role', 'status')
        const remaining = text('', 'cs-portal-countdown')
        const update = () => {
          const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
          remaining.textContent = 'Expires in ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
        }
        update()
        const timer = setInterval(update, 1_000)
        signal.addEventListener('abort', () => clearInterval(timer), { once: true })
        if (mode) {
          const issuer = mode === 'portal' ? 'CI-Portal' : 'Scan server'
          show(text('On your computer, choose “Open ' + issuer + '”.'), code,
            text('Check this code on the approval page. Approve only if the codes match.'), remaining, cancel())
        } else {
          show(text('Compare this number with the one on your computer.'), code,
            text('If they match, approve this device on your computer. Otherwise, cancel.'), remaining, cancel())
        }
      },
      keep: (token) => mayKeep() ? keepPhonePairSession(server, token) : Promise.resolve(false),
      keepPortal: (session) => session.scan === server && mayKeep() ? keepPhonePortalSession(session) : Promise.resolve(false),
    })
    if (signal.aborted || !dialog.open) return
    task?.abort()
    if (result === 'done') {
      close()
      document.dispatchEvent(new Event(PHONE_PAIRED_EVENT))
    } else if (result !== 'cancelled') {
      show(alert(messages[result]), button('Try again', () => choose(), true), cancel())
    }
  }

  function choose(problem?: string): void {
    task?.abort()
    const instruction = text('On your computer, open Account in Companion Scan and choose “Sign in another device”.')
    const server = options.expectedServer || apiBase()
    const manual = !options.scan && !!server
    const camera = button('Scan QR code', scan, !manual)
    show(...(problem ? [alert(problem)] : []), instruction)
    if (!manual) body.append(camera)
    if (!server) {
      body.append(button('Add server to enter a code', setServer))
      return
    }
    const form = document.createElement('form')
    form.className = 'cs-server-form'
    const label = document.createElement('label')
    label.textContent = manual ? 'Enter the 8 letters on your computer' : 'Or enter the 8 letters on your computer'
    const input = document.createElement('input')
    input.placeholder = 'ABCD-EFGH'
    input.autocapitalize = 'characters'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.maxLength = 9
    input.required = true
    input.addEventListener('input', () => { input.setCustomValidity('') })
    label.append(input)
    const submit = document.createElement('button')
    submit.type = 'submit'
    submit.className = manual ? 'cs-btn cs-btn-primary' : 'cs-btn'
    submit.textContent = 'Use code'
    form.append(label, submit)
    form.addEventListener('submit', e => {
      e.preventDefault()
      const invite = manualPairInvite(input.value)
      if (invite) void join(invite, server)
      else {
        input.setCustomValidity('Enter the 8 letters shown next to the QR code.')
        input.reportValidity()
      }
    })
    body.append(form, text(new URL(server).host, 'cs-portal-countdown'))
    if (manual) {
      body.append(camera)
      input.focus()
    }
  }

  function scan(): void {
    const signal = start()
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.className = 'cs-pair-camera'
    video.setAttribute('aria-label', 'QR scanner')
    show(text('Point your camera at the QR code on your computer. Find it in Account under “Sign in another device”.'), video,
      button('Enter code instead', () => choose()), cancel())
    document.addEventListener('visibilitychange', () => { if (document.hidden) choose() }, { signal })
    void readCamera(video, signal, (value) => {
      if (signal.aborted || !dialog.open) return
      const current = apiBase()
      const expected = options.expectedServer || current
      const entry = scannedPairInvite(value, expected, location.origin)
      task?.abort()
      if (!entry) { choose('Use a sign-in QR code from ' + (expected ? new URL(expected).host : 'Companion Scan') + '.'); return }
      if (current) { void join(entry.invite); return }
      const host = new URL(entry.origin).host
      show(text(headsetGuidance() ? 'Use this Scan server on this headset?' : 'Use this Scan server on this phone?'), text(host, 'cs-portal-address'),
        text('Continue only if this is the address you opened on your computer.'),
        button('Continue', () => { void join(entry.invite, entry.origin) }, true), cancel())
    }).catch(() => {
      if (!signal.aborted && dialog.open) choose('Camera unavailable. Allow camera access in Settings or enter the code below.')
    })
  }

  window.addEventListener('pagehide', close)
  dialog.addEventListener('close', () => {
    task?.abort()
    window.removeEventListener('pagehide', close)
    if (active === dialog) active = undefined
  }, { once: true })
  if (!isCapacitorShell()) {
    show(text(headsetGuidance() ? 'Open this invitation in the Scan app on your headset.' : 'Open this invitation in the Scan app on your phone.'), cancel())
  } else if (options.invite) {
    const server = apiBase()
    if (server) {
      show(text('Continue with the QR code you scanned?'), text(new URL(server).host, 'cs-portal-address'),
        text('Only continue if you started this sign-in on your computer.'), button('Continue', () => void join(options.invite!), true), cancel())
    } else {
      show(text('Add the Scan server shown on your computer before signing in.'), button('Add server', setServer, true), cancel())
    }
  } else if (options.scan) scan()
  else choose()
  return dialog
}
