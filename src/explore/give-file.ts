import { saveFile } from '../shared/save-file.ts'
import { DOWNLOAD_COPY } from '../ui/fp/share-copy.ts'

/**
 * Saves `file`, or shares it from a phone app, and says in `status` what became of it, unless `signal` came first.
 * `tooLarge` is what it says of a file over the size a phone app can share.
 */
export async function giveFile(name: string, file: Blob, status: HTMLElement, tooLarge: string, signal?: AbortSignal): Promise<void> {
  const said = await saveFile(document, name, file, signal).then(
    // A phone app's share sheet says itself what became of the file.
    (saved) => saved === 'saving' ? DOWNLOAD_COPY.started : '',
    (error: unknown) => error instanceof RangeError ? tooLarge : DOWNLOAD_COPY.notShared,
  )
  if (!signal?.aborted) status.textContent = said
}
