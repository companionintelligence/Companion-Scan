/**
 * Share Home (A29, wave 29's 0015): a link by role, another phone that scans into the place, an assistant that answers
 * questions about it (A30, ./ask-ai.ts), Companion Memory and the files.
 *
 * The sheet stands alone. Home, the Room page (index.html) and the 3D view (viewer.html) hand it the place, the room it
 * was opened from and a way to ask the server, and it reads the rest itself: the links by role, the place's world and
 * whether Memory is set up. Someone who can't change the place gets Download alone, because the server gives links, keys
 * and jobs to editors. Ticket: docs/factory/29-footprint-redesign/0015-share-and-ask-an-ai.md.
 */
import {
  downloadFiles, helperLink, jobWatcher, linkMember, linkToken, modelLeftOut, placeWorld, queueFullWaitMs, roleLink,
  type DownloadFile, type JobWatch, type PlaceShare,
} from '../../project/share-model.ts'
import { isNativeShell } from '../../shared/api-base.ts'
import type { WorldJob, WorldJobType, WorldProject } from '../../world/types.ts'
import { loginAsks } from '../server-setting.ts'
import { openAskPage } from './ask-ai.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { fpCode } from './code-plate.ts'
import { confirmSheet } from './confirm.ts'
import { copyAndSay } from './copy.ts'
import { h } from './dom.ts'
import { downloadFile } from './download-file.ts'
import { signInCard } from './failure-text.ts'
import { fpCaution, fpErrorCard } from './notices.ts'
import {
  memoryAddress, MEMORY_KEEP_COPY, memoryKeepLine, memoryNotChanged, memoryOn, memoryQuestion, readMemoryKeep, setMemoryKeep, type MemoryKeepState,
} from './memory-keep.ts'
import type { PageHandle } from './page.ts'
import { fpList, fpRow } from './row.ts'
import { fpSegmented } from './segmented.ts'
import {
  cantReach,
  fileFailed,
  askTitle,
  helperTitle,
  letAnotherPhone,
  LINK_ROLES,
  linkReach,
  memoryFailed,
  memoryLine,
  memoryNotConnected,
  memorySentWithoutModels,
  openInstallLine,
  roleLine,
  SHARE_COPY,
  shareTitle,
  turnedOff,
  turnOffLinkBody,
  turnOffLinkTitle,
  type LinkRole,
} from './share-copy.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import { fpSwitch, setSwitchBusy } from './switch.ts'
import { showToast } from './toast.ts'

export interface ShareHost {
  projectId: string
  /** The world the scans are filed in, for those in no place. */
  world?: string
  placeName: string
  /** The server's short name (beta-red). */
  serverName: string
  /** The server's own address, for where no link names it. */
  serverUrl: string
  /** The lead scan of the room Share was opened from, or null from the place. */
  scanId: string | null
  /** What the page knows: false for someone who can look and not change. The server's answer to the links settles it. */
  canEdit: boolean
  /** The world token the page was opened with, or ''. Only `/worlds/...` downloads are given it. */
  token: string
  /** One request with the page's own credential, never queued. Null when it couldn't be sent. */
  request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response | null>
  /** Signs an app in again where a login in front of the server asks for it (`loginAsks`). */
  signIn(): void
  /**
   * The editor's page that sets up an assistant (agents.html), which a browser opens in a tab of its own. The desktop and
   * phone apps have one window, so there Share shows the in-page one (./ask-ai.ts) over the editor, as Home does.
   */
  askHref?: string
}

/** What the sheet has read. `null` while it is read; `missing` when there is nothing there for this caller. */
interface Reads {
  share: PlaceShare | null
  world: WorldProject | null
  /** `hub` is where Memory gets connected when it isn't: in the Hub, or null from a server too old to say. `at` is its address. */
  memory: { enabled: boolean, hub: boolean | null, at: string | null } | null
  /** Whether scans go to Memory by themselves. Null from a server too old to do it, and for an account that may not turn it on. */
  keep: MemoryKeepState | null
}

