/**
 * A picture of the Scan server's, as an address an `<img>` or a texture can load.
 *
 * In a browser it is the server's own address, and the session is a cookie that goes with the request. An image sends no
 * header, which is where a native shell's sign-in is (`needsShellFetch`, src/shared/api-base.ts). So a shell fetches the
 * picture and shows it from a `blob:` address.
 *
 * A `blob:` address keeps the whole file in memory until it is revoked, and an image that has loaded holds a copy of its
 * own. So `showPicture` revokes the address as soon as the image is done with it, `dropPicture` takes a picture out of
 * its image, and whoever ends up not showing one gives it back with `freePicture`.
 */
import { addAccessToken, mediaUrl } from './access-token.ts'
import { apiCredentials, needsShellFetch } from './api-base.ts'

/** The picture at `url`, read with the page's fetch, as a `blob:` address. Null when it couldn't be read or `signal` stopped it. */
export async function fetchPicture(url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    // The sign-in is for the Scan server alone, so a redirect is a failure and is not followed.
    const response = await fetch(url, { credentials: apiCredentials(), redirect: 'error', ...(signal ? { signal } : {}) })
    if (!response.ok) return null
    const picture = await response.blob()
    return signal?.aborted ? null : URL.createObjectURL(picture)
  } catch {
    return null
  }
}

/**
 * The address to show the picture at the server path `path` from, or null when it couldn't be read. `accessToken` is the
 * world member's token the page was opened with (src/shared/access-token.ts).
 */
export async function pictureUrl(path: string, accessToken: string, signal?: AbortSignal): Promise<string | null> {
  const url = addAccessToken(path, accessToken)
  return needsShellFetch(url) ? await fetchPicture(url, signal) : mediaUrl(path, accessToken)
}

/** Frees a picture nothing shows. Only a `blob:` address holds one. */
export function freePicture(url: string | null | undefined): void {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
}

/** The `blob:` address an image was given and has not read yet. */
const unread = new WeakMap<HTMLImageElement, string>()

function release(image: HTMLImageElement): void {
  freePicture(unread.get(image))
  unread.delete(image)
}

const read = (event: Event): void => release(event.currentTarget as HTMLImageElement)

/**
 * Shows the picture at `url` in `image`. Null, for one that couldn't be read, leaves the image as a browser leaves one
 * that didn't load: it fires `error` and its alt text stands there.
 */
export function showPicture(image: HTMLImageElement, url: string | null): void {
  release(image)
  if (url?.startsWith('blob:')) {
    unread.set(image, url)
    // The same listener each time, so an image shown again and again has it once.
    image.addEventListener('load', read)
    image.addEventListener('error', read)
  }
  image.src = url ?? ''
}

/** Takes the picture out of `image`, which frees what it held. */
export function dropPicture(image: HTMLImageElement): void {
  release(image)
  image.removeAttribute('src')
}
