/**
 * Settings (A31; docs/factory/29-footprint-redesign/0005): one page opened from Home's Settings with its pages. DOM
 * only: what each row says comes in a {@link SettingsView}. What a tap does goes out through
 * {@link SettingsHandlers}. ./settings-screen.ts reads the state and does the work.
 *
 * The server comes first under its own heading, with what goes to it (Account, Companion Memory, Photos for 3D). A
 * group for this device and one for help and privacy follow. Opening account management takes the person to Companion Hub.
 */
import type { CaptureProfile } from '../../inference/prompt.ts'
import type { AddressLookup } from '../../shared/server-capabilities.ts'
import { localBridge, modeCopy } from '../../inference/android.ts'
import { androidMode, apiBase, isCapacitorShell, isNativeShell, saveAndroidMode, type ScanMode } from '../../shared/api-base.ts'
import { headsetGuidance, offersGimbalLink } from '../platform-advice.ts'
import { enterCodeLink, isGuestLink, pairLink, phonePairChoices } from '../pair-entry.ts'
import { formatBytes } from '../../inference/model-provisioning.ts'
import type { ThemeChoice } from '../theme.ts'
import { fpButton } from './button.ts'
import type { DeviceModel } from './device-model.ts'
import { namingDevice } from './device-word.ts'
import { h, iconEl } from './dom.ts'
import { openPage, type PageHandle } from './page.ts'
import { fpPill } from './pill.ts'
import { SERVER_PROBLEM_COPY, serverProblemText } from './problem-copy.ts'
import { fpList, fpRow } from './row.ts'
import { fpSegmented } from './segmented.ts'
import { openSheet } from './sheet.ts'
import { showToast } from './toast.ts'
import { diagnostics } from '../../shared/diagnostics.ts'
import { fpSwitch } from './switch.ts'
import {
  ABOUT_COPY,
  ACCOUNT_COPY,
  APPEARANCE_COPY,
  foundOnAccount,
  LOCATION_COPY,
  lookUpLine,
  memoryNotReachableText,
  MODEL_FAILED_LINE,
  NAMING_COPY,
  modelAbsentLine,
  modelDownloadingLine,
  modelNoRoomLine,
  modelPartLine,
  modelReadyLine,
  namingNotWorkingText,
  namingOnServer,
  notAnsweringText,
  OTHER_DEVICES,
  PROFILE_COPY,
  photosLine,
  scansOnPhone,
  SERVER_PAGE_COPY,
  SETTINGS_COPY,
  signedInAs,
  versionText,
  waitingToSend,
} from './settings-copy.ts'

/** `sign-in`: something in front of the server asks for it, as a Companion Hub's login does. */
export type ServerState = 'checking' | 'connected' | 'not-answering' | 'sign-in'

export interface SettingsServer {
  /** The short name (beta-red). */
  name: string
  /** The full host and port, to check against Companion Hub. */
  host: string
  state: ServerState
  /** Whether the server names things: null while it loads or when it didn't say. */
  naming: 'ready' | 'not-working' | null
  /** What it makes (`makesText`), or null when its report couldn't be read. */
  makes: string | null
  /** Details: what /health and /authenticate/status said, null where they didn't. */
  version: string | null
  model: string | null
  signIn: boolean | null
  /** A phone app can point at another server. A browser's server is the page's own. */
  canChange: boolean
}

export type SettingsAccount =
  | { state: 'hidden' }
  | { state: 'signed-out' }
  | { state: 'signed-in', account: string | null, server: string | null, memory: boolean }

export type SettingsMemory = 'connected' | 'not-reachable' | 'not-connected' | null

export interface SettingsView {
  /** Null with no server set (a phone app before its first server) and on a site that runs none. */
  server: SettingsServer | null
  /** The page's own site runs no server (siteHasNoServer, src/ui/ftue-status.ts). A browser has no address to change. */
  siteWithoutServer?: boolean
  account: SettingsAccount
  /** False where a phone's QR and code can't work at the server (otherSignIns, src/ui/scan-pair.ts): none is offered. */
  canPair?: boolean
  memory: SettingsMemory
  /** Photos for 3D's switch. */
  photos: boolean
  /** Scans this phone keeps and hasn't sent. */
  waiting: number
  /**
   * `lookUp` is this device's yes to the server's address lookup. `lookup` is the route it names, null when the server
   * has none (or has not answered yet). Then the switch is not drawn.
   */
  location: { suggestNearest: boolean, lookUp: boolean, lookup: AddressLookup | null }
  theme: ThemeChoice
  /** The app's version, where the app knows one. */
  version: string | null
  /** The web app only: where things in the camera's view get named. Null hides the row. */
  naming: { where: 'server' | 'device', device: boolean, model?: DeviceModel | null } | null
  profile: CaptureProfile
  autoPhotos: boolean
  /** The walk's frame heading with its north (123° magnetic), moved here from the camera (ticket 0007). Null hides the row. */
  frameHeading?: string | null
}