type LinksState = 'reading' | 'ready' | 'refused' | 'unreachable' | 'sign-in'

/** How often a job is asked after. */
export const JOB_POLL_MS = 1500

const worldOf = (host: ShareHost): string => host.world ?? placeWorld(host.projectId)

async function readJson<T>(response: Response | null): Promise<T | null> {
  if (!response?.ok) return null
  return await response.json().catch(() => null) as T | null
}

export function openShare(doc: Document, host: ShareHost, stack: BackStack = backStack()): SheetHandle {
  const { placeName, serverName } = host
  const world = encodeURIComponent(worldOf(host))
  const reads: Reads = { share: null, world: null, memory: null, keep: null }
  let links: LinksState = host.canEdit ? 'reading' : 'refused'
  let role: LinkRole = 'viewer'
  let sending = false

  const linkPart = h(doc, 'div', 'fp-share-link')
  const inUsePart = h(doc, 'div', 'fp-share-in-use')
  const rowsPart = h(doc, 'div', 'fp-share-rows')
  let askPage: PageHandle | null = null
  const sheet = openSheet(doc, {
    title: shareTitle(placeName),
    body: [linkPart, inUsePart, rowsPart],
    className: 'fp-share',
    // Nothing outside an open sheet takes focus, so the page opened from this one gets it when the sheet has left.
    onRemoved: () => { if (askPage?.open) askPage.element.querySelector<HTMLElement>('h1')?.focus() },
  }, stack)
  sheet.element.id = 'share-sheet'

  // ── What the server says ───────────────────────────────────────────────────
  const readLinks = async (): Promise<void> => {
    const response = await host.request('GET', `/worlds/${world}/share`)
    const answer = await readJson<PlaceShare>(response)
    if (answer) {
      reads.share = { role: answer.role ?? null, links: answer.links ?? {}, openInstall: answer.openInstall === true }
      links = 'ready'
    } else if (await loginAsks(response?.status ?? 0)) links = 'sign-in'
    else links = response && (response.status === 401 || response.status === 403) ? 'refused' : 'unreachable'
  }
  const readWorld = async (): Promise<void> => {
    reads.world = await readJson<WorldProject>(await host.request('GET', `/worlds/${world}`))
  }
  const readMemory = async (): Promise<void> => {
    const answer = await readJson<{ enabled?: boolean, hub?: boolean, baseUrl?: string }>(await host.request('GET', '/memory/status'))
    if (answer && typeof answer.enabled === 'boolean') {
      reads.memory = { enabled: answer.enabled, hub: typeof answer.hub === 'boolean' ? answer.hub : null, at: memoryAddress(answer.baseUrl) }
    }
  }
  const readKeep = async (): Promise<void> => {
    if (links !== 'ready' || !reads.memory) return
    reads.keep = await readMemoryKeep(host, linkToken(reads.share, 'editor'))
    draw()
  }
  let reading: Promise<void> = Promise.resolve()
  const read = (): void => {
    reading = Promise.all([host.canEdit ? readLinks() : null, readWorld(), host.canEdit ? readMemory() : null]).then(async () => {
      draw()
      await readKeep()
    })
  }

  // ── Send a link ────────────────────────────────────────────────────────────
  const currentLink = (): string | null => (reads.share ? roleLink(reads.share, role, host.scanId) : null)
  /** The role's link, waited for when the sheet opened a moment ago. */
  const linkNow = async (button: HTMLButtonElement): Promise<string | null> => {
    if (links === 'reading') {
      setButtonBusy(doc, button, button.dataset['label'] ?? '')
      await reading
      setButtonBusy(doc, button, null)
    }
    return currentLink()
  }
  const roleWords = h(doc, 'p', 'fp-sheet-text fp-share-role', { role: 'status' }, [roleLine(role, placeName)])
  const copyButton = fpButton(doc, { label: SHARE_COPY.copyLink, icon: 'copy', onClick: () => {
    void linkNow(copyButton).then((link) => (link ? copyAndSay(doc, link, pair, SHARE_COPY.linkCopied) : undefined))
  } })
  const codeButton = fpButton(doc, { label: SHARE_COPY.showCode, icon: 'qr-code', onClick: () => {
    void linkNow(codeButton).then((link) => { if (link) openRoleCode(link) })
  } })
  const pair = h(doc, 'div', 'fp-btn-pair', {}, [copyButton, codeButton])
  const cantSwitchOff = host.askHref ? SHARE_COPY.cantSwitchOffHere : SHARE_COPY.cantSwitchOff
  const trustLine = fpCaution(doc, cantSwitchOff)
  // Shown once the server says it takes a request with no token: then anyone who can open it can change the place.
  const openLine = fpCaution(doc, openInstallLine(serverName, placeName))
  openLine.classList.add('fp-share-open')
  openLine.hidden = true
  const segmented = fpSegmented(doc, {
    label: SHARE_COPY.sendLink,
    options: LINK_ROLES.map((key) => ({ label: SHARE_COPY.roles[key] })),
    selected: 0,
    onChange: (index) => {
      role = LINK_ROLES[index] ?? 'viewer'
      roleWords.textContent = roleLine(role, placeName)
    },
  })
  linkPart.append(
    h(doc, 'h3', 'fp-t-heading fp-share-heading', {}, [SHARE_COPY.sendLink]),
    segmented,
    roleWords,
    h(doc, 'p', 'fp-sheet-note fp-share-reach', {}, [linkReach(placeName)]),
    pair,
    trustLine,
    openLine,
  )

  /** What stands in the links' place while there are none. */
  const inTheirPlace = (card: HTMLElement): HTMLElement => {
    card.hidden = true
    linkPart.before(card)
    return card
  }
  const unreachable = inTheirPlace(fpErrorCard(doc, {
    message: cantReach(serverName),
    actions: [fpButton(doc, { label: SHARE_COPY.tryAgain, onClick: () => {
      links = 'reading'
      draw()
      read()
    } })],
  }))
  const signedOut = inTheirPlace(signInCard(doc, () => {
    sheet.close()
    host.signIn()
  }))

  const openRoleCode = (link: string): void => {
    const title = SHARE_COPY.roles[role]
    const words = roleLine(role, placeName)
    sheet.close()
    openCodeSheet(doc, { id: 'share-code-sheet', title, code: link, label: title, lines: [words, linkReach(placeName)] }, stack)
  }

  // ── Links in use (the owner) ───────────────────────────────────────────────
  const isOwner = (): boolean => reads.share?.role === 'owner'
  const turnOff = async (key: LinkRole): Promise<void> => {
    const memberId = linkMember(reads.world?.members ?? [], key)
    if (!memberId) return
    const yes = await confirmSheet(doc, { title: turnOffLinkTitle(key), body: turnOffLinkBody(placeName, key), action: SHARE_COPY.turnOff, keep: SHARE_COPY.keepOn }, stack)
    if (!yes) return
    const response = await host.request('POST', `/worlds/${world}/members/${encodeURIComponent(memberId)}/revoke`)
    if (!response?.ok) {
      if (await loginAsks(response?.status ?? 0)) {
        links = 'sign-in'
        draw()
      } else showToast(doc, { message: cantReach(serverName), kind: 'err' })
      return
    }
    showToast(doc, { message: turnedOff(SHARE_COPY.roles[key]), kind: 'ok' })
    // The old links are gone from the page at once; the new ones are read before one can be copied.
    reads.share = null
    links = 'reading'
    read()
  }

  // ── Memory ─────────────────────────────────────────────────────────────────
  const sendToMemory = async (): Promise<void> => {
    const scans = reads.world?.scans ?? []
    if (sending || scans.length === 0) return
    sending = true
    draw()
    const token = linkToken(reads.share, 'editor')
    // The place is read again once for all the pushes the server refused that key for.
    let renewed: Promise<string> | null = null
    const renew = (): Promise<string> => {
      renewed ??= readLinks().then(() => linkToken(reads.share, 'editor'))
      return renewed
    }
    // Every scan's push is queued at once, so the server holds them all as soon as the tap is answered and sends them
    // even if this page is then closed or the phone locked. One read of the job list at a time follows them all.
    const watcher = watchJobs(host)
    const answers = await Promise.all(scans.map(async (scan) => {
      let theirs = false
      const jobId = await queueJob(host, 'memory-push', scan.scanId, token, { renew, theirs: () => { theirs = true } })
      return { scan, theirs, job: jobId === null ? null : await watcher.ended(jobId) }
    }))
    // Another account's scans don't go, as the question said. They are no failure, unless there is nothing else.
    const mine = answers.filter((answer) => !answer.theirs)
    const ended = mine.map((answer) => answer.job)
    sending = false
    // No button to open Memory: the server knows only Memory's API address (CI_SERVER_URL), not a page to show the scan on.
    const sent = ended.filter((job) => job !== null)
    // A push records the scan in Memory even when its 3D model stays behind (server/memory_push.ts). The toast says so.
    const leftOut = mine.map(({ job, scan }) => job === null ? null : modelLeftOut(job, scan)).filter((why) => why !== null)
    if (mine.length === 0) {
      showToast(doc, { message: MEMORY_KEEP_COPY.others, kind: 'warn' })
    } else if (sent.length < ended.length) {
      showToast(doc, { message: memoryFailed(placeName, serverName), kind: 'err' })
    } else if (leftOut.length > 0) {
      const why = leftOut.every((each) => each === leftOut[0]) ? leftOut[0]! : 'failed'
      showToast(doc, { message: memorySentWithoutModels(leftOut.length, ended.length, why, serverName), kind: 'warn' })
    } else {
      showToast(doc, { message: SHARE_COPY.memorySent, kind: 'ok' })
    }
    draw()
    await readKeep()
  }

  const askMemory = (once: boolean): Promise<boolean> => memoryQuestion(doc, host, stack, { at: reads.memory?.at, keep: reads.keep, once })
  /** On asks the question first, which says what goes. Off stops at once. */
  const changeKeep = async (on: boolean): Promise<void> => {
    const yes = !on || await askMemory(false)
    const done = yes && await setMemoryKeep(host, linkToken(reads.share, 'editor'), on)
    if (done) showToast(doc, { message: on ? memoryOn(placeName) : MEMORY_KEEP_COPY.off, kind: 'ok' })
    else if (yes) showToast(doc, { message: memoryNotChanged(serverName), kind: 'err' })
    // The switch goes back to what the server says.
    await readKeep()
  }

  // ── The rows ───────────────────────────────────────────────────────────────
  const rows = (): HTMLElement[] => {
    const list: HTMLElement[] = []
    const hasScans = (reads.world?.scans.length ?? 0) > 0
    if (links !== 'refused') {
      const helper = fpRow(doc, { title: letAnotherPhone(placeName), icon: 'qr-code', trailing: { kind: 'chevron' }, onClick: () => {
        void reading.then(() => {
          const link = helperLink(reads.share ?? { role: null, links: {} }, host.projectId, host.serverUrl, worldOf(host))
          sheet.close()
          openCodeSheet(doc, {
            id: 'share-helper-sheet',
            title: helperTitle(placeName),
            code: link,
            label: helperTitle(placeName),
            lines: [SHARE_COPY.helperHow, SHARE_COPY.helperScope],
            className: 'is-helper',
          }, stack)
        })
      } })
      helper.id = 'share-helper'
      const ask = fpRow(doc, { title: askTitle(placeName), icon: 'message-circle-question', trailing: { kind: 'chevron' }, onClick: () => {
        sheet.close()
        // A browser opens agents.html in a tab of its own. The apps have one window: window.open does nothing in the
        // desktop app and loads the page in the editor's place on Android. So there the Ask page opens over the editor,
        // which keeps its unsent edits, a solve running on this Mac and the Place it shows.
        if (host.askHref && !isNativeShell()) {
          doc.defaultView?.open(host.askHref, '_blank', 'noopener')
          return
        }
        // Opened again once the page's own step back is done: a layer opened inside it would be closed by it.
        askPage = openAskPage(doc, host, { onBack: () => { setTimeout(() => openShare(doc, host, stack), 0) } }, stack)
      } })
      ask.id = 'share-ask'
      list.push(helper, ask)
      if (hasScans) {
        const { keep, memory } = reads
        // Also with no Memory connected, so that a yes can be taken back before there is one again.
        if (keep && (memory?.enabled || keep.on)) list.push(keepRow(keep, memory?.enabled === true))
        list.push(memoryRow())
      }
    }
    if (hasScans) {
      const download = fpRow(doc, { title: SHARE_COPY.download, icon: 'download', trailing: { kind: 'chevron' }, onClick: () => {
        const at = reads.world
        if (!at) return
        sheet.close()
        const downloadKey = (): string => linkToken(reads.share, 'editor') || host.token
        openDownloads(doc, host, at, links !== 'refused', downloadKey(), stack, async () => {
          await readLinks()
          return downloadKey()
        })
      } })
      download.id = 'share-download'
      list.push(download)
    }
    return list
  }

  const keepRow = (keep: MemoryKeepState, connected: boolean): HTMLElement => {
    const toggle = fpSwitch(doc, { label: MEMORY_KEEP_COPY.row, on: keep.on, onChange: (on) => {
      setSwitchBusy(toggle, true)
      void changeKeep(on)
    } })
    const row = fpRow(doc, { title: MEMORY_KEEP_COPY.row, secondary: memoryKeepLine(placeName, keep, connected), icon: 'layers', trailing: { kind: 'control', element: toggle } })
    row.id = 'share-memory-keep'
    return row
  }

  const memoryRow = (): HTMLElement => {
    if (reads.memory?.enabled === false) {
      // Where it gets connected, with no button: nothing in the app connects Memory (Settings only shows whether it is).
      const row = fpRow(doc, { title: SHARE_COPY.memory, secondary: memoryNotConnected(serverName, reads.memory.hub), icon: 'send' })
      row.id = 'share-memory'
      return row
    }
    const row = fpRow(doc, {
      title: SHARE_COPY.memory,
      secondary: memoryLine(placeName),
      icon: 'send',
      trailing: sending ? { kind: 'control', element: busyWord(doc, SHARE_COPY.memorySending) } : { kind: 'chevron' },
      onClick: () => { if (!sending) void askMemory(true).then((yes) => { if (yes) void sendToMemory() }) },
    })
    row.id = 'share-memory'
    row.classList.add('is-top')
    return row
  }

  const draw = (): void => {
    if (!sheet.open) return
    linkPart.hidden = links !== 'reading' && links !== 'ready'
    unreachable.hidden = links !== 'unreachable'
    signedOut.hidden = links !== 'sign-in'
    const words = trustLine.querySelector('span')
    if (words) words.textContent = isOwner() ? SHARE_COPY.trust : cantSwitchOff
    openLine.hidden = reads.share?.openInstall !== true
    const members = reads.world?.members ?? []
    const inUse = isOwner() ? LINK_ROLES.filter((key) => linkMember(members, key)) : []
    if (inUse.length > 0) {
      inUsePart.replaceChildren(
        h(doc, 'h3', 'fp-t-heading fp-share-heading', {}, [SHARE_COPY.linksInUse]),
        fpList(doc, inUse.map((key) => {
          const off = fpButton(doc, { label: SHARE_COPY.turnOff, kind: 'text', onClick: () => { void turnOff(key) } })
          off.setAttribute('aria-label', `${SHARE_COPY.turnOff} ${SHARE_COPY.roles[key]}`)
          return fpRow(doc, { title: SHARE_COPY.roles[key], trailing: { kind: 'control', element: off } })
        }), SHARE_COPY.linksInUse),
      )
    } else inUsePart.replaceChildren()
    const focused = (doc.activeElement as HTMLElement | null)?.id
    rowsPart.replaceChildren(fpList(doc, rows()))
    if (focused && focused.startsWith('share-')) [...rowsPart.querySelectorAll<HTMLElement>('.fp-row')].find((row) => row.id === focused)?.focus()
  }

  draw()
  read()
  return sheet
}

