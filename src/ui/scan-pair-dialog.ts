/** Sign into the configured Scan server with an invitation from its web app. */
import { scanARPlugin } from '../ar/native-bridge.ts'
import { apiBase, isAndroidShell, isCapacitorShell, parseServerAddress, saveServerAddress, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { keepPhonePairSession, keepPhonePortalSession } from '../shared/shell-sign-in.ts'
import { manualPairInvite, otherSignIns, pairPhone, scannedPairInvite, type PairResult } from './scan-pair.ts'
import { headsetGuidance } from './platform-advice.ts'
import { readCamera } from './read-sign-in-qr.ts'
import { CHECK_TEXT, openServerDialog } from './server-setting.ts'
import { openShellDialog } from './shell-dialog.ts'

export const PHONE_PAIRED_EVENT = 'companion-scan-phone-paired'

export interface ScanPairOptions {
  /** A typed server must match the QR host, including its port. */
  expectedServer?: string
  /** Only an explicit "Scan sign-in QR" button opts into opening the camera. */
  scan?: boolean
  /** Welcome can offer its usual device-code flow if the server blocks direct pairing. */
  onCompanion?: (noQr: boolean) => void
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

// A camera API may still yield no image. Never request permission to draw sign-in choices.
export function canTryQr(doc: Document): boolean {
  return typeof doc.defaultView?.navigator.mediaDevices?.getUserMedia === 'function'
}

let active: HTMLDialogElement | undefined

export function openScanPairDialog(options: ScanPairOptions = {}): HTMLDialogElement {
  if (active?.open) return active
  const body = document.createElement('div')
  body.className = 'cs-portal'
  const headset = headsetGuidance()
  let cameraUnavailable = !canTryQr(document)
  const title = headset && !cameraUnavailable ? 'Sign in with a code or QR'
    : options.scan ? 'Sign in with a QR code' : 'Sign in with a code'
  const dialog = openShellDialog(title, [body])
  active = dialog
  const native = scanARPlugin()
  const android = isAndroidShell() ? native : null
  // Preserve a manually entered server when switching methods. A QR may never override it.
  let draft = ''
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
      // A redirect can hide a perfectly valid invitation. Probe without the invitation or
      // credentials, then let the user explicitly choose Portal. Never follow that redirect.
      const turnedAway = result === 'offline' && !(await otherSignIns(server)).server
      if (!dialog.open) return
      const { onCompanion } = options
      const fallback = onCompanion && (result === 'offline' || result === 'refused')
      const retry = button('Try again', () => choose(), !fallback)
      const message = turnedAway ? CHECK_TEXT.redirected : fallback
        ? 'Could not connect with this code. Your server may require Companion Account sign-in.'
        : messages[result]
      if (fallback) {
        show(alert(message), button('Sign in with Companion Account', () => {
          if (!dialog.open) return
          close()
          onCompanion(turnedAway)
        }, true), retry, cancel())
      } else show(alert(message), retry, cancel())
    }
  }

  function choose(problem?: string, denied = false): void {
    task?.abort()
    const instruction = text('On your computer, open Account in Companion Scan and choose “Sign in another device”.')
    const server = options.expectedServer || apiBase()
    const manual = headset || !options.scan || cameraUnavailable || denied
    const camera = button('Scan QR code', () => { void scan() }, !manual)
    show(...(problem ? [alert(problem)] : []), instruction)
    if (denied && native?.openSettings) {
      const settings = button('Open Settings', async () => {
        try { await native.openSettings!() } catch {
          settings.replaceWith(alert('App settings are unavailable. You can still sign in with a code.'))
        }
      })
      body.append(settings)
    }
    if (!manual) body.append(camera)
    const form = document.createElement('form')
    form.className = 'cs-server-form'
    const address = document.createElement('input')
    if (!server) {
      const host = document.createElement('label')
      host.textContent = 'Scan server address'
      address.inputMode = 'url'
      address.placeholder = 'https://scan.example.org'
      address.autocapitalize = 'none'
      address.autocomplete = 'off'
      address.spellcheck = false
      address.required = true
      address.value = draft
      address.addEventListener('input', () => {
        draft = address.value
        address.setCustomValidity('')
      })
      host.append(address)
      form.append(host)
    }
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
    form.append(label)
    if (headset && !cameraUnavailable) {
      // The camera is optional on headsets. Keep both actions together, with the code first.
      const actions = document.createElement('div')
      actions.className = 'cs-pair-methods'
      actions.append(submit, camera)
      form.append(actions)
    } else form.append(submit)
    form.addEventListener('submit', e => {
      e.preventDefault()
      const origin = parseServerAddress(server || address.value, location.origin)
      if (!origin.ok) {
        address.setCustomValidity('Use the HTTPS server address on your computer, without a page or sign-in code.')
        address.reportValidity()
        return
      }
      const invite = manualPairInvite(input.value)
      if (invite) void join(invite, origin.origin)
      else {
        input.setCustomValidity('Enter the 8 letters shown next to the QR code.')
        input.reportValidity()
      }
    })
    body.append(form)
    if (server) body.append(text(new URL(server).host, 'cs-portal-countdown'))
    if (cameraUnavailable) {
      if (!problem) body.append(text('QR scanning is unavailable here. Code sign-in needs no camera.'))
    } else if (manual && !headset) body.append(camera)
    if (manual && !problem && !headset) (server ? input : address).focus()
  }

  async function scan(): Promise<void> {
    if (cameraUnavailable) { choose(); return }
    const typed = draft.trim() ? parseServerAddress(draft, location.origin) : null
    if (typed && !typed.ok) { choose('Correct the server address or clear it to use the QR code.'); return }
    const signal = start()
    const useCode = button('Enter code instead', () => choose())
    // Some headset WebViews reject getUserMedia without ever asking Android for CAMERA.
    // The permission prompt can temporarily hide the WebView. Begin watching visibility
    // only after the result, and never open a camera after the user switched to a code.
    if (android?.checkPermissions && android.requestPermissions) {
      show(text('Checking camera access for QR sign-in…'), useCode, cancel())
      try {
        let { camera } = await android.checkPermissions()
        if (signal.aborted || !dialog.open) return
        // Back can leave Capacitor in 'denied' even when Android will still prompt.
        if (camera !== 'granted') {
          camera = (await android.requestPermissions({ permissions: ['camera'] })).camera
        }
        if (signal.aborted || !dialog.open) return
        if (camera !== 'granted') {
          choose('Camera access was not granted. Use the code below or check camera permissions if available.', true)
          return
        }
      } catch {
        if (!signal.aborted && dialog.open) choose('Could not check camera access. Use the code below.')
        return
      }
    }
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.className = 'cs-pair-camera'
    video.setAttribute('aria-label', 'QR scanner')
    show(text('Point your camera at the QR code on your computer. Find it in Account under “Sign in another device”.'), video,
      useCode, cancel())
    // Time out a missing image, never the user's QR alignment. Aborting here
    // also releases any camera stream that resolves after a retry.
    const timer = setTimeout(() => {
      if (!signal.aborted && dialog.open) choose('No camera image arrived. Enter the code below or try the camera again.')
    }, 12_000)
    const clearDeadline = () => clearTimeout(timer)
    signal.addEventListener('abort', clearDeadline, { once: true })
    // A native permission sheet can hide the page before getUserMedia
    // resolves. Once video is attached, backgrounding always stops it.
    document.addEventListener('visibilitychange', () => { if (document.hidden && video.srcObject) choose() }, { signal })
    void readCamera(video, signal, (value) => {
      if (signal.aborted || !dialog.open) return
      const current = apiBase()
      const expected = options.expectedServer || typed?.origin || current
      const entry = scannedPairInvite(value, expected, location.origin)
      task?.abort()
      if (!entry) { choose('Use a sign-in QR code from ' + (expected ? new URL(expected).host : 'Companion Scan') + '.'); return }
      if (current) { void join(entry.invite, entry.origin); return }
      const host = new URL(entry.origin).host
      show(text(headset ? 'Use this Scan server on this headset?' : 'Use this Scan server on this phone?'), text(host, 'cs-portal-address'),
        text('Continue only if this is the address you opened on your computer.'),
        button('Continue', () => { void join(entry.invite, entry.origin) }, true), cancel())
    }, clearDeadline).catch((error: unknown) => {
      if (signal.aborted || !dialog.open) return
      const name = error instanceof DOMException ? error.name : ''
      cameraUnavailable = name === 'NotFoundError' || name === 'NotSupportedError' || name === 'OverconstrainedError'
      choose(cameraUnavailable ? 'This device does not provide a camera for QR scanning. Enter the code below.'
        : 'Camera unavailable. Enter the code below.', name === 'NotAllowedError')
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
  } else if (options.scan) void scan()
  else choose()
  return dialog
}