export interface SettingsHandlers {
  captureSetup?(): void
  retry(): void
  changeServer(): void
  /** How to set one up, on a site without a server. */
  setUpServer(): void
  signIn(): void
  signOut(): void
  setPhotos(on: boolean): void
  deletePhotos(): void
  openWaiting(): void
  setSuggestNearest(on: boolean): void
  setLookUp(on: boolean): void
  setTheme(choice: ThemeChoice): void
  setProfile(profile: CaptureProfile): void
  setNaming(where: 'server' | 'device'): void
  /** The AI model that names things on this device: downloads what is missing, or removes it. */
  downloadModel(): void
  removeModel(): void
  help(): void
  privacy(): void
  accountDeletion(): void
  legal(): void
  openTool(tool: DeveloperTool): void
  setAutoPhotos(on: boolean): void
  /** Settings closed, by Back or from code. */
  closed?(): void
}

export type DeveloperTool = 'camera-check' | 'compass-bench' | 'smoke' | 'gimbal'

export interface SettingsPage {
  readonly open: boolean
  /** Draws Settings and the pages open over it from `view`. */
  update(view: SettingsView): void
  close(): void
}

const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark']
const THEME_WORDS: Record<ThemeChoice, string> = {
  system: namingDevice(APPEARANCE_COPY.system),
  light: APPEARANCE_COPY.light,
  dark: APPEARANCE_COPY.dark,
}

/**
 * Marks a control so a redraw can give focus back to its new copy. A switch that is tapped redraws the page and focus
 * stays on the switch.
 */
export function keyed<T extends HTMLElement>(element: T, key: string): T {
  element.setAttribute('data-set', key)
  return element
}

/**
 * Redraws `into` and puts focus back on the control it was on, when there is one with the same key. A choice
 * (./segmented.ts) is keyed as a whole while the focus is on one of its options, which have no key of their own: the
 * focus goes to the new choice's checked option, the one the arrow keys or a tap just chose.
 */
export function redrawKeepingFocus(doc: Document, into: HTMLElement, parts: readonly HTMLElement[]): void {
  const active = doc.activeElement as HTMLElement | null
  const inside = active && into.contains(active) ? active : null
  const key = inside?.getAttribute('data-set') ?? null
  const choice = key ? null : inside?.closest<HTMLElement>('[role="radiogroup"][data-set]') ?? null
  const choiceKey = choice && into.contains(choice) ? choice.getAttribute('data-set') : null
  into.replaceChildren(...parts)
  if (key) into.querySelector<HTMLElement>(`[data-set="${key}"]`)?.focus()
  else if (choiceKey) into.querySelector<HTMLElement>(`[data-set="${choiceKey}"] [role="radio"][aria-checked="true"]`)?.focus()
}

/** The heading of a page: the title in 26 / 32. */
function title(doc: Document, text: string): HTMLElement {
  return h(doc, 'h1', 'fp-t-title fp-set-title', {}, [text])
}

function statusPill(doc: Document, state: ServerState): HTMLElement | null {
  if (state === 'connected') return fpPill(doc, { label: SETTINGS_COPY.connected, kind: 'success', icon: 'circle-check' })
  if (state === 'not-answering') return fpPill(doc, { label: SETTINGS_COPY.notAnswering, kind: 'warning', icon: 'triangle-alert' })
  return null
}

function namingWords(naming: SettingsServer['naming']): string | null {
  if (naming === 'ready') return SETTINGS_COPY.namingReady
  if (naming === 'not-working') return SETTINGS_COPY.namingNotWorking
  return null
}

/** A row's note under its title, in Text: what a warning means. */
function note(doc: Document, text: string): HTMLElement {
  return h(doc, 'span', 'fp-row-note', {}, [text])
}

/** What keeps the server from being used, and the one action for it. Null while nothing does. */
function serverTrouble(server: SettingsServer, handlers: SettingsHandlers) {
  if (server.state === 'not-answering') {
    return { words: notAnsweringText(server.name), label: SETTINGS_COPY.tryAgain, icon: 'rotate-ccw', run: () => handlers.retry() } as const
  }
  if (server.state === 'sign-in') {
    return { words: serverProblemText({ kind: 'sign-in' }, server.name), label: SERVER_PROBLEM_COPY.signIn, icon: 'log-in', run: () => handlers.signIn() } as const
  }
  return null
}

