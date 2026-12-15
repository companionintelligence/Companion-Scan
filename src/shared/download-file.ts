/**
 * Saves a file of the Scan server: a link with the credential its route reads, followed. In the app the WebView hands the
 * address to the system browser, which holds no session, so the link is given its URL token before it is followed
 * (./url-token.ts). A link that is not on the page is never seen by that module's own tap handler.
 */
import { signedMediaUrl } from './url-token.ts'

/** `token` is a world's member token, which only `/worlds/...` paths are given. Without `name`, the server names the file. */
export async function downloadFile(doc: Document, path: string, options: { name?: string, token?: string } = {}): Promise<void> {
  const link = doc.createElement('a')
  link.href = await signedMediaUrl(path, path.startsWith('/worlds/') ? options.token ?? '' : '')
  link.download = options.name ?? ''
  link.click()
}
