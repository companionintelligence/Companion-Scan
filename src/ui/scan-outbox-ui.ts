/**
 * The scans this phone holds for the server: a button beside the models kept on the phone (src/ui/kept-models.ts),
 * shown while a scan is not on the server yet. It opens Scans on this phone (the design's A17f,
 * src/ui/fp/scans-on-phone.ts), which gives each scan its state with Try again and Delete.
 */
import type { ScanOutbox, ScanOutboxRecord } from '../capture/scan-outbox.ts'
import { SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { PLACE_ACCESS_ENDED } from '../shared/place-access.ts'
import { captureDestination, destinationKnown, primeDestination } from '../shared/scan-destination.ts'
import { RETRY_HELD_EVENT } from '../page-upload-queue.ts'

const BUTTON_ID = 'scan-outbox-btn'

const notSent = (rows: ScanOutboxRecord[]): ScanOutboxRecord[] => rows.filter((row) => row.state !== 'synced')

/** Shows the button while a scan waits for the server, with how many, and opens Scans on this phone from it. */
export function mountScanOutbox(outbox: ScanOutbox, open: () => void, doc: Document = document): void {
  const button = doc.getElementById(BUTTON_ID) as HTMLButtonElement | null
  if (!button) return
  const failed = (error: unknown): void => console.warn('[scan outbox]', error)
  let revision = 0
  const clear = (): void => {
    revision++
    button.hidden = true
    button.textContent = ''
  }
  const refresh = async (): Promise<void> => {
    const ticket = ++revision
    const rows = notSent(await outbox.list())
    if (ticket !== revision) return
    // Share the pending identity check with the outbox at startup. A cached
    // count is never a grant, even if IndexedDB resolves after sign-out. With
    // no answer, the scans of a server without accounts still count.
    if (rows.some(row => row.destination) && !captureDestination()) await primeDestination()
    if (ticket !== revision) return
    const waiting = rows.filter(row => !row.destination || destinationKnown(row.destination)).length
    if (!waiting) return clear()
    button.textContent = `Scans on this phone (${waiting})`
    button.hidden = false
  }
  const update = () => { void refresh().catch(failed) }
  const reset = () => { clear(); update() }
  doc.defaultView?.addEventListener(PLACE_ACCESS_ENDED, clear)
  doc.defaultView?.addEventListener(SCAN_SERVER_CHANGE_EVENT, reset)
  doc.defaultView?.addEventListener(RETRY_HELD_EVENT, reset)
  outbox.subscribe(update)
  button.addEventListener('click', () => open())
  update()
}