/** A spinner and an -ing word, in a row's trailing place. */
export function busyWord(doc: Document, word: string): HTMLElement {
  return h(doc, 'span', 'fp-row-busy', { role: 'status' }, [h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }), word])
}

/** The wait a refusal for a full queue asks for (queueFullWaitMs), or null for any other answer. */
async function roomWait(response: Response | null): Promise<number | null> {
  if (response?.status !== 503) return null
  return queueFullWaitMs(response.status, await response.clone().json().catch(() => null), response.headers.get('Retry-After'))
}

/** Follows the jobs this page queued in its world: one read of the job list every JOB_POLL_MS, however many there are. */
function watchJobs(host: ShareHost, stopped: () => boolean = () => false): JobWatch {
  const path = `/worlds/${encodeURIComponent(worldOf(host))}/jobs`
  return jobWatcher(
    async () => await readJson<WorldJob[]>(await host.request('GET', path)),
    () => new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS)),
    stopped,
  )
}

/** What a job request is also given: when to leave it and how to get the editor link's key again. */
interface JobAsk {
  stopped?: () => boolean
  /** Reads the place again and gives the editor link's key in force now. */
  renew?: () => Promise<string>
  /** Told that the server refused the job because another account made the scan. */
  theirs?: () => void
}

/** Queues a job. Its id, or null when it wasn't taken or `stopped` said to leave it. */
async function queueJob(host: ShareHost, type: WorldJobType, scanId: string | null, token: string, { stopped = () => false, renew, theirs }: JobAsk = {}): Promise<string | null> {
  const path = `/worlds/${encodeURIComponent(worldOf(host))}/jobs`
  // The editor link's key: an install with no sign-in asks for one before it sends a scan anywhere.
  let key = token
  let renewed = false
  const post = (): Promise<Response | null> => host.request('POST', `${path}${key ? `?token=${encodeURIComponent(key)}` : ''}`, { type, ...(scanId ? { scanId } : {}) })
  // The owner turned that link off while this page was open, perhaps while the job waited for room: the server refuses
  // the old key. The place is read again and the job asked for once more with the link in force now.
  const ask = async (): Promise<Response | null> => {
    const response = await post()
    if (renewed || !key || response?.status !== 403 || !renew || stopped()) return response
    renewed = true
    const current = await renew()
    if (current === key || stopped()) return response
    key = current
    return await post()
  }
  let response = await ask()
  // A world with as many jobs waiting as it takes refuses another for now. The job would have waited in that queue, so
  // this waits for room and asks again, until `stopped` says to leave it.
  let wait = await roomWait(response)
  while (wait !== null) {
    const ms = wait
    await new Promise((resolve) => setTimeout(resolve, ms))
    if (stopped()) return null
    response = await ask()
    wait = await roomWait(response)
  }
  if (response?.status === 403 && (await response.clone().json().catch(() => null) as { code?: string } | null)?.code === 'other-account') theirs?.()
  return (await readJson<WorldJob>(response))?.jobId ?? null
}