/** The server row: its icon, the name with its state in a pill and whether it names things under them. */
function serverRow(doc: Document, server: SettingsServer, trouble: string | null, onClick: () => void): HTMLElement {
  const pill = statusPill(doc, server.state)
  const naming = server.state === 'connected' ? namingWords(server.naming) : null
  const row = h(doc, 'button', 'fp-row fp-set-server', { type: 'button' }, [
    h(doc, 'span', 'fp-row-lead', {}, [iconEl(doc, 'server')]),
    h(doc, 'span', 'fp-row-main', {}, [
      h(doc, 'span', 'fp-row-head', {}, [h(doc, 'span', 'fp-row-title', {}, [server.name]), pill]),
      trouble ? note(doc, trouble) : null,
      naming ? h(doc, 'span', 'fp-row-meta', {}, [naming]) : null,
    ]),
    h(doc, 'span', 'fp-row-trail', {}, [iconEl(doc, 'chevron-right')]),
  ])
  row.addEventListener('click', onClick)
  return row
}

function memoryRow(doc: Document, memory: Exclude<SettingsMemory, null>, server: string): HTMLElement {
  if (memory !== 'not-reachable') {
    const value = memory === 'connected' ? SETTINGS_COPY.memoryConnected : SETTINGS_COPY.memoryNotConnected
    return fpRow(doc, { title: SETTINGS_COPY.memory, icon: 'layers', trailing: { kind: 'value', text: value } })
  }
  // Warning, not red: nothing is lost, sending to Memory waits until it can. The pill takes the value's place.
  return h(doc, 'div', 'fp-row fp-set-memory', {}, [
    h(doc, 'span', 'fp-row-lead', {}, [iconEl(doc, 'layers')]),
    h(doc, 'span', 'fp-row-main', {}, [
      h(doc, 'span', 'fp-row-head', {}, [
        h(doc, 'span', 'fp-row-title', {}, [SETTINGS_COPY.memory]),
        fpPill(doc, { label: SETTINGS_COPY.memoryNotReachable, kind: 'warning', icon: 'triangle-alert' }),
      ]),
      note(doc, memoryNotReachableText(server)),
    ]),
  ])
}

function photosRow(doc: Document, view: SettingsView, server: string, handlers: SettingsHandlers): HTMLElement {
  const label = h(doc, 'span', 'fp-row-title', {}, [SETTINGS_COPY.photos])
  label.id = 'fp-set-photos-label'
  const toggle = keyed(fpSwitch(doc, { label: SETTINGS_COPY.photos, on: view.photos, onChange: (on) => handlers.setPhotos(on) }), 'photos')
  toggle.removeAttribute('aria-label')
  toggle.setAttribute('aria-labelledby', label.id)
  const line = h(doc, 'span', 'fp-row-meta', { id: 'fp-set-photos-line' }, [photosLine(server)])
  toggle.setAttribute('aria-describedby', line.id)
  return h(doc, 'div', 'fp-row fp-set-photos', {}, [
    h(doc, 'span', 'fp-row-lead', {}, [iconEl(doc, 'images')]),
    h(doc, 'span', 'fp-row-main', {}, [label, line]), toggle,
  ])
}

function switchRow(doc: Document, text: string, line: string, on: boolean, onChange: (on: boolean) => void): HTMLElement {
  const toggle = keyed(fpSwitch(doc, { label: text, on, onChange }), text)
  return h(doc, 'div', 'fp-row no-lead is-top', {}, [
    h(doc, 'span', 'fp-row-main', {}, [h(doc, 'span', 'fp-row-title', {}, [text]), h(doc, 'span', 'fp-row-meta', {}, [line])]),
    toggle,
  ])
}

/** What the AI model on this device is doing, under Where things get named. */
function modelParts(doc: Document, model: DeviceModel, handlers: SettingsHandlers): HTMLElement[] {
  const have = formatBytes(model.have)
  const total = model.total === null ? null : formatBytes(model.total)
  const line = (text: string): HTMLElement => h(doc, 'p', 'fp-t-body fp-set-model', { id: 'fp-set-model' }, [text])
  const action = (label: string, onClick: () => void, icon?: 'download' | 'trash-2'): HTMLElement => (
    keyed(fpButton(doc, { label, kind: 'secondary', ...(icon ? { icon } : {}), block: true, onClick }), 'model')
  )
  const download = (label: string): HTMLElement => action(label, () => handlers.downloadModel(), 'download')
  const mayGo = model.mayGo && model.have > 0 ? [note(doc, NAMING_COPY.mayGo)] : []
  if (model.state === 'downloading') {
    const fill = h(doc, 'i')
    const part = model.total ? Math.min(1, model.have / model.total) : 0
    fill.style.width = `${(part * 100).toFixed(1)}%`
    const bar = h(doc, 'div', 'fp-progress', { role: 'progressbar', 'aria-label': NAMING_COPY.downloading, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(part * 100)) }, [fill])
    return [line(NAMING_COPY.downloading), bar, h(doc, 'p', 'fp-progress-meta', {}, [modelDownloadingLine(have, total)])]
  }
  if (model.state === 'ready') {
    return [line(modelReadyLine(total)), ...mayGo, action(NAMING_COPY.remove, () => handlers.removeModel(), 'trash-2')]
  }
  if (model.state === 'no-room') return [line(modelNoRoomLine(total)), download(NAMING_COPY.tryAgain)]
  if (model.state === 'failed') return [line(MODEL_FAILED_LINE), download(NAMING_COPY.tryAgain)]
  if (model.state === 'partial') return [line(modelPartLine(have, total)), ...mayGo, download(NAMING_COPY.carryOn)]
  return [line(modelAbsentLine(total)), download(NAMING_COPY.download)]
}

