import { fetchPlaceList } from '../../project/frame-sync.ts'
import { canEditPlace, UNASSIGNED_PLACE_ID } from '../../project/place-list.ts'
import {
  checkCaptureSetup, parseRoomReply, requestRoom, roomDestination, roomDigits, RoomError, roomOrigin, roomProblem,
  type CaptureSetup, type RoomAction, type RoomInvite, type SharedRoom,
} from '../../project/shared-room.ts'
import { isNativeShell, SCAN_SERVER_CHANGE_EVENT } from '../../shared/api-base.ts'
import { CAPTURE_RETURN_KEY } from '../../shared/storage-keys.ts'
import { systemBrowser } from '../../shared/shell-sign-in.ts'
import type { Project } from '../../world/types.ts'
import { accountAfter } from '../account-chip.ts'
import { phonePairChoices } from '../pair-entry.ts'
import { otherSignIns, type OtherSignIns } from '../scan-pair.ts'
import { checkServer } from '../server-setting.ts'
import { fpButton, type ButtonKind } from './button.ts'
import { h, uid } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { serverProblemText } from './problem-copy.ts'
import { openSheet } from './sheet.ts'
import { serverName } from './sign-in-page.ts'

type Mode = 'setup' | 'room'
interface RoomControls {
  current(): Project | null
  choose(): void
  canWalk(): boolean
  scan(place: Project, room: SharedRoom, photos: boolean): void
  connect(): void
  /** What signInAgain asks to know (./settings-screen.ts). */
  signIn(redirected: boolean, others?: Promise<OtherSignIns>): void
}

/** No credentials, codes or destination are carried through a sign-in. Refresh them from the active account. */
export function rememberCaptureReturn(mode: Mode, origin: string, storage: Pick<Storage, 'setItem'>): void {
  storage.setItem(CAPTURE_RETURN_KEY, JSON.stringify({ mode, origin, until: Date.now() + 600_000 }))
}

export function takeCaptureReturn(origin: string | null, storage: Pick<Storage, 'getItem' | 'removeItem'>): Mode | null {
  const saved = storage.getItem(CAPTURE_RETURN_KEY)
  storage.removeItem(CAPTURE_RETURN_KEY)
  if (!saved || !origin) return null
  try {
    const r = JSON.parse(saved)
    return r?.origin === origin && (r.mode === 'setup' || r.mode === 'room') && Number.isFinite(r.until) &&
      Date.now() < r.until && r.until <= Date.now() + 600_000 ? r.mode : null
  } catch { return null }
}

function poolText(value: boolean | null): string {
  return value === null ? 'Not reported' : value ? 'Pool enabled' : 'Pool off'
}

