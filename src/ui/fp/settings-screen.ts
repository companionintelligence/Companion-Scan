/**
 * What Settings' rows read and do (A31; docs/factory/29-footprint-redesign/0005). It draws Settings (./settings.ts)
 * from what is known at once, then again as each read answers.
 *
 * Nothing new is stored on a place or sent to the server (ADR 0001). Settings reads what exists: the server in use and
 * its `GET /health`, `GET /capabilities?versions=0`, `GET /authenticate/status` and `GET /memory/status`
 * (fetchFtueSnapshot, as the overlay's rows read them); the Companion Account (readAccountState and the Portal
 * session); photos for 3D (the scanner's consent and its ledger of sent walks); the scans kept on the phone; and the
 * device's own answers: the geocode answer, the theme, the inference mode, Auto photos and Suggest the nearest place.
 */
import type { CaptureProfile } from '../../inference/prompt.ts'
import { serverHost } from '../../capture/keyframe-consent.ts'
import { browserConsentStorage } from '../../geo/consent.ts'
import { addressLookupHost, saveGeocodeAnswer, savedGeocodeAnswer } from '../../geo/geocode-consent.ts'
import { apiBase, apiUrl, appHasNoServer, isNativeShell } from '../../shared/api-base.ts'
import { MEMORY_KEEPS_COPY } from '../../shared/memory-keep.ts'
import { leavePage, loadPortalSession, portalSession } from '../../shared/portal-session.ts'
import { portalAddress } from '../../shared/portal-device-sign-in.ts'
import { serverAddressLookup, serverStages, type AddressLookup } from '../../shared/server-capabilities.ts'
import { beginShellSignIn, systemBrowser } from '../../shared/shell-sign-in.ts'
import { signInHref } from '../../shared/sign-in-link.ts'
import { signOut } from '../../shared/sign-out.ts'
import { SUGGEST_NEAREST_KEY, THEME_KEY } from '../../shared/storage-keys.ts'
import { readAccountState } from '../account-chip.ts'
import { fetchFtueSnapshot, SIGNED_OUT, siteHasNoServer, type FtueSnapshot } from '../ftue-status.ts'
import { settingsPhotos } from '../keyframe-consent-ui.ts'
import { ACCOUNT_MANAGEMENT_URL, openLegalNotices, PRIVACY_POLICY_URL } from '../legal-notices.ts'
import { openSignOutResult } from '../portal-sign-in-dialog.ts'
import { offersGimbalLink } from '../platform-advice.ts'
import { checkServer } from '../server-setting.ts'
import { readThemeChoice, saveThemeChoice, type ThemeChoice } from '../theme.ts'
import { confirmSheet } from './confirm.ts'
import type { DeviceModelSource } from './device-model.ts'
import { otherSignIns, type OtherSignIns } from '../scan-pair.ts'
import { PHONE_PAIRED_EVENT } from '../scan-pair-dialog.ts'
import { connectedText, openAddressSheet } from './first-run.ts'
import { openSettings, type DeveloperTool, type SettingsAccount, type SettingsMemory, type SettingsPage, type SettingsServer, type SettingsView } from './settings.ts'
import { namingDevice } from './device-word.ts'
import { DELETE_PHOTOS_COPY, deletePhotosBody, makesText } from './settings-copy.ts'
import { openServerSignInSheet, openSignInPage, serverName, type FoundServer } from './sign-in-page.ts'
import { showToast } from './toast.ts'

type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function deviceStorage(): KeyStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** Settings > Location > Suggest the nearest place: off unless the person turned it on. */
export function readSuggestNearest(storage: Pick<Storage, 'getItem'> | null = deviceStorage()): boolean {
  try {
    return storage?.getItem(SUGGEST_NEAREST_KEY) === '1'
  } catch {
    return false
  }
}

export function saveSuggestNearest(on: boolean, storage: KeyStorage | null = deviceStorage()): void {
  try {
    if (on) storage?.setItem(SUGGEST_NEAREST_KEY, '1')
    else storage?.removeItem(SUGGEST_NEAREST_KEY)
  } catch {
    // A refused write keeps the switch where it was on the next read.
  }
}

/** What Companion Memory's row says, from `GET /memory/status`. No answer, or one that wants a sign-in first, hides it. */
export function memoryState(memory: FtueSnapshot['memory']): SettingsMemory {
  if (memory === null || memory === SIGNED_OUT) return null
  if (!memory.enabled) return 'not-connected'
  return memory.reachable === false ? 'not-reachable' : 'connected'
}

/** Whether the server names things, from `GET /health`'s engine: nothing while the model loads (0005's open question). */
export function namingState(engine: FtueSnapshot['engine']): SettingsServer['naming'] {
  if (engine?.engineLoadState === 'ready') return 'ready'
  if (engine?.engineLoadState === 'failed') return 'not-working'
  return null
}

