/**
 * Scans on this phone (the design's A17f): the phone's outbox (src/capture/scan-outbox.ts) as a page. It opens from a
 * refused save (A17e), from Settings and from Home's waiting rooms. One row per scan the server doesn't hold yet: what
 * it is and when it was saved, why it waits, then Try again and Delete. Delete asks first, since the phone holds the
 * only copy.
 */
import { DESTINATION_WAIT, UNBOUND_WAIT, type ScanOutboxRecord } from '../../capture/scan-outbox.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { confirmSheet } from './confirm.ts'
import { namingDevice } from './device-word.ts'
import { h } from './dom.ts'
import { FINISH_COPY, outboxIntro, outboxRowTitle, refusedState } from './finish-copy.ts'
import { openPage, type PageHandle } from './page.ts'

export interface ScansOnPhoneDeps {
  list(): Promise<ScanOutboxRecord[]>
  retry(localId: string): Promise<boolean>
  remove(localId: string): Promise<'removed' | 'busy' | 'missing'>
  subscribe(listener: () => void): () => void
  /** The room the scan saves into, or the scan's own name; null for neither. */
  nameOf(row: ScanOutboxRecord): Promise<string | null>
  server(): string
  now(): number
  /** The word Back carries: the page it goes back to. */
  back: string
  /** The page has closed (Back, or its own Back). */
  closed?: () => void
}

export function destinationHold(row: Pick<ScanOutboxRecord, 'reason'> | null): string | null {
  return row?.reason === DESTINATION_WAIT || row?.reason === UNBOUND_WAIT ? row.reason : null
}

/** A row's state in the design's words: "Waiting to send. beta-red refused it (500)." */
export function outboxRowState(row: Pick<ScanOutboxRecord, 'state' | 'reason'>, server: string): string {
  if (row.state === 'uploading') return FINISH_COPY.sending
  const hold = destinationHold(row)
  if (hold) return hold
  if (rowTooLarge(row)) return FINISH_COPY.tooLarge
  return refusedState(server, statusOf(row))
}

/**
 * Whether the server answered this scan and didn't take it (A17e), as against a scan waiting for a connection, a
 * sign-in or a server that didn't answer (A17d). The outbox writes the server's status into the reason ("the server did
 * not take it (500)", "the server refused it (400)"); a scan too large to send is refused too, and so is one it gave up on.
 */
export function rowRefused(row: Pick<ScanOutboxRecord, 'state' | 'reason'>): boolean {
  if (row.state === 'failed') return true
  if (row.state === 'synced' || row.state === 'uploading') return false
  return rowTooLarge(row) || statusOf(row) !== null
}

/** The server's status in a row's reason, or null when the server didn't answer. */
function statusOf(row: Pick<ScanOutboxRecord, 'reason'>): number | null {
  const status = /\((\d{3})\)/.exec(row.reason ?? '')
  return status ? Number(status[1]) : null
}

/** Whether the scan is too large to send (the outbox's own limit, or a 413). */
export function rowTooLarge(row: Pick<ScanOutboxRecord, 'reason'>): boolean {
  return row.reason?.startsWith('too large') === true
}

/**
 * Whether a scan on this phone is one Home counts as going to the server later: any the server doesn't hold yet but one
 * with no server and account (UNBOUND_WAIT). That one stays on this phone and never goes by itself, so Home doesn't say
 * it is waiting to send. This page still lists it.
 */
export function rowGoesLater(row: Pick<ScanOutboxRecord, 'state' | 'destination'>): boolean {
  return row.state !== 'synced' && row.destination !== undefined
}

/** The rows the page lists: every scan the server doesn't hold yet, newest first. */
export function waitingRows(rows: readonly ScanOutboxRecord[]): ScanOutboxRecord[] {
  return rows.filter((row) => row.state !== 'synced').sort((a, b) => b.createdAt - a.createdAt)
}

const small = (doc: Document, label: string, run: () => void, danger = false): HTMLButtonElement => {
  const button = fpButton(doc, { label, kind: 'secondary', ...(danger ? { icon: 'trash-2' as const } : {}), onClick: run })
  button.classList.add('is-small')
  // Not the app's red button (.is-danger): a page carries no red words, so only the trash icon is red (A17f).
  if (danger) button.classList.add('fp-outbox-delete')
  return button
}

export function openScansOnPhone(doc: Document, deps: ScansOnPhoneDeps, stack: BackStack = backStack()): PageHandle {
  const heading = h(doc, 'h1', 'fp-t-title fp-upload-title', {}, [namingDevice(FINISH_COPY.scansOnPhone)])
  const list = h(doc, 'div', 'fp-list fp-outbox-list', { role: 'list' })
  const failed = (error: unknown): void => console.warn('[scans on this phone]', error)

  let drawing = 0
  const render = async (): Promise<void> => {
    const mine = ++drawing
    const rows = waitingRows(await deps.list())
    const names = await Promise.all(rows.map((row) => deps.nameOf(row).catch(() => null)))
    if (mine !== drawing) return
    if (rows.length === 0) {
      list.replaceChildren(h(doc, 'p', 'fp-t-body fp-outbox-none', {}, [namingDevice(FINISH_COPY.none)]))
      return
    }
    const server = deps.server()
    list.replaceChildren(...rows.map((row, i) => {
      const acts: HTMLElement[] = []
      if (row.state !== 'uploading') {
        if (row.reason !== UNBOUND_WAIT) acts.push(small(doc, FINISH_COPY.tryAgain, () => { void deps.retry(row.localId).catch(failed) }))
        acts.push(small(doc, FINISH_COPY.delete, () => {
          void confirmSheet(doc, {
            title: FINISH_COPY.deleteTitle,
            body: namingDevice(FINISH_COPY.deleteBody),
            action: FINISH_COPY.delete,
            keep: FINISH_COPY.keepIt,
          }, stack).then(async (yes) => {
            if (!yes) return
            const result = await deps.remove(row.localId)
            if (result === 'busy') console.warn('[scans on this phone] the scan is being sent, so it was kept')
          }).catch(failed)
        }, true))
      }
      // The 48 px thumbnail is an empty tile: Home reads a room's footprint from its model on the server (0009), which a
      // scan still on this phone hasn't reached.
      return h(doc, 'div', 'fp-row is-top has-thumb fp-outbox-row', { role: 'listitem' }, [
        h(doc, 'span', 'fp-row-thumb', {}, [h(doc, 'span', 'fp-thumb-empty')]),
        h(doc, 'div', 'fp-row-main', {}, [
          h(doc, 'span', 'fp-row-title', {}, [outboxRowTitle(names[i] ?? null, row.createdAt, deps.now())]),
          h(doc, 'span', 'fp-row-meta', {}, [outboxRowState(row, server)]),
          acts.length > 0 ? h(doc, 'div', 'fp-outbox-acts', {}, acts) : null,
        ]),
      ])
    }))
  }

  let unsubscribe = (): void => {}
  const page = openPage(doc, {
    heading,
    body: [heading, h(doc, 'p', 'fp-t-body fp-outbox-intro', {}, [outboxIntro(deps.server())]), list],
    back: { label: deps.back },
    className: 'fp-outbox',
    onClose: () => {
      unsubscribe()
      deps.closed?.()
    },
  }, stack)
  unsubscribe = deps.subscribe(() => { void render().catch(failed) })
  void render().catch(failed)
  return page
}