/** Queues a job and waits for it. False when it wasn't taken, failed, was skipped, or `stopped` said to leave it. */
async function runJob(host: ShareHost, type: WorldJobType, scanId: string | null, token: string, ask: JobAsk = {}): Promise<boolean> {
  const jobId = await queueJob(host, type, scanId, token, ask)
  return jobId !== null && await watchJobs(host, ask.stopped).watch(jobId)
}

interface CodeSheet {
  id: string
  title: string
  code: string
  label: string
  lines: readonly string[]
  className?: string
}

/** A code and its words, with the link to copy instead (A29b1 and Show code). */
function openCodeSheet(doc: Document, options: CodeSheet, stack: BackStack): SheetHandle {
  const copy = fpButton(doc, { label: SHARE_COPY.copyInstead, kind: 'text', onClick: () => { void copyAndSay(doc, options.code, copy, SHARE_COPY.linkCopied) } })
  copy.classList.add('is-flush')
  const sheet = openSheet(doc, {
    title: options.title,
    body: [
      fpCode(doc, options.code, options.label),
      ...options.lines.map((line) => h(doc, 'p', 'fp-sheet-text', {}, [line])),
      copy,
    ],
    className: `fp-share-code${options.className ? ` ${options.className}` : ''}`,
  }, stack)
  sheet.element.id = options.id
  return sheet
}

