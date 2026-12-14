/**
 * The scanner in a phone app with no Scan server (appHasNoServer, src/shared/api-base.ts). The controls that only work
 * with one are hidden (.needs-server, public/styles/app.css), and Home says there is no server yet, with Connect
 * (src/ui/fp/home.ts). Nothing here asks anyone to sign in.
 */
import { appHasNoServer, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'

/**
 * Keeps the page in step with the server setting, now and each time one is saved. `onChange` is called after each
 * step, for what the page draws itself.
 */
export function followServerState(onChange: () => void = () => {}, doc: Document = document): void {
  const apply = (): void => {
    doc.documentElement.classList.toggle('scan-no-server', appHasNoServer())
    onChange()
  }
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, apply)
  apply()
}