/** The app's version where the app knows it: the phone apps' and the desktop app's. The web app has none. */
export async function appVersion(): Promise<string | null> {
  const scope = globalThis as {
    Capacitor?: { Plugins?: { App?: { getInfo?: () => Promise<{ version?: unknown }> } } }
    __TAURI__?: { app?: { getVersion?: () => Promise<unknown> } }
  }
  try {
    const native = await scope.Capacitor?.Plugins?.App?.getInfo?.()
    if (typeof native?.version === 'string' && native.version) return native.version
    const desktop = await scope.__TAURI__?.app?.getVersion?.()
    if (typeof desktop === 'string' && desktop) return desktop
  } catch {
    // No version to show.
  }
  return null
}

export interface SettingsScreenOptions {
  captureSetup?(): void
  doc?: Document
  fetchFn?: typeof fetch
  /** How many scans this phone keeps and hasn't sent. */
  waiting(): Promise<number>
  /** The list of those scans. */
  openWaiting(): void
  /** Deletes the ones of these walks: Delete photos this phone sent takes the scans made from them. Resolves how many. */
  dropScans?(sessionIds: readonly string[]): Promise<number>
  /** Help and tips: today's overlay. */
  help(): void
  /** The server or the sign-in changed: Home and the account controls read again. */
  changed(): void
  /** The web app only: where things in the camera's view get named. */
  naming: {
    where(): 'server' | 'device'
    device: boolean
    set(where: 'server' | 'device'): void
    /** The AI model this browser names things with. Null where it can't. */
    model: DeviceModelSource | null
  } | null
  profile: { get(): CaptureProfile, set(value: CaptureProfile): void }
  autoPhotos: { on(): boolean, set(on: boolean): void }
  /** This walk's frame heading with its north (123° magnetic), or null: a row in Developer tools. */
  frameHeading?(): string | null
  /** Settings closed. */
  closed?(): void
}

/** The origin of the server in use, or null with none set. */
function serverOrigin(): string | null {
  if (appHasNoServer()) return null
  try {
    return new URL(apiUrl('/'), globalThis.location?.href).origin
  } catch {
    return null
  }
}

function openExternal(doc: Document, url: string): void {
  const opener = isNativeShell() ? systemBrowser() : null
  const openTab = () => doc.defaultView?.open(url, '_blank', 'noopener,noreferrer')
  if (opener) void opener(url).catch(openTab)
  else openTab()
}

/**
 * The two ways a phone gets a server: signing in with the account (A02) and typing its address (A03). Settings opens both.
 * `changed` runs once a server is this device's: the sheet or page it came from has gone and the toast has said so.
 * `noQr` is SignInPageOptions's.
 */
function serverSignIn(doc: Document, changed: () => void, noQr = false): { signInWithAccount(): void, changeServer(): void } {
  const connected = async (server: FoundServer, above?: { close(): void }): Promise<void> => {
    above?.close()
    showToast(doc, { message: connectedText(server.name), kind: 'ok' })
    changed()
  }
  const signInWithAccount = (): void => {
    const opened = openSignInPage({
      doc,
      onConnected: (server) => connected(server, opened),
      onTypeAddress: () => changeServer(),
      onNoServer: () => openExternal(doc, portalAddress()),
      noQr,
    })
  }
  const changeServer = (): void => {
    openAddressSheet({ doc, onConnected: connected, onCompanion: signInWithAccount })
  }
  return { signInWithAccount, changeServer }
}

/**
 * Sign in again at the server in use (A33b, Home's card). An app asks which sign-in first, as a typed server that wants one
 * does (A02b). A browser goes to its server's own sign-in, which comes back here. `redirected` is ServerSignInOptions's:
 * what redirects a browser is in front of that sign-in too, and shows its own once the page loads again. `others` is
 * otherSignIns() where the caller has asked it. Otherwise the server is asked first, and not for long, so that a choice
 * which can't work there doesn't show.
 */
export function signInAgain(doc: Document, changed: () => void, redirected = false, others?: Promise<OtherSignIns>): void {
  const origin = apiBase()
  if (!isNativeShell() || !origin) {
    if (redirected) doc.defaultView?.location.reload()
    else doc.defaultView?.location.assign(apiUrl(signInHref()))
    return
  }
  const open = (works?: OtherSignIns): void => {
    // While the server was asked, the person may have changed it or pressed again.
    if (origin !== apiBase() || doc.body.querySelector('.fp-server-sign-in')) return
    openServerSignInSheet({
      doc,
      server: { origin, name: serverName(origin) },
      redirected,
      others: works,
      onCompanion: () => serverSignIn(doc, changed, redirected || works?.pair === false).signInWithAccount(),
      // The sign-in opens in the phone's browser and its return is finished by the page (initShellSignIn).
      onServer: () => {
        void beginShellSignIn().catch(() => showToast(doc, {
          message: 'Could not open sign-in. Try again or use a sign-in code.', kind: 'err',
        }))
      },
    })
  }
  if (redirected) open()
  else void (others ?? otherSignIns(origin, 3000)).then(open)
}

