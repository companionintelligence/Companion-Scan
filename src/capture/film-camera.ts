/**
 * Film now's camera (docs/factory/29-footprint-redesign/0014): the clip recorder (./clip-recorder.ts), opened onto a
 * preview before it records, as the film stage (src/ui/fp/film-stage.ts) uses it. No AR session and no pose track: the
 * server works the camera's path out of the video itself.
 */
import { ClipRecorder } from './clip-recorder.ts'
import { extensionForMime, pickClipMimeType } from './clip-validation.ts'
import type { FilmCamera } from '../ui/fp/film-stage.ts'

/**
 * A room's surfaces are what the server matches from frame to frame and Chrome's default for MediaRecorder, 2.5 Mbit/s,
 * smears them at 1080p. About 90 MB a minute: ten minutes stay under the server's 1.5 GB.
 */
export const FILM_BITS_PER_SECOND = 12_000_000

/** Whether this browser can record a video at all. Film now is left out where it can't. */
export function canFilm(): boolean {
  return typeof MediaRecorder !== 'undefined'
    && typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getUserMedia === 'function'
    && pickClipMimeType((type) => MediaRecorder.isTypeSupported(type)) !== null
}

export function filmCamera(): FilmCamera {
  const recorder = new ClipRecorder(null, { videoBitsPerSecond: FILM_BITS_PER_SECOND })
  let said = ''
  let shown: HTMLVideoElement | null = null
  recorder.onStatus = (status) => {
    if (status.state === 'error') said = status.message
  }
  return {
    open: async (preview) => {
      shown = preview
      return await recorder.preview(preview) ? null : said
    },
    record: async (ended) => {
      recorder.onEnded = ended
      // Taken away while the page only showed the picture: opened again, on the same picture.
      if (shown && recorder.cameraGone && !await recorder.preview(shown)) return said
      return await recorder.start() ? null : said
    },
    stop: async () => {
      const clip = await recorder.stop()
      return clip ? { blob: clip.blob, extension: extensionForMime(clip.mimeType), durationMs: clip.durationMs } : null
    },
    release: () => recorder.dispose(),
  }
}
