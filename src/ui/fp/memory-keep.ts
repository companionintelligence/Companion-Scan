/**
 * A place's scans go to Companion Memory by themselves, once a person says yes (server/memory_keep.ts).
 *
 * The question is asked once for each place, after the first scan the server has of it: only when the server has a
 * Memory, the person can change the place, and it isn't on already. Share holds the switch from then on, and asks the
 * same question when it is turned on there, so nobody turns it on without reading what goes.
 */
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
  row: 'Keep your Memory up to date',
  turnOn: 'Turn on',
  notNow: 'Not now',
  goes: 'It gets the rooms, floor plan, things, notes, 3D model, address and place on the map.',
  off: 'Your Memory gets no more scans. It keeps the ones it has.',
} as const

export const memoryAskTitle = (place: string): string => `Let your AI know ${place}?`
export const memoryAskWhy = (place: string): string =>
  `Ask your AI where things are. Every scan of ${place} goes to your Companion Memory by itself, starting with the ones you have.`
export const memoryAskStays = (server: string): string => `Camera photos stay on ${server}. You can turn this off in Share.`
export const memoryOn = (place: string): string => `Your AI is getting to know ${place}`
export const memoryNotChanged = (server: string): string => `${server} couldn't change that. Try again from Share.`

export interface MemoryKeepState {
  on: boolean
  sent: number
  scans: number
}

/** The line under Share's switch. */
export function memoryKeepLine(place: string, keep: MemoryKeepState): string {
  if (!keep.on) return `Each scan of ${place} goes there by itself.`
  if (keep.sent >= keep.scans) return keep.scans === 1 ? 'Your Memory has your scan.' : `Your Memory has all ${keep.scans} scans.`
  return `Your Memory has ${keep.sent} of ${keep.scans} scans.`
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
    ? { on: answer.on, sent: answer.sent, scans: answer.scans }
    : null
}

/** Turns it on or off. False when the server didn't. */
export async function setMemoryKeep(host: Host, token: string, on: boolean): Promise<boolean> {
  return (await host.request('POST', path(host, token), { on }))?.ok === true
}

/** The question, with what goes and what stays. Every way of closing it but Turn on is Not now. */
export function memoryQuestion(doc: Document, host: Host, stack: BackStack = backStack()): Promise<boolean> {
  return new Promise((resolve) => {
    let yes = false
    const sheet = openSheet(doc, {
      title: memoryAskTitle(host.placeName),
      body: [
        h(doc, 'p', 'fp-sheet-text', {}, [memoryAskWhy(host.placeName)]),
        h(doc, 'p', 'fp-sheet-note', {}, [`${MEMORY_KEEP_COPY.goes} ${memoryAskStays(host.serverName)}`]),
      ],
      actions: [
        fpButton(doc, { label: MEMORY_KEEP_COPY.turnOn, kind: 'primary', block: true, onClick: () => {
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
 * Asks after a save, once for each place on this phone. `mayAsk` is read again just before the sheet opens: a person who
 * has started a walk or opened something else by then is asked after the next save instead.
 */
export async function askMemoryOnce(doc: Document, host: Host, mayAsk: () => boolean): Promise<void> {
  if (askedPlaces().includes(host.projectId)) return
  const world = encodeURIComponent(host.world ?? placeWorld(host.projectId))
  const [status, links] = await Promise.all([host.request('GET', '/memory/status'), host.request('GET', `/worlds/${world}/share`)])
  if (!status?.ok || !links?.ok) return
  const memory = await status.json().catch(() => null) as { enabled?: boolean, reachable?: boolean } | null
  if (memory?.enabled !== true) return
  const token = linkToken(await links.json().catch(() => null) as PlaceShare | null, 'editor')
  const keep = await readMemoryKeep(host, token)
  if (!keep || keep.on || keep.scans === 0 || !mayAsk()) return
  try {
    localStorage.setItem(MEMORY_ASKED_KEY, JSON.stringify([...askedPlaces(), host.projectId]))
  } catch { /* asked again after the next save */ }
  if (!await memoryQuestion(doc, host)) return
  const on = await setMemoryKeep(host, token, true)
  showToast(doc, on ? { message: memoryOn(host.placeName), kind: 'ok' } : { message: memoryNotChanged(host.serverName), kind: 'err' })
}