const TOOL_PATHS: Record<Exclude<DeveloperTool, 'gimbal'>, string> = {
  'camera-check': '/camera-check.html',
  'compass-bench': '/compass-bench.html',
  smoke: '/smoke.html',
}
const GIMBAL_URL = 'http://localhost:8787/'

/** Opens Settings over Home and keeps it in step with what it reads. */
export function openSettingsScreen(options: SettingsScreenOptions): SettingsPage {
  const doc = options.doc ?? document
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args))

  const serverNow = (state: SettingsServer['state'] = 'checking'): SettingsServer | null => {
    const origin = serverOrigin()
    if (!origin) return null
    return {
      name: serverName(origin),
      host: serverHost(origin),
      state,
      naming: null,
      makes: null,
      version: null,
      model: null,
      signIn: null,
      canChange: isNativeShell(),
    }
  }

  /** The server's address lookup, once its report has been read: none until then, so the switch is not drawn. */
  let addressLookup: AddressLookup | null = null
  /** The Location rows: the device's answers, the address one for the route the server's lookup takes. */
  const locationNow = (): SettingsView['location'] => ({
    suggestNearest: readSuggestNearest(),
    lookUp: addressLookup !== null && savedGeocodeAnswer(browserConsentStorage(), addressLookupHost(addressLookup)) === true,
    lookup: addressLookup,
  })

  const namingNow = (): SettingsView['naming'] => {
    const naming = options.naming
    return naming ? { where: naming.where(), device: naming.device, model: naming.model?.now ?? null } : null
  }

  // What is known without asking anyone.
  let view: SettingsView = {
    server: serverNow(),
    account: { state: 'hidden' },
    memory: null,
    photos: settingsPhotos().granted,
    waiting: 0,
    location: locationNow(),
    theme: readThemeChoice(safeRead(THEME_KEY)),
    version: null,
    naming: namingNow(),
    profile: options.profile.get(),
    autoPhotos: options.autoPhotos.on(),
    frameHeading: options.frameHeading?.() ?? null,
  }

  const show = (next: Partial<SettingsView>): void => {
    view = { ...view, ...next }
    if (page.open) page.update(view)
  }

  /** The device's own answers, read again after a change. */
  const local = (): Partial<SettingsView> => ({
    photos: settingsPhotos().granted,
    location: locationNow(),
    theme: readThemeChoice(safeRead(THEME_KEY)),
    naming: namingNow(),
    profile: options.profile.get(),
    autoPhotos: options.autoPhotos.on(),
    frameHeading: options.frameHeading?.() ?? null,
  })

  let reads = 0
  let others: Promise<OtherSignIns> | undefined
  /** Reads the server, the account and the waiting scans. Each is drawn as it answers. A later read wins. */
  const read = (): void => {
    const round = ++reads
    const current = (): boolean => round === reads && page.open
    const origin = serverOrigin()
    show({ ...local(), server: view.siteWithoutServer ? null : serverNow(), memory: null })
    void options.waiting().then((waiting) => { if (current()) show({ waiting }) }).catch(() => undefined)
    void appVersion().then((version) => { if (current()) show({ version }) })
    // Drawn together, so a choice that can't work here never shows first.
    others = otherSignIns()
    void Promise.all([readAccount(), others]).then(([account, { pair }]) => { if (current()) show({ account, canPair: pair }) })
    if (!origin) return
    void (async () => {
      const [answer, snapshot, stages, lookup] = await Promise.all([
        checkServer(origin, fetchFn),
        fetchFtueSnapshot(fetchFn),
        serverStages(origin, fetchFn),
        serverAddressLookup(origin, fetchFn),
      ])
      const siteWithoutServer = answer !== 'ok' && await siteHasNoServer(fetchFn)
      if (!current()) return
      addressLookup = lookup
      if (siteWithoutServer) {
        show({ server: null, siteWithoutServer, location: locationNow() })
        return
      }
      const base = serverNow(answer === 'ok' ? 'connected' : answer === 'redirected' ? 'sign-in' : 'not-answering')
      if (!base) return
      show({
        siteWithoutServer,
        server: {
          ...base,
          naming: namingState(snapshot.engine),
          makes: stages ? makesText(stages, base.name) : null,
          version: snapshot.engine?.version ?? null,
          model: snapshot.engine?.model ?? null,
          signIn: snapshot.signIn ? snapshot.signIn.enabled : null,
        },
        memory: answer === 'ok' ? memoryState(snapshot.memory) : null,
        location: locationNow(),
      })
    })()
  }

  const readAccount = async (): Promise<SettingsAccount> => {
    const state = await readAccountState(fetchFn)
    if (state.state === 'hidden') return { state: 'hidden' }
    if (state.state === 'signed-out') return { state: 'signed-out' }
    await loadPortalSession()
    const session = portalSession()
    const found = state.state === 'no-server' ? null : session?.scanName ?? (session?.scan ? serverName(session.scan) : null)
    return { state: 'signed-in', account: state.account, server: found, memory: !!session?.memoryName }
  }

  const { signInWithAccount, changeServer } = serverSignIn(doc, () => {
    options.changed()
    read()
  })

  const paired = (): void => {
    if (!page.open) return
    options.changed()
    read()
    showToast(doc, {
      message: 'Signed in. Ready to scan.', kind: 'ok',
      action: { label: 'Home', run: () => page.close() },
    })
  }

  const page = openSettings(doc, view, {
    retry: read,
    captureSetup: options.captureSetup ? () => { page.close(); options.captureSetup?.() } : undefined,
    changeServer,
    setUpServer: () => openExternal(doc, portalAddress()),
    signIn: () => {
      // An app with no server signs in at the Portal with a code (A02), which finds one.
      if (isNativeShell() && !apiBase()) signInWithAccount()
      else signInAgain(doc, () => { options.changed(); read() }, view.server?.state === 'sign-in', others)
    },
    signOut: () => {
      void (async () => {
        const result = await signOut()
        openSignOutResult(result, doc)
        options.changed()
        read()
      })()
    },
    setPhotos: (on) => {
      void settingsPhotos().set(on).then(() => show(local()))
    },
    deletePhotos: () => {
      void (async () => {
        const walks = settingsPhotos().walks
        if (walks > 0) {
          const yes = await confirmSheet(doc, {
            title: namingDevice(DELETE_PHOTOS_COPY.title),
            body: `${namingDevice(deletePhotosBody(walks, view.server?.name ?? ''))} ${MEMORY_KEEPS_COPY}`,
            action: DELETE_PHOTOS_COPY.action,
            keep: DELETE_PHOTOS_COPY.keep,
          })
          if (!yes) return
        }
        // With none remembered, the toast says what isn't on this phone's list, as the panel's button does.
        const said = await settingsPhotos().deleteSent(options.dropScans)
        if (said) showToast(doc, { message: said })
        // The scans went with their photos, so Home reads its rooms again.
        options.changed()
        // The Server row says why nothing was, with the button that helps.
        read()
      })()
    },
    openWaiting: () => options.openWaiting(),
    setSuggestNearest: (on) => {
      saveSuggestNearest(on)
      show(local())
    },
    setLookUp: (on) => {
      // The switch is drawn only for a server with a lookup, so there is a route to answer for.
      if (addressLookup) saveGeocodeAnswer(browserConsentStorage(), addressLookupHost(addressLookup), on)
      show(local())
    },
    setTheme: (choice: ThemeChoice) => {
      saveThemeChoice(choice)
      show(local())
    },
    setProfile: (profile) => {
      options.profile.set(profile)
      show(local())
    },
    setNaming: (where) => {
      options.naming?.set(where)
      show(local())
    },
    downloadModel: () => { void options.naming?.model?.download() },
    removeModel: () => { void options.naming?.model?.remove() },
    help: () => {
      page.close()
      options.help()
    },
    privacy: () => openExternal(doc, PRIVACY_POLICY_URL),
    accountDeletion: () => openExternal(doc, ACCOUNT_MANAGEMENT_URL),
    legal: () => { openLegalNotices() },
    openTool: (tool) => {
      if (tool === 'gimbal') {
        if (offersGimbalLink(doc)) doc.defaultView?.open(GIMBAL_URL, '_blank', 'noopener,noreferrer')
      } else leavePage(() => doc.defaultView?.location.assign(TOOL_PATHS[tool]))
    },
    setAutoPhotos: (on) => {
      options.autoPhotos.set(on)
      show(local())
    },
    closed: () => {
      doc.removeEventListener?.(PHONE_PAIRED_EVENT, paired)
      stopModel?.()
      options.closed?.()
    },
  })
  doc.addEventListener?.(PHONE_PAIRED_EVENT, paired)
  // The model's download goes on with Settings shut. Opened again, it is drawn where it has got to.
  const model = options.naming?.device ? options.naming.model : null
  const stopModel = model?.onChange(() => show(local()))
  void model?.read()
  read()
  return page
}

function safeRead(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}
