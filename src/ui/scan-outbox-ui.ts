/**
 * The scans this phone holds for the server: a button beside the models kept on the phone (src/ui/kept-models.ts),
 * shown while a scan is not on the server yet, and the list it opens. The list gives each scan its status
 * (src/capture/scan-outbox.ts), with Retry or Send now and Delete on each scan the server does not hold. A scan the server
 * took stays listed as on the server, without its bytes, for a while.
 */
import { scanOutboxStateText, type ScanOutbox, type ScanOutboxRecord } from '../capture/scan-outbox.ts'
import { formatBytes } from '../inference/model-provisioning.ts'
import { askSheet } from './ask-sheet.ts'
import { openShellDialog } from './shell-dialog.ts'

const BUTTON_ID = 'scan-outbox-btn'

const notSent = (rows: ScanOutboxRecord[]): ScanOutboxRecord[] => rows.filter((row) => row.state !== 'synced')

/** Shows the button while a scan waits for the server, with how many, and opens the list from it. */
export function mountScanOutbox(outbox: ScanOutbox, doc: Document = document): void {
  const button = doc.getElementById(BUTTON_ID) as HTMLButtonElement | null
  if (!button) return
  const failed = (error: unknown): void => console.warn('[scan outbox]', error)
  const refresh = async (): Promise<void> => {
    const waiting = notSent(await outbox.list()).length
    button.hidden = waiting === 0
    button.textContent = `Scans on this phone (${waiting})`
  }
  outbox.subscribe(() => void refresh().catch(failed))
  button.addEventListener('click', () => void openScanList(outbox, doc).catch(failed))
  void refresh().catch(failed)
}

const paragraph = (doc: Document, text: string): HTMLParagraphElement => {
  const p = doc.createElement('p')
  p.textContent = text
  return p
}

const savedOn = (createdAt: number): string =>
  new Date(createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })

/** The list of scans this phone keeps: from the button here and from Settings' Scans on this phone (0005). */
export async function openScanList(outbox: ScanOutbox, doc: Document): Promise<void> {
  const list = doc.createElement('div')
  const render = async (): Promise<void> => {
    const rows = await outbox.list()
    const nodes = rows.length === 0
      ? [paragraph(doc, 'No scan is kept on this phone.')]
      : rows.map((row) => scanRow(outbox, row, doc))
    list.replaceChildren(...nodes)
  }
  const dialog = openShellDialog('Scans on this phone', [
    paragraph(doc, 'A scan stays on this phone until the server has it, and is sent again when it can be. Nothing here is deleted unless you delete it.'),
    list,
  ], doc)
  const unsubscribe = outbox.subscribe(() => void render().catch((error: unknown) => console.warn('[scan outbox]', error)))
  dialog.addEventListener('close', unsubscribe, { once: true })
  await render()
}

function scanRow(outbox: ScanOutbox, row: ScanOutboxRecord, doc: Document): HTMLElement {
  const wrap = doc.createElement('div')
  wrap.className = 'cs-notice scan-outbox-row'
  const actions = doc.createElement('div')
  actions.className = 'cs-actions'
  if (row.state === 'local' || row.state === 'queued' || row.state === 'failed') {
    const send = doc.createElement('button')
    send.type = 'button'
    send.className = 'cs-btn cs-btn-primary'
    send.textContent = row.state === 'failed' ? 'Retry' : 'Send now'
    send.addEventListener('click', () => void outbox.retry(row.localId).catch((error: unknown) => console.warn('[scan outbox] could not retry', error)))
    const remove = doc.createElement('button')
    remove.type = 'button'
    remove.className = 'cs-btn cs-btn-quiet'
    remove.textContent = 'Delete'
    remove.addEventListener('click', () => void confirmDelete(outbox, row, doc))
    actions.append(send, remove)
  }
  wrap.append(
    paragraph(doc, `${savedOn(row.createdAt)} · ${formatBytes(row.sizeBytes)}`),
    paragraph(doc, scanOutboxStateText(row)),
    actions,
  )
  return wrap
}

async function confirmDelete(outbox: ScanOutbox, row: ScanOutboxRecord, doc: Document): Promise<void> {
  const yes = await askSheet({
    title: 'Delete this scan?',
    lines: ['This phone holds the only copy of it. This cannot be undone.'],
    confirm: 'Delete',
    cancel: 'Keep it',
    danger: true,
  }, doc)
  if (!yes) return
  const result = await outbox.remove(row.localId)
  if (result === 'busy') console.warn('[scan outbox] the scan is being sent, so it was kept')
}
