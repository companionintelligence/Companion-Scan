/**
 * A place's scans go to Companion Memory by themselves, once a person says yes (server/memory_keep.ts).
 *
 * The question is asked once for each place, after the first scan the server has of it: only when the server has a
 * Memory, the person may turn it on, and it isn't on already. Share holds the switch from then on, and asks the same
 * question when it is turned on there or a person sends by hand, so nothing goes without reading what goes. When the
 * words change, or the server gets another Memory, a place where it was on is asked once more.
 *
 * The Memory is the server's: one for everyone who uses it. The server can't say whose it is, so no word here says "your".
 */
import { MEMORY_GOES, MEMORY_KEEP_TERMS } from '../../shared/memory-keep.ts'
import { MEMORY_ASKED_KEY } from '../../shared/storage-keys.ts'
import { linkToken, placeWorld, type PlaceShare } from '../../project/share-model.ts'
import type { BackStack } from './back-stack.ts'
import { backStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { h } from './dom.ts'
import type { ShareHost } from './share.ts'
import { openSheet } from './sheet.ts'
import { showToast } from './toast.ts'

export const MEMORY_KEEP_COPY = {
  row: 'Keep Companion Memory up to date',
  turnOn: 'Turn on',
  send: 'Send',
  notNow: 'Not now',
  again: 'This was on before. Nothing goes until you turn it on again.',
  others: 'Scans from other accounts don\'t go.',
  stop: 'Turn it off in Share at any time. Memory keeps what it has.',
  kept: 'Memory keeps what it gets.',
  off: 'Scans no longer go to Companion Memory by themselves. It keeps the ones it has.',
} as const

export const memoryAskTitle = (place: string): string => `Send ${place} to Companion Memory?`
/** What the question says before its list. */
export const memoryAskWhere = (place: string, server: string, { at, keep, once }: MemoryAsk): string =>
  `${keep?.again && !once ? `${MEMORY_KEEP_COPY.again} ` : ''}Every scan of ${place}${once ? ' goes once, now,' : ', old and new, goes by itself'} to the Memory connected to ${server}${at ? ` (${at})` : ''}. Its owner gets:`
/** What it says after the list: whose scans stay, unless the server knows of none, and how to stop. */
export const memoryAskFoot = ({ keep, once }: MemoryAsk): string =>
  `${keep?.others === 0 ? '' : `${MEMORY_KEEP_COPY.others} `}${once ? MEMORY_KEEP_COPY.kept : MEMORY_KEEP_COPY.stop}`
export const memoryOn = (place: string): string => `Scans of ${place} now go to Companion Memory`
export const memoryNotChanged = (server: string): string => `${server} couldn't change that. Try again from Share.`

export interface MemoryKeepState {
  on: boolean
  /** When it was turned on for words or a Memory that are no longer the ones it would send by, so nothing goes. Else null. */
  again: string | null
  /** The scans that went as they are now. An older server counts any version, and says nothing of `others`. */
  sent: number
  /** Those that went without one of their 3D files. */
  incomplete: number
  /** Already counted as incomplete. */
  retrying?: number
  /** Those another account made, which don't go. Null from an older server. */
  others: number | null
  scans: number
}

export interface MemoryAsk {
  /** The Memory's address (`memoryAddress`), to check it by. */
  at?: string | null
  keep?: MemoryKeepState | null
  /** A send by hand, of the scans the place has now. */
  once?: boolean
}

/** The line under Share's switch. */
export function memoryKeepLine(place: string, keep: MemoryKeepState, connected = true): string {
  if (keep.again) return 'Nothing goes until you read what goes and turn it on again.'
  if (!keep.on) return `Each scan of ${place} goes there by itself.`
  if (!connected) return 'Nothing goes while no Memory is connected.'
  if (keep.others === null || keep.scans === 0) return `Each scan of ${place} goes there by itself.`
  if (keep.sent >= keep.scans) return keep.scans === 1 ? 'The scan is sent.' : `All ${keep.scans} scans are sent.`
  return [
    `${keep.sent} of ${keep.scans} scans are sent as they are now.`,
    keep.incomplete > 0 ? `${keep.incomplete} went without all ${keep.incomplete === 1 ? 'its' : 'their'} 3D files.` : '',
    keep.retrying ? `Scan will retry missing files for ${keep.retrying} ${keep.retrying === 1 ? 'scan' : 'scans'}.` : '',
    keep.others > 0 ? `${keep.others} from other accounts ${keep.others === 1 ? 'doesn\'t' : 'don\'t'} go.` : '',
  ].filter(Boolean).join(' ')
}

/** The address of the Memory as a person can check it, or null for a name only the server knows, such as a Hub's `gateway`. */
export function memoryAddress(baseUrl: unknown): string | null {
  try {
    const { hostname, host } = new URL(String(baseUrl))
    return hostname.includes('.') ? host : null
  } catch {
    return null
  }
}

type Host = Pick<ShareHost, 'projectId' | 'world' | 'placeName' | 'serverName' | 'request'>

const path = (host: Host, token: string): string =>
  `/worlds/${encodeURIComponent(host.world ?? placeWorld(host.projectId))}/memory-keep${token ? `?token=${encodeURIComponent(token)}` : ''}`

/** Whether it is on, or null from a server that doesn't say (an older one, or no answer). */
export async function readMemoryKeep(host: Host, token: string): Promise<MemoryKeepState | null> {
  const response = await host.request('GET', path(host, token))
  if (!response?.ok) return null
  const answer = await response.json().catch(() => null) as Partial<MemoryKeepState> | null
  return answer && typeof answer.on === 'boolean' && typeof answer.sent === 'number' && typeof answer.scans === 'number'
    ? { on: answer.on, again: answer.again ?? null, sent: answer.sent, incomplete: answer.incomplete ?? 0, ...(answer.retrying ? { retrying: answer.retrying } : {}), others: answer.others ?? null, scans: answer.scans }
    : null
}

/** Turns it on or off. On names the words the person read, and the server takes no others. False when the server didn't. */
export async function setMemoryKeep(host: Host, token: string, on: boolean): Promise<boolean> {
  return (await host.request('POST', path(host, token), on ? { on, terms: MEMORY_KEEP_TERMS } : { on }))?.ok === true
}

/** The question: what goes, to whose Memory and how to stop it. Every way of closing it but its first button is Not now. */
export function memoryQuestion(doc: Document, host: Host, stack: BackStack = backStack(), asked: MemoryAsk = {}): Promise<boolean> {
  return new Promise((resolve) => {
    let yes = false
    const sheet = openSheet(doc, {
      className: 'fp-memory-ask',
      title: memoryAskTitle(host.placeName),
      body: [
        h(doc, 'p', 'fp-sheet-text', {}, [memoryAskWhere(host.placeName, host.serverName, asked)]),
        h(doc, 'ul', 'fp-memory-goes', {}, MEMORY_GOES.map((part) => h(doc, 'li', '', {}, [part]))),
        h(doc, 'p', 'fp-sheet-note', {}, [memoryAskFoot(asked)]),
      ],
      actions: [
        fpButton(doc, { label: asked.once ? MEMORY_KEEP_COPY.send : MEMORY_KEEP_COPY.turnOn, kind: 'primary', block: true, onClick: () => {
          yes = true
          sheet.close()
        } }),
        fpButton(doc, { label: MEMORY_KEEP_COPY.notNow, kind: 'secondary', block: true, onClick: () => sheet.close() }),
      ],
      onClose: () => resolve(yes),
    }, stack)
    sheet.element.id = 'memory-ask-sheet'
  })
}

function askedPlaces(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(MEMORY_ASKED_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/**
 * Asks after a save, once for each place on this phone, and once more for each yes there that no longer holds. `mayAsk` is
 * read again just before the sheet opens: a person who has started a walk or opened something else by then is asked after the
 * next save instead.
 */
export async function askMemoryOnce(doc: Document, host: Host, mayAsk: () => boolean): Promise<void> {
  const world = encodeURIComponent(host.world ?? placeWorld(host.projectId))
  const [status, links] = await Promise.all([host.request('GET', '/memory/status'), host.request('GET', `/worlds/${world}/share`)])
  if (!status?.ok || !links?.ok) return
  const memory = await status.json().catch(() => null) as { enabled?: boolean, baseUrl?: string } | null
  if (memory?.enabled !== true) return
  const token = linkToken(await links.json().catch(() => null) as PlaceShare | null, 'editor')
  const keep = await readMemoryKeep(host, token)
  if (!keep || keep.on || keep.scans === 0) return
  const asked = keep.again ? `${host.projectId} ${keep.again}` : host.projectId
  if (askedPlaces().includes(asked) || !mayAsk()) return
  try {
    localStorage.setItem(MEMORY_ASKED_KEY, JSON.stringify([...new Set([...askedPlaces(), host.projectId, asked])]))
  } catch { /* asked again after the next save */ }
  if (!await memoryQuestion(doc, host, backStack(), { at: memoryAddress(memory.baseUrl), keep })) return
  const on = await setMemoryKeep(host, token, true)
  showToast(doc, on ? { message: memoryOn(host.placeName), kind: 'ok' } : { message: memoryNotChanged(host.serverName), kind: 'err' })
}