export function openSharedRoom(doc: Document, mode: Mode, controls: RoomControls) {
  const panel = h(doc, 'div', 'fp-pair-room')
  const status = h(doc, 'p', 'fp-pair-status', { role: 'status', 'aria-live': 'polite' })
  const abort = new AbortController()
  const origin = roomOrigin()
  let others: Promise<OtherSignIns> | undefined
  let canPair = true
  let clock: ReturnType<typeof setInterval> | undefined
  let request = false
  let round = 0
  const sheet = openSheet(doc, {
    title: mode === 'setup' ? 'Check capture setup' : 'Shared room',
    body: [panel, status], className: 'fp-pair-sheet',
    onClose: () => {
      abort.abort()
      stopClock()
      panel.replaceChildren()
      doc.defaultView?.removeEventListener(SCAN_SERVER_CHANGE_EVENT, changed)
    },
  })
  function stopClock() {
    if (clock !== undefined) clearInterval(clock)
    clock = undefined
  }
  function changed() { sheet.close() }
  doc.defaultView?.addEventListener(SCAN_SERVER_CHANGE_EVENT, changed)
  const here = () => !abort.signal.aborted && roomOrigin() === origin
  function show(...nodes: HTMLElement[]) {
    stopClock()
    status.textContent = ''
    panel.replaceChildren(...nodes)
    panel.parentElement?.scrollTo?.(0, 0)
  }
  const line = (copy: string) => h(doc, 'p', 'fp-pair-line', {}, [copy])
  const heading = (copy: string) => h(doc, 'h3', 'fp-t-heading', {}, [copy])
  const button = (label: string, fn: () => void, kind: ButtonKind = 'secondary') =>
    fpButton(doc, { label, kind, block: true, onClick: () => { if (!request && here()) fn() } })
  const done = (action: () => void) => { sheet.close(); action() }
  const details = (pairs: [string, string][]) => h(doc, 'dl', 'fp-pair-facts', {}, pairs.map(([label, value]) =>
    h(doc, 'div', '', {}, [h(doc, 'dt', '', {}, [label]), h(doc, 'dd', '', {}, [value])])))
  const retry = () => button('Check again', () => { void load() })
  const change = () => button('Choose Place', () => done(controls.choose), 'text')
  const back = () => button('Back to room setup', () => { void load() }, 'text')
  const connect = () => button('Connect a server', () => done(controls.connect), 'primary')
  const leaveToSignIn = () => {
    if (origin) {
      try { rememberCaptureReturn(mode, origin, doc.defaultView!.sessionStorage) } catch { /* Private browsing can disable storage. */ }
    }
    sheet.close()
  }
  const signIn = (redirected = false) =>
    button('Sign in', () => { leaveToSignIn(); controls.signIn(redirected, others) }, 'primary')
  function needsLogin() {
    show(heading('Sign in to share a room'), line(origin ?? 'Choose a Scan server.'),
      line('Sign in to the same account on both devices. A room code is separate from a sign-in code.'),
      signIn(), ...(canPair ? phonePairChoices(doc, origin ?? undefined, leaveToSignIn) : []), retry())
  }
  function fail(error: unknown) {
    if (!here()) return
    if (error instanceof RoomError && error.reason === 'sign-in') return needsLogin()
    const message = error instanceof RoomError ? error.message : roomProblem.offline
    status.textContent = message
    status.scrollIntoView?.({ block: 'nearest' })
  }
  const instructions = () => h(doc, 'ol', 'fp-pair-steps', {}, [
    'Mark a floor corner, then a spot about 2 m away. Use the same spots in order on both devices.',
    'Scan the floor, walls and ceiling. Move slowly.',
    'At Finish, check for “Sync point ready” and save on each device.',
  ].map(copy => h(doc, 'li', '', {}, [copy])))
  function ready(room: SharedRoom | RoomInvite, place: Project, setup: CaptureSetup) {
    const invite = 'code' in room ? room : null
    const tile = h(doc, 'div', 'fp-room-ticket')
    const timer = h(doc, 'p', 'fp-pair-line')
    const start = (photos: boolean) => done(() => controls.scan(place, parseRoomReply(room), photos))
    const note = setup.directionReceipt ? [] : [line('This server cannot confirm a saved sync point. Check both walks in the editor.')]
    const live = controls.canWalk()
    show(heading([room.projectName, room.areaName ?? room.sessionLabel].join(' · ')), line(setup.origin), tile,
      ...note, line('This server receives tags, tracking and room geometry. Photos require your permission.'),
      ...(live ? [button('Scan this room', () => start(false), 'primary'), instructions()] : []),
      button(live ? 'Use photos instead' : 'Choose photos', () => start(true), live ? 'secondary' : 'primary'),
      line('Photos alone cannot set a measured floor direction.'), back())
    if (!invite) {
      tile.append(heading('Room joined'), line('Use the floor spots chosen on the first device.'))
      return
    }
    const digits = h(doc, 'p', 'fp-room-code', { dir: 'ltr', 'aria-label': invite.code.split('').join(' ') },
      [invite.code.slice(0, 4) + ' ' + invite.code.slice(4)])
    tile.append(line('Enter in Join room on your other device.'), digits, timer)
    const tick = () => {
      const left = Math.ceil((Date.parse(invite.expiresAt) - Date.now()) / 1000)
      if (left <= 0) {
        stopClock()
        tile.replaceChildren(line('The code expired. Devices that already joined can keep scanning.'), back())
        return
      }
      timer.textContent = 'One use · Expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
    }
    clock = setInterval(tick, 1000)
    tick()
  }
  // A successful join consumes its code. If loading the Place fails, retry
  // that read alone. Replaying the POST would reject a legitimate device.
  async function openDestination(room: SharedRoom | RoomInvite, setup: CaptureSetup) {
    const listed = await fetchPlaceList()
    if (!here()) return
    if (!listed.ok) {
      if (listed.failure?.status === 401) return needsLogin()
      show(heading('Room confirmed'), line('Could not load your Place. Reconnect and try again.'),
        button('Load room again', () => {
          request = true
          status.textContent = 'Loading your Place…'
          void openDestination(room, setup).catch(fail).finally(() => { request = false })
        }, 'primary'), back())
      return
    }
    ready(room, roomDestination(room, listed.places), setup)
  }
  async function submit(action: RoomAction, setup: CaptureSetup) {
    if (!here() || request) return
    request = true
    panel.setAttribute('aria-busy', 'true')
    status.textContent = action.kind === 'join' ? 'Checking the room code…' : 'Creating a room code…'
    try {
      const room = await requestRoom(action, setup.origin, abort.signal)
      // An invitation can outlive a rename or a change of permission. Require a fresh server-side Place.
      if (here()) await openDestination(room, setup)
    } catch (error) { fail(error) }
    finally { request = false; panel.removeAttribute('aria-busy') }
  }
  function join(setup: CaptureSetup) {
    const code = fpField(doc, { label: 'Room code', placeholder: '0000 0000', autocomplete: 'off', help: 'Find the eight digits under Start room on the first device.' })
    code.input.inputMode = 'numeric'
    code.input.maxLength = 9
    const confirm = () => {
      const digits = roomDigits(code.input.value)
      setFieldError(doc, code, digits ? null : roomProblem.invalid)
      if (!digits) return
      void submit({ kind: 'join', code: digits }, setup)
    }
    code.input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); confirm() } })
    show(heading('Join room'), line(setup.origin), code.element, button('Join room', confirm, 'primary'), back())
    code.input.focus()
  }
  function create(place: Project, setup: CaptureSetup) {
    const areas = (place.areas ?? []).filter(area => area.kind !== 'site')
    const id = uid('shared-room')
    const picker = h(doc, 'select', 'fp-input-el', { id }, [
      h(doc, 'option', '', { value: '' }, ['Choose the room at Save']),
      ...areas.map(area => h(doc, 'option', '', { value: area.areaId }, [area.name])),
    ])
    const label = fpField(doc, { label: 'Room name', placeholder: 'Kitchen', autocomplete: 'off', help: 'Use this name on both devices when saving.' })
    label.input.maxLength = 64
    picker.addEventListener('change', () => { label.element.hidden = !!picker.value })
    const make = () => {
      const name = label.input.value.trim()
      if (!picker.value && !name) return setFieldError(doc, label, 'Give this walk a short room name.')
      void submit({ kind: 'start', projectId: place.projectId, areaId: picker.value || null,
        sessionLabel: areas.find(a => a.areaId === picker.value)?.name ?? name }, setup)
    }
    show(heading('Start room'), line(place.name), ...(areas.length ? [
      h(doc, 'div', 'fp-field', {}, [h(doc, 'label', 'fp-field-label', { for: id }, ['Room']), h(doc, 'div', 'fp-input', {}, [picker])]),
    ] : []), label.element, button('Get room code', make, 'primary'), back())
  }
  async function load() {
    const generation = ++round
    if (!origin) return show(heading('Choose a server'), line('Both devices need the same Scan server and account.'), connect(), ...phonePairChoices(doc, undefined, () => sheet.close()))
    show(line(origin))
    status.textContent = 'Checking your server and account…'
    try {
      others = otherSignIns()
      const [setup, check, works] = await Promise.all([checkCaptureSetup(origin, abort.signal), checkServer(origin, fetch, abort.signal), others])
      const identity = setup.identity
      const account = await accountAfter(identity)
      if (!here() || generation !== round) return
      canPair = works.pair
      const named = controls.current()
      const signed = typeof identity === 'object' && identity !== null
      const who = identity === null ? 'Not verified' : account.state === 'signed-in' ? account.account ?? 'Signed in' : identity === 'off' ? 'Sign-in off' : 'Signed out'
      const first: [string, string][] = [['Server', origin], ['Account', who], ['Place', signed ? named?.name ?? 'Choose a Place' : 'Not verified']]
      const rows: [string, string][] = [
        ...first, ['Room codes', setup.rooms ? 'Available' : 'Unavailable'],
        ['Sync point receipt', setup.directionReceipt ? 'Supported' : 'Unavailable'],
        ['Walk receipt', setup.receipt ? 'Available' : 'Unavailable'],
        ['Object recognition', poolText(setup.recognitionPool)], ['Reconstruction', poolText(setup.solvePool)],
        ['Photo retention', setup.retentionDays === null ? setup.keepUntilDeleted ? 'Until deletion' : 'Not reported' : setup.retentionDays + ' days'],
      ]
      if (signed && named) rows.splice(3, 0, ['Place access', canEditPlace(named) ? 'Can edit' : 'View only'])
      const summary = details(mode === 'setup' ? rows : first)
      const consoleUrl = setup.console
      const consoleButton = consoleUrl ? [button('Open capture console', () => {
        const browser = isNativeShell() ? systemBrowser() : null
        if (browser) void browser(consoleUrl).catch(fail)
        else doc.defaultView?.open(consoleUrl, '_blank', 'noopener,noreferrer')
      }, 'text')] : []
      if (!setup.online && check === 'redirected') return show(summary, line(serverProblemText({ kind: 'sign-in' }, serverName(origin))), signIn(true), retry())
      if (!setup.online) return show(summary, line(roomProblem.offline), retry(), ...(isNativeShell() ? [connect()] : []))
      if (!signed) return show(summary, line(identity === 'off' ? 'Shared rooms need a server with sign-in enabled.' : roomProblem['sign-in']),
        ...(identity === 'off' ? [] : [button('Sign in to share a room', needsLogin, 'primary')]), retry())
      if (!setup.rooms) return show(summary, line(setup.protocol ? 'Room access could not be confirmed for this account.' : roomProblem.unsupported), retry(), ...consoleButton)
      const canStart = !!named && named.projectId !== UNASSIGNED_PLACE_ID && canEditPlace(named)
      show(summary, line('Use the same account on both devices. Each code works once for 10 minutes.'),
        canStart ? button('Start room', () => create(named, setup), 'primary') : button('Choose a Place to start', () => done(controls.choose), 'primary'),
        button('Join room', () => join(setup)), ...(canStart ? [change()] : []), ...consoleButton)
    } catch (error) { fail(error); panel.append(retry()) }
  }
  void load()
  return sheet
}
