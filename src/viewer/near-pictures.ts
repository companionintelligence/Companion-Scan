/**
 * The pictures of a long list in an app, which reads each one itself and holds it in memory (src/shared/server-picture.ts).
 * A picture is read once it is within a screen of what the list shows, and let go when it is farther away or the list is
 * closed. Its `<img>` stays the same one while the list is drawn again, so a picture on screen doesn't blink.
 *
 * A browser leaves this to `loading="lazy"`.
 */
import { dropPicture, freePicture, showPicture } from '../shared/server-picture.ts'

interface NearPicture {
  image: HTMLImageElement
  path: string
  /** Set while it is read. */
  reading: AbortController | null
  /** Whether the image was given an answer: the picture, or that it couldn't be read. */
  answered: boolean
}

export interface NearPictures {
  /** The `<img>` for the picture at `path`, which is the one the list had for `key` if it had one. */
  image(key: string, path: string): HTMLImageElement
  /** The list is drawn, and has the images asked for since the last time. The others are let go. */
  drawn(): void
}

/** `scroller` is the box the list scrolls in, and `load` gives a picture's address or null, as `pictureUrl` does. */
export function nearPictures(
  scroller: Element | null,
  load: (path: string, signal: AbortSignal) => Promise<string | null>,
): NearPictures {
  let listed = new Map<string, NearPicture>()
  let next = new Map<string, NearPicture>()
  /** The pictures by what is watched for them: the card round the image, which has its size without a picture. */
  const watched = new WeakMap<Element, NearPicture>()

  const read = (picture: NearPicture): void => {
    if (picture.reading || picture.answered) return
    const { signal } = picture.reading = new AbortController()
    void load(picture.path, signal).catch(() => null).then((url) => {
      if (signal.aborted) return freePicture(url)
      picture.reading = null
      picture.answered = true
      showPicture(picture.image, url)
    })
  }
  const letGo = (picture: NearPicture): void => {
    picture.reading?.abort()
    picture.reading = null
    if (picture.answered) dropPicture(picture.image)
    picture.answered = false
  }

  const watch = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const picture = watched.get(target)
        if (picture) (isIntersecting ? read : letGo)(picture)
      }
    }, { root: scroller, rootMargin: '100% 0px' })
    : null

  return {
    image(key, path) {
      const picture = listed.get(key) ?? { image: document.createElement('img'), path, reading: null, answered: false }
      next.set(key, picture)
      return picture.image
    },
    drawn() {
      for (const [key, picture] of listed) if (!next.has(key)) letGo(picture)
      listed = next
      next = new Map()
      watch?.disconnect()
      for (const picture of listed.values()) {
        if (!watch) {
          read(picture)
          continue
        }
        const box = picture.image.parentElement ?? picture.image
        watched.set(box, picture)
        watch.observe(box)
      }
    },
  }
}