const FILE_WORDS: Readonly<Record<DownloadFile['kind'], { title: string, ext?: string }>> = {
  room: { title: SHARE_COPY.roomFile, ext: SHARE_COPY.glb },
  place: { title: SHARE_COPY.placeFile, ext: SHARE_COPY.glb },
  summary: { title: SHARE_COPY.summary },
  floorPlan: { title: SHARE_COPY.floorPlan },
}

/** Download (A29b2). The whole place's file is made when it is asked for, so it holds the place as it is now. */
function openDownloads(doc: Document, host: ShareHost, world: WorldProject, canEdit: boolean, token: string, stack: BackStack, renew: () => Promise<string>): SheetHandle {
  const files = downloadFiles(world, host.projectId, host.scanId, canEdit, worldOf(host))
  if (!files.length) {
    return openSheet(doc, { title: SHARE_COPY.download, body: [h(doc, 'p', 'fp-sheet-text', {}, [SHARE_COPY.scanGone])] }, stack)
  }
  let building = false
  const list = h(doc, 'div', 'fp-downloads')
  const sheet = openSheet(doc, { title: SHARE_COPY.download, body: [list] }, stack)
  sheet.element.id = 'share-download-sheet'
  // The key the files are fetched with. When the server refuses it for a job it is read again, for the files too.
  let key = token
  const renewKey = async (): Promise<string> => {
    key = await renew()
    return key
  }

  const makePlace = async (): Promise<void> => {
    if (building) return
    building = true
    draw()
    const made = await runJob(host, 'export-world', null, key, { stopped: () => !sheet.open, renew: renewKey })
    building = false
    if (!sheet.open) return
    draw()
    if (made) await downloadFile(doc, `/worlds/${encodeURIComponent(worldOf(host))}/export.glb`, { token: key })
    else showToast(doc, { message: fileFailed(host.serverName), kind: 'err' })
  }

  const draw = (): void => {
    list.replaceChildren(fpList(doc, files.map((file) => {
      const words = FILE_WORDS[file.kind]
      const busy = file.kind === 'place' && building
      const row = fpRow(doc, {
        title: words.title,
        icon: 'download',
        ...(busy ? { trailing: { kind: 'control' as const, element: busyWord(doc, SHARE_COPY.building) } } : {}),
        onClick: () => { void (file.path === null ? makePlace() : downloadFile(doc, file.path, { token: key })) },
      })
      row.id = `share-file-${file.kind}`
      if (words.ext) row.querySelector('.fp-row-title')?.append(' ', h(doc, 'span', 'fp-file-ext', {}, [words.ext]))
      return row
    }), SHARE_COPY.download))
  }
  draw()
  return sheet
}
