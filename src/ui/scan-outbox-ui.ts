/**
 * The scans this phone holds for the server: a button beside the models kept on the phone (src/ui/kept-models.ts),
 * shown while a scan is not on the server yet. It opens Scans on this phone (the design's A17f,
 * src/ui/fp/scans-on-phone.ts), which gives each scan its state with Try again and Delete.
 */
import type { ScanOutbox, ScanOutboxRecord } from '../capture/scan-outbox.ts'

const BUTTON_ID = 'scan-outbox-btn'

const notSent = (rows: ScanOutboxRecord[]): ScanOutboxRecord[] => rows.filter((row) => row.state !== 'synced')

/** Shows the button while a scan waits for the server, with how many, and opens Scans on this phone from it. */
export function mountScanOutbox(outbox: ScanOutbox, open: () => void, doc: Document = document): void {
  const button = doc.getElementById(BUTTON_ID) as HTMLButtonElement | null
  if (!button) return
  const failed = (error: unknown): void => console.warn('[scan outbox]', error)
  const refresh = async (): Promise<void> => {
    const waiting = notSent(await outbox.list()).length
    button.hidden = waiting === 0
    button.textContent = `Scans on this phone (${waiting})`
  }
  outbox.subscribe(() => void refresh().catch(failed))
  button.addEventListener('click', () => open())
  void refresh().catch(failed)
}