/** Opens Settings over Home. */
export function openSettings(doc: Document, initial: SettingsView, handlers: SettingsHandlers): SettingsPage {
  let view = initial
  let stopPolling: (() => void) | undefined
  /** The pages open over Settings, redrawn with it. */
  let children: Array<{ page: PageHandle, draw: (view: SettingsView) => void }> = []
  const heading = title(doc, SETTINGS_COPY.title)
  const content = h(doc, 'div', 'fp-set-rows')
  const page = openPage(doc, {
    heading,
    back: { label: SETTINGS_COPY.back },
    className: 'fp-settings',
    body: [heading, content],
    onClose: () => {
      stopPolling?.()
      for (const open of [...children].reverse()) open.page.close()
      handlers.closed?.()
    },
  })

  /** Opens a page over Settings that redraws as the view changes. */
  const openChild = (label: string, className: string, draw: (body: HTMLElement, view: SettingsView) => HTMLElement[]): void => {
    const childHeading = title(doc, label)
    const body = h(doc, 'div', 'fp-set-rows')
    // The row that opened it. A redraw while the page was open replaces that row, so focus goes to its new copy.
    const opener = doc.activeElement as HTMLElement | null
    const openerKey = opener?.getAttribute('data-set') ?? null
    const openerList = opener?.closest<HTMLElement>('.fp-set-rows') ?? null
    const redraw = (next: SettingsView): void => {
      redrawKeepingFocus(doc, body, draw(body, next))
    }
    const entry: { page: PageHandle, draw: (view: SettingsView) => void } = {
      page: openPage(doc, {
        heading: childHeading,
        back: { label: SETTINGS_COPY.title },
        className: `fp-settings ${className}`,
        body: [childHeading, body],
        onClose: () => {
          children = children.filter((open) => open !== entry)
          if (opener && !opener.isConnected && openerKey && openerList) {
            openerList.querySelector<HTMLElement>(`[data-set="${openerKey}"]`)?.focus()
          }
        },
      }),
      draw: redraw,
    }
    children.push(entry)
    redraw(view)
  }

  const openServer = (): void => {
    const server = view.server
    if (!server) return
    let detailsOpen = false
    openChild(server.name, 'fp-set-server-page', (_body, next) => {
      const s = next.server
      if (!s) return []
      const parts: HTMLElement[] = [h(doc, 'p', 'fp-page-meta fp-set-host', {}, [s.host])]
      const pill = statusPill(doc, s.state)
      if (pill) parts.push(h(doc, 'p', 'fp-set-status', {}, [pill]))
      const trouble = serverTrouble(s, handlers)
      if (trouble) {
        parts.push(h(doc, 'p', 'fp-t-body fp-set-problem', {}, [trouble.words]))
        parts.push(keyed(fpButton(doc, { label: trouble.label, kind: 'secondary', onClick: trouble.run }), 'retry'))
      }
      const facts: HTMLElement[] = []
      if (s.state === 'connected' && s.naming === 'ready') {
        facts.push(h(doc, 'div', 'fp-row is-top', {}, [
          h(doc, 'span', 'fp-row-lead is-ok', {}, [iconEl(doc, 'circle-check')]),
          h(doc, 'span', 'fp-row-main', {}, [h(doc, 'span', 'fp-row-title', {}, [SETTINGS_COPY.namingReady])]),
        ]))
      } else if (s.state === 'connected' && s.naming === 'not-working') {
        facts.push(h(doc, 'div', 'fp-row is-top', {}, [
          h(doc, 'span', 'fp-row-lead is-warn', {}, [iconEl(doc, 'triangle-alert')]),
          h(doc, 'span', 'fp-row-main', {}, [
            h(doc, 'span', 'fp-row-title', {}, [SETTINGS_COPY.namingNotWorking]),
            note(doc, namingNotWorkingText(s.name)),
          ]),
        ]))
      }
      if (s.makes) {
        facts.push(h(doc, 'div', 'fp-row is-top', {}, [
          h(doc, 'span', 'fp-row-lead', {}, [iconEl(doc, 'box')]),
          h(doc, 'p', 'fp-row-main fp-t-body', {}, [s.makes]),
        ]))
      }
      if (facts.length) parts.push(fpList(doc, facts))
      if (s.canChange) {
        const change = fpButton(doc, { label: SERVER_PAGE_COPY.changeServer, kind: 'secondary', block: true, onClick: () => handlers.changeServer() })
        change.classList.add('fp-set-change')
        parts.push(change)
      }
      // The version, model and sign-in wait under Details.
      const details = h(doc, 'button', 'fp-set-details', { type: 'button', 'aria-expanded': String(detailsOpen) }, [
        SERVER_PAGE_COPY.details,
        iconEl(doc, 'chevron-down', 18),
      ])
      const rows: HTMLElement[] = []
      if (s.version) rows.push(fpRow(doc, { title: SERVER_PAGE_COPY.version, trailing: { kind: 'value', text: s.version } }))
      if (s.model) rows.push(fpRow(doc, { title: SERVER_PAGE_COPY.model, trailing: { kind: 'value', text: s.model } }))
      if (s.signIn !== null) {
        rows.push(fpRow(doc, { title: SERVER_PAGE_COPY.signIn, trailing: { kind: 'value', text: s.signIn ? SERVER_PAGE_COPY.on : SERVER_PAGE_COPY.off } }))
      }
      const list = fpList(doc, rows)
      list.classList.add('fp-set-details-list')
      list.hidden = !detailsOpen
      details.addEventListener('click', () => {
        detailsOpen = !detailsOpen
        details.setAttribute('aria-expanded', String(detailsOpen))
        list.hidden = !detailsOpen
      })
      parts.push(details, list)
      return parts
    })
  }

  const phoneAccount = (next: SettingsView): boolean => (
    next.canPair !== false && isCapacitorShell() && !isGuestLink(doc) && !headsetGuidance(doc)
  )

  const manageAccount = () => keyed(fpRow(doc, {
    title: SETTINGS_COPY.accountDeletion, secondary: SETTINGS_COPY.accountDestination, icon: 'external-link',
    onClick: () => handlers.accountDeletion(),
  }), 'manage-account')

  const waitingRow = (next: SettingsView) => keyed(fpRow(doc, {
    title: namingDevice(scansOnPhone(next.waiting)), icon: 'cloud-upload',
    ...(next.server ? { secondary: waitingToSend(next.server.name) } : {}),
    trailing: { kind: 'chevron' }, onClick: () => handlers.openWaiting(),
  }), 'waiting')

  const switchAccount = (): void => {
    const server = apiBase()
    const destination = server ? new URL(server).host : 'Companion Scan'
    const close = (): void => sheet.close()
    const sheet = openSheet(doc, {
      title: 'Switch account',
      className: 'fp-pair-sheet',
      // Scroll the choices with the instructions so only Cancel needs a pinned row.
      body: [h(doc, 'div', 'fp-pair-room', {}, [
        h(doc, 'p', 'fp-pair-line', {}, [
          'On your computer, sign in to ', h(doc, 'strong', '', {}, [destination]),
          ' with the other account. Choose “Sign in another device”.',
        ]),
        h(doc, 'p', 'fp-pair-line', {}, ['Check the account above the QR code. Match the numbers before approving.']),
        ...phonePairChoices(doc, server || undefined, close),
        fpButton(doc, {
          label: SERVER_PAGE_COPY.changeServer, icon: 'server', kind: 'secondary', block: true,
          onClick: () => { close(); handlers.changeServer() },
        }),
      ])],
      actions: [fpButton(doc, { label: 'Cancel', kind: 'text', onClick: close })],
    })
  }

  const openAccount = (): void => {
    openChild(ACCOUNT_COPY.title, 'fp-set-account', (_body, next) => {
      const account = next.account
      const access = [
        h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [ACCOUNT_COPY.access]),
        fpList(doc, [...(next.waiting > 0 ? [waitingRow(next)] : []), manageAccount()]),
      ]
      // A change of server can turn off sign-in while this page is still open.
      if (account.state === 'hidden') return access
      const links: HTMLElement[] = []
      if (!isGuestLink(doc)) {
        const pair = next.server?.signIn ? pairLink(doc) : null
        if (pair) links.push(pair)
        if (account.state === 'signed-out' || phoneAccount(next)) {
          // Pin an existing selection. Pairing never signs out first or silently changes servers.
          if (next.canPair !== false) links.push(...phonePairChoices(doc, apiBase() || undefined))
          if (account.state === 'signed-out' && pair && !isNativeShell()) links.push(enterCodeLink(doc))
        }
      }
      if (account.state === 'signed-in') {
        const found = foundOnAccount(account.server, account.memory)
        const facts = [
          h(doc, 'div', 'fp-row no-lead is-top', {}, [h(doc, 'p', 'fp-row-main fp-t-body', {}, [signedInAs(account.account)])]),
        ]
        if (found) facts.push(h(doc, 'div', 'fp-row no-lead is-top', {}, [h(doc, 'p', 'fp-row-main fp-t-body', {}, [found])]))
        const out = fpButton(doc, { label: ACCOUNT_COPY.signOut, icon: 'log-out', kind: 'secondary', block: true, onClick: () => handlers.signOut() })
        out.classList.add('fp-set-change')
        if (phoneAccount(next)) {
          const host = next.server?.host
          const hint = host ? 'Use a sign-in QR code from ' + host + '. You stay signed in until you approve a switch.'
            : 'Scan a sign-in QR code from your computer to connect to its server.'
          const change = fpButton(doc, { label: 'Switch account', icon: 'circle-user-round', kind: 'secondary', block: true, onClick: switchAccount })
          return [fpList(doc, facts), h(doc, 'p', 'fp-t-secondary fp-pair-hint', {}, [hint]), ...links, change, ...access, out]
        }
        return [fpList(doc, facts), ...links, ...access, out]
      }
      const sign = fpButton(doc, { label: ACCOUNT_COPY.signIn, kind: 'primary', icon: 'log-in', block: true, onClick: () => handlers.signIn() })
      sign.classList.add('fp-set-change')
      return [h(doc, 'p', 'fp-t-body', {}, [ACCOUNT_COPY.signInLine]), sign, ...links, ...access]
    })
  }

  const openLocation = (): void => {
    openChild(SETTINGS_COPY.location, 'fp-set-location', (_body, next) => [fpList(doc, [
      switchRow(doc, LOCATION_COPY.suggest, LOCATION_COPY.suggestLine, next.location.suggestNearest, (on) => handlers.setSuggestNearest(on)),
      ...(next.location.lookup
        ? [switchRow(doc, LOCATION_COPY.lookUp, lookUpLine(next.location.lookup), next.location.lookUp, (on) => handlers.setLookUp(on))]
        : []),
    ])])
  }

  const openAppearance = (): void => {
    openChild(SETTINGS_COPY.appearance, 'fp-set-appearance', (_body, next) => [keyed(fpSegmented(doc, {
      label: APPEARANCE_COPY.label,
      options: THEMES.map((theme) => ({ label: THEME_WORDS[theme] })),
      selected: THEMES.indexOf(next.theme),
      onChange: (index) => handlers.setTheme(THEMES[index] ?? 'system'),
    }), 'theme')])
  }

  const openProfile = (): void => {
    openChild(SETTINGS_COPY.profile, 'fp-set-profile', (_body, next) => [
      note(doc, SETTINGS_COPY.profileHint),
      fpList(doc, (Object.keys(PROFILE_COPY) as CaptureProfile[]).map((profile) => keyed(fpRow(doc, {
        ...PROFILE_COPY[profile],
        trailing: profile === next.profile ? { kind: 'check', text: SETTINGS_COPY.selectedProfile } : undefined,
        onClick: () => handlers.setProfile(profile),
      }), 'profile-' + profile))),
    ])
  }

  const openMode = (): void => {
    openChild('Scan mode', 'fp-set-mode', () => {
      stopPolling?.()
      const hint = note(doc, 'Choosing a mode reopens Scan. Existing local maps stay on this phone.')
      const choices = (['local', 'hybrid', 'server'] as const).map((key: ScanMode) => {
        const active = key === androidMode()
        return keyed(fpRow(doc, {
          title: modeCopy[key].title,
          secondary: modeCopy[key].hint,
          icon: key === 'local' ? 'smartphone' : key === 'hybrid' ? 'cloud-upload' : 'server',
          trailing: active ? { kind: 'check', text: 'Selected' } : undefined,
          onClick: () => {
            if (!saveAndroidMode(key)) hint.textContent = 'Could not save this mode. Check phone storage.'
          },
        }), 'mode-' + key)
      })
      const bridge = localBridge()
      if (!bridge) return [hint, fpList(doc, choices)]
      const status = note(doc, 'Checking optional model…')
      status.setAttribute('role', 'status')
      const button = fpButton(doc, { label: 'Download', kind: 'secondary', onClick: () => {
        button.disabled = true
        void bridge.manage().then(show, unavailable)
      } })
      const unavailable = () => { status.textContent = 'Local naming unavailable'; button.disabled = true }
      const show = (state: { status: string, action: string }) => {
        status.textContent = state.status
        button.textContent = state.action
        button.disabled = false
      }
      button.disabled = true
      void bridge.state().then(show, unavailable)
      const timer = setInterval(() => {
        if (!status.isConnected) { clearInterval(timer); return }
        void bridge.state().then(show, unavailable)
      }, 1200)
      stopPolling = () => clearInterval(timer)
      return [hint, fpList(doc, choices), fpList(doc, [fpRow(doc, {
        title: 'Gemma 4', secondary: 'Suggest names on manual shots in Local and Hybrid. Downloads from Hugging Face, best on Wi-Fi.',
      })]), status, button]
    })
  }

  const openNaming = (): void => {
    openChild(NAMING_COPY.title, 'fp-set-naming', (_body, next) => {
      if (!next.naming) return []
      const server = next.server?.name ?? ''
      return [keyed(fpSegmented(doc, {
        label: NAMING_COPY.title,
        options: [{ label: namingOnServer(server) }, { label: NAMING_COPY.device, unavailable: !next.naming.device }],
        selected: next.naming.where === 'device' ? 1 : 0,
        onChange: (index) => handlers.setNaming(index === 1 ? 'device' : 'server'),
      }), 'naming'), ...(next.naming.model ? modelParts(doc, next.naming.model, handlers) : [])]
    })
  }

  const openOtherDevices = (): void => {
    openChild(SETTINGS_COPY.otherDevices, 'fp-set-devices', () => [fpList(doc, OTHER_DEVICES.map((device) => (
      fpRow(doc, { title: device.name, secondary: device.line })
    )))])
  }

  const openDeveloperTools = (): void => {
    openChild(ABOUT_COPY.developerTools, 'fp-set-tools', (_body, next) => {
      const toolIcons = {
        'camera-check': 'camera', 'compass-bench': 'locate-fixed',
        smoke: 'grid-2x2-check', gimbal: 'rotate-3d',
      } as const
      const tool = (title: string, which: DeveloperTool): HTMLElement => fpRow(doc, {
        title, icon: toolIcons[which], trailing: { kind: 'chevron' }, onClick: () => handlers.openTool(which),
      })
      return [fpList(doc, [
        // scripts/native/build-web.mjs excludes the browser diagnostics.
        ...(!isNativeShell() ? [
          tool(ABOUT_COPY.cameraCheck, 'camera-check'),
          tool(ABOUT_COPY.compassBench, 'compass-bench'),
          tool(ABOUT_COPY.smokePage, 'smoke'),
        ] : []),
        offersGimbalLink(doc) ? tool(ABOUT_COPY.gimbalLink, 'gimbal') : null,
        fpRow(doc, {
          title: ABOUT_COPY.autoPhotos, icon: 'camera',
          trailing: { kind: 'control', element: keyed(fpSwitch(doc, { label: ABOUT_COPY.autoPhotos, on: next.autoPhotos, onChange: (on) => handlers.setAutoPhotos(on) }), 'auto-photos') },
        }),
        next.frameHeading ? fpRow(doc, { title: ABOUT_COPY.frameHeading, secondary: next.frameHeading }) : null,
      ].filter((row): row is HTMLElement => row !== null))]
    })
  }

  const openAbout = (): void => {
    openChild(SETTINGS_COPY.about, 'fp-set-about', (_body, next) => [
      next.version ? h(doc, 'p', 'fp-page-meta fp-set-version', {}, [versionText(next.version)]) : null,
      fpList(doc, [fpRow(doc, { title: ABOUT_COPY.developerTools, icon: 'settings', trailing: { kind: 'chevron' }, onClick: openDeveloperTools })]),
    ].filter((part): part is HTMLElement => part !== null))
  }

  const draw = (): void => {
    const serverName = view.server?.name ?? ''
    const first: HTMLElement[] = []
    const mode = androidMode()
    if (mode) first.push(keyed(fpRow(doc, {
      title: 'Scan mode', icon: 'scan-line', secondary: modeCopy[mode].hint,
      trailing: { kind: 'value', text: modeCopy[mode].title, opens: true }, onClick: openMode,
    }), 'scan-mode'))
    if (mode === 'local') {
      first.push(fpRow(doc, { title: 'Server paused', icon: 'server', secondary: 'Choose Hybrid or Server to connect.' }))
    } else if (view.server) {
      const trouble = serverTrouble(view.server, handlers)
      first.push(keyed(serverRow(doc, view.server, trouble?.words ?? null, openServer), 'server'))
      if (trouble) first.push(keyed(fpRow(doc, { title: trouble.label, icon: trouble.icon, onClick: trouble.run }), 'retry'))
    }
    else if (view.siteWithoutServer) {
      first.push(fpRow(doc, { title: SETTINGS_COPY.siteWithoutServer, secondary: SETTINGS_COPY.siteWithoutServerLine, icon: 'server' }))
      first.push(keyed(fpRow(doc, { title: SETTINGS_COPY.setUpServer, icon: 'settings', onClick: () => handlers.setUpServer() }), 'set-up-server'))
      if (view.waiting > 0) first.push(waitingRow(view))
    }
    else first.push(fpRow(doc, { title: SETTINGS_COPY.noServer, icon: 'server', trailing: { kind: 'chevron' }, onClick: () => handlers.changeServer() }))
    if (mode !== 'local' && handlers.captureSetup) first.push(fpRow(doc, {
      title: 'Check capture setup', secondary: 'Server, account, Place and processing',
      icon: 'grid-2x2-check', trailing: { kind: 'chevron' }, onClick: handlers.captureSetup,
    }))
    if (mode !== 'local' && view.account.state !== 'hidden') {
      const hint = view.account.state === 'signed-in' ? 'Scan QR or switch account' : 'Sign in with QR or code'
      first.push(keyed(fpRow(doc, {
        title: SETTINGS_COPY.account, icon: 'circle-user-round', ...(phoneAccount(view) ? { secondary: hint } : {}),
        trailing: { kind: 'chevron' }, onClick: openAccount,
      }), 'account'))
    }
    if (view.server && view.memory) first.push(memoryRow(doc, view.memory, serverName))
    if (view.server) {
      first.push(photosRow(doc, view, serverName, handlers))
      const remove = fpRow(doc, { title: namingDevice(SETTINGS_COPY.deletePhotos), icon: 'trash-2', onClick: () => handlers.deletePhotos() })
      remove.classList.add('is-danger')
      first.push(remove)
      if (view.waiting > 0) first.push(waitingRow(view))
    }
    const app: HTMLElement[] = [
      fpRow(doc, { title: SETTINGS_COPY.location, icon: 'map-pin', trailing: { kind: 'chevron' }, onClick: openLocation }),
      fpRow(doc, { title: SETTINGS_COPY.appearance, icon: 'moon', trailing: { kind: 'value', text: THEME_WORDS[view.theme], opens: true }, onClick: openAppearance }),
    ]
    // The model that names things on a device comes from the server too (src/inference/model-provisioning.ts).
    if (view.naming && !view.siteWithoutServer) {
      const where = view.naming.where === 'device' ? NAMING_COPY.device : namingOnServer(serverName)
      app.push(fpRow(doc, { title: NAMING_COPY.title, icon: 'aperture', trailing: { kind: 'value', text: where, opens: true }, onClick: openNaming }))
    }
    if (view.server && !view.siteWithoutServer && view.naming?.where !== 'device') {
      app.push(keyed(fpRow(doc, {
        title: SETTINGS_COPY.profile, icon: 'scan-line',
        trailing: { kind: 'value', text: PROFILE_COPY[view.profile].title, opens: true },
        onClick: openProfile,
      }), 'profile'))
    }
    if (diagnostics.available) {
      app.push(switchRow(doc, 'Share error reports',
        'Send error categories, platform and version to Sentry. Never sends scans, photos or conversations.',
        diagnostics.enabled(), on => {
          const changed = diagnostics.change(on)
          draw()
          if (!changed) showToast(doc, { message: 'Could not save this preference on this device.', kind: 'warn' })
        }))
    }
    const support = [
      fpRow(doc, { title: SETTINGS_COPY.help, icon: 'circle-help', trailing: { kind: 'chevron' }, onClick: () => handlers.help() }),
      fpRow(doc, { title: SETTINGS_COPY.privacy, icon: 'shield-check', trailing: { kind: 'chevron' }, onClick: () => handlers.privacy() }),
      // Without a sign-in submenu, keep the Hub destination directly accessible.
      ...(view.account.state === 'hidden' ? [manageAccount()] : []),
      fpRow(doc, { title: SETTINGS_COPY.legal, icon: 'file-text', trailing: { kind: 'chevron' }, onClick: () => handlers.legal() }),
      fpRow(doc, { title: SETTINGS_COPY.otherDevices, icon: 'smartphone', trailing: { kind: 'chevron' }, onClick: openOtherDevices }),
      fpRow(doc, { title: SETTINGS_COPY.about, icon: 'info', trailing: { kind: 'chevron' }, onClick: openAbout }),
    ]
    const group = (rows: HTMLElement[], label: string) => {
      const list = fpList(doc, rows, label)
      list.classList.add('fp-set-group')
      return [h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [label]), list]
    }
    redrawKeepingFocus(doc, content, [
      h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [SETTINGS_COPY.serverHeading]),
      fpList(doc, first),
      ...group(app, SETTINGS_COPY.deviceHeading),
      ...group(support, SETTINGS_COPY.supportHeading),
    ])
  }
  draw()

  return {
    get open() {
      return page.open
    },
    update(next) {
      view = next
      draw()
      for (const open of children) open.draw(next)
    },
    close() {
      page.close()
    },
  }
}
