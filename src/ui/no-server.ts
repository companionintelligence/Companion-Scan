/**
 * The scanner in a phone app with no Scan server (appHasNoServer, src/shared/api-base.ts). The controls that only work
 * with one are hidden (.needs-server, public/styles/app.css), the start screen says the scan is kept on this phone, and
 * one line says what needs a server, with a button that adds one. Nothing here asks anyone to sign in.
 */
import { appHasNoServer, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { openServerDialog } from './server-setting.ts'

export const KEPT_ON_PHONE = 'Kept on this phone'
export const KEPT_ON_SERVER = 'Kept on your server'

/**
 * Keeps the start screen in step with the server setting, now and each time one is saved. `onChange` is called after
 * each step, for what the page draws itself.
 */
export function followServerState(onChange: () => void = () => {}, doc: Document = document): void {
  const apply = (): void => {
    const none = appHasNoServer()
    doc.documentElement.classList.toggle('scan-no-server', none)
    const subtitle = doc.getElementById('start-subtitle')
    if (subtitle) subtitle.textContent = none ? KEPT_ON_PHONE : KEPT_ON_SERVER
    const note = doc.getElementById('no-server-note')
    if (note) note.hidden = !none
    onChange()
  }
  doc.getElementById('no-server-add')?.addEventListener('click', () => { openServerDialog() })
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, apply)
  apply()
}
