/** Copies `text` and says so. Where the browser refuses, the hand-copy field opens under `after` (src/ui/copy-text.ts). */
import { copyText } from '../copy-text.ts'
import { showToast } from './toast.ts'

/** The text is drawn blurred in that field: everything the kit copies this way is a link or a setup that holds a key. */
export async function copyAndSay(doc: Document, text: string, after: HTMLElement, said: string): Promise<void> {
  const outcome = await copyText(text, { after, secret: true })
  if (outcome === 'copied') showToast(doc, { message: said, kind: 'ok' })
}
