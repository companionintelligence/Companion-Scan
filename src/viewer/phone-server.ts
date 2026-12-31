/**
 * "Phone on this network", in the desktop app's Add a room: starts the HTTPS server that gives phones the scanner
 * from this computer (desktop/src-tauri/src/phone_server.rs) and shows where to open it. Phones' requests go on to the
 * Scan server this editor uses, so a phone needs no way to that server but this computer.
 *
 * Off until someone presses Start, and it ends with the app. The QR code is the Place's scanner link moved onto this
 * computer's address. The link holds no key where a sign-in does the job (./device-link.ts, `phoneScan`); where it does
 * hold one the code carries that link's access, and every code is shown only on request, like the other share codes.
 */

/** What the app answers: the addresses phones can open, and the Scan server their requests go to. */
export interface PhoneServerStatus {
  urls: string[]
  port: number
  server: string
}

export interface PhoneServerCore {
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>
}

/** A QR code kept behind its own button, as the share links' are (viewer.ts, buildQrDisclosure). */
export type PhoneQr = (url: string, caption: string | null) => { button: HTMLElement; panel: HTMLElement }

export interface PhoneServerPanelOptions {
  core: PhoneServerCore
  /** The Scan server the editor uses (src/shared/api-base.ts, apiBase): '' when none is set. */
  server: () => string
  host: HTMLElement
  qr: PhoneQr
  /** `secret`: the address holds a key, so a field for a copy by hand is drawn blurred. */
  copy: (button: HTMLButtonElement, url: string, secret: boolean) => void
  doc?: Document
}

export const PHONE_SERVER_HINT = 'Phones on the same network open the scanner from this computer, over HTTPS.'
export const PHONE_SERVER_NO_SERVER = 'Set the Scan server first: phones send their scans to it through this computer.'
export const PHONE_SERVER_WARNING = "A phone's browser warns about this computer's certificate: continue past it once."
/** Windows and macOS ask when the server starts. The code is shown either way, and phones get no answer. */
export const PHONE_SERVER_FIREWALL = 'If this computer asks whether Companion Scan Editor may use the network, allow it. Phones cannot connect otherwise.'
/** The caption of a code that carries no access of its own: it opens the scanner and nothing more. */
export const PHONE_SERVER_PLAIN_CAPTION = 'Opens the scanner on a phone on the same network.'

/**
 * The address a phone opens: this computer's first address with the path and query of the Place's scanner link, which
 * names the Place the phone scans into. `grantsAccess` says the code carries that link's access: the link holds a key.
 */
export function phoneLink(base: string, scannerLink: string | undefined): { url: string; grantsAccess: boolean } {
  if (scannerLink) {
    try {
      const link = new URL(scannerLink, base)
      return { url: `${base}${link.pathname}${link.search}`, grantsAccess: Boolean(link.searchParams.get('token')) }
    } catch {
      // A link that does not read as one: the scanner alone.
    }
  }
  return { url: `${base}/`, grantsAccess: false }
}

/** Whether two server addresses name the same origin. */
export function sameServer(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

function asStatus(value: unknown): PhoneServerStatus | null {
  const status = value as Partial<PhoneServerStatus> | null
  return status && Array.isArray(status.urls) && typeof status.server === 'string' ? status as PhoneServerStatus : null
}

const message = (error: unknown): string => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error))

export function createPhoneServerPanel(options: PhoneServerPanelOptions): { setScannerLink: (link: string | undefined) => void } {
  const { core, server, host, qr, copy } = options
  const doc = options.doc ?? document
  let status: PhoneServerStatus | null = null
  let scannerLink: string | undefined
  let error = ''
  let busy = false

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag)
    node.className = className
    node.textContent = text
    return node
  }
  const button = (className: string, text: string, onClick: () => void): HTMLButtonElement => {
    const node = element('button', className, text)
    node.type = 'button'
    node.disabled = busy
    node.addEventListener('click', onClick)
    return node
  }

  const render = (): void => {
    const block = element('div', 'scanner-share phone-server')
    const head = element('div', 'scanner-share-head')
    head.append(element('span', '', 'Phone on this network'), element('small', '', status ? PHONE_SERVER_WARNING : PHONE_SERVER_HINT))
    const actions = element('div', 'ed-wrap')
    const addresses = status?.urls.map((url) => element('code', 'phone-server-url', url)) ?? []
    const firewall = element('small', 'phone-server-note', PHONE_SERVER_FIREWALL)
    block.append(head, ...addresses, actions)
    if (!status) {
      const start = button('ed-btn is-fill is-small', busy ? 'Starting…' : 'Start', () => { void run(true) })
      if (!server()) {
        start.disabled = true
        block.append(element('small', 'phone-server-note', PHONE_SERVER_NO_SERVER))
      } else {
        block.append(firewall)
      }
      actions.append(start)
    } else if (status.urls.length === 0) {
      block.append(element('small', 'phone-server-note', 'This computer has no network address a phone could reach.'))
      actions.append(button('ed-btn is-line is-small', 'Stop', () => { void stop() }))
    } else {
      const link = phoneLink(status.urls[0]!, scannerLink)
      const code = qr(link.url, link.grantsAccess ? null : PHONE_SERVER_PLAIN_CAPTION)
      code.button.className = 'ed-btn is-fill is-small'
      const copyButton = button('ed-btn is-line is-small', 'Copy', () => {})
      copy(copyButton, link.url, link.grantsAccess)
      actions.append(code.button, copyButton, button('ed-btn is-line is-small', 'Stop', () => { void stop() }))
      block.append(code.panel, firewall)
    }
    if (error) block.append(element('small', 'phone-server-note phone-server-error', error))
    host.replaceChildren(block)
  }

  /** Starts the server for the Scan server in use now. `asked` is false for a restart nobody pressed for. */
  const run = async (asked: boolean): Promise<void> => {
    const target = server()
    if (busy || !target) return
    busy = true
    error = ''
    if (asked) render()
    try {
      status = asStatus(await core.invoke('phone_server_start', { server: target }))
    } catch (failure) {
      status = null
      error = message(failure)
    }
    busy = false
    render()
  }

  const stop = async (): Promise<void> => {
    try {
      await core.invoke('phone_server_stop')
      status = null
      error = ''
    } catch (failure) {
      error = message(failure)
    }
    render()
  }

  render()
  // The server outlives a reload of the editor. One started for another Scan server moves to the one in use.
  void core.invoke('phone_server_status').then(async (value) => {
    const running = asStatus(value)
    if (!running) return
    status = running
    if (!server()) await stop()
    else if (!sameServer(running.server, server())) await run(false)
    else render()
  }).catch(() => {})

  return {
    setScannerLink(link) {
      scannerLink = link
      render()
    },
  }
}
