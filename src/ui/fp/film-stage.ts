/**
 * Film now (A28, docs/factory/29-footprint-redesign/0014): a Night stage over the Video page. The rear camera fills it,
 * with the hint over it, a red Record button and a timer; Record turns into Stop and the stopped video plays back with
 * Use this video and Film again. Nothing here knows how a video is recorded: the camera is `FilmCamera`, which
 * src/capture/film-camera.ts makes from the clip recorder.
 *
 * Back while it records stops it and shows what was filmed, so a Back by mistake loses nothing. Back again asks first:
 * the film is nowhere else. A recording that ends by itself shows what was filmed too, and says so: the phone takes the
 * camera from an app that has been away for a while. Every id it sets starts with `film-`.
 */
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { timerLabel, timerText } from './camera-copy.ts'
import { confirmSheet } from './confirm.ts'
import { h } from './dom.ts'
import { openPage, type PageHandle } from './page.ts'
import { fpPill } from './pill.ts'
import { showToast } from './toast.ts'
import { FILM_COPY, UPLOAD_COPY } from './upload-copy.ts'

/** What was filmed. */
export interface FilmedVideo {
  blob: Blob
  /** `webm` or `mp4`, as the phone records. */
  extension: string
  durationMs: number
}

export interface FilmCamera {
  /** Shows the camera on `preview` and records nothing. Null, or why it would not open. */
  open(preview: HTMLVideoElement): Promise<string | null>
  /** Starts recording. Null, or why not. `ended` runs if it ends before `stop`, which still gives what was filmed. */
  record(ended: () => void): Promise<string | null>
  /** Ends the recording and lets the camera go. Null when nothing was recorded. */
  stop(): Promise<FilmedVideo | null>
  /** Lets the camera go, whatever it is doing. */
  release(): void
}

export interface FilmStageOptions {
  camera: FilmCamera
  /** Keeps the screen on while it records. */
  wakeLock?: { start(): void, stop(): void }
  use(video: FilmedVideo): void
}

export interface FilmStage {
  readonly element: HTMLElement
  readonly open: boolean
  /** It films, or shows a film that is nowhere else. */
  readonly holdsFilm: boolean
  close(): void
}

type FilmState = 'opening' | 'ready' | 'recording' | 'stopping' | 'review' | 'refused'

export function openFilmStage(doc: Document, options: FilmStageOptions, stack: BackStack = backStack()): FilmStage {
  const { camera } = options
  let state: FilmState = 'opening'
  let filmed: FilmedVideo | null = null
  /** It ended by itself, before Stop. */
  let cut = false
  let filmedUrl: string | null = null
  let startedAt = 0
  let ticker: ReturnType<typeof setInterval> | null = null

  const title = h(doc, 'h1', 'fp-sr-only', { id: 'film-title' }, [FILM_COPY.title])
  const live = h(doc, 'video', 'fp-film-video', { id: 'film-preview', playsinline: '', muted: '', autoplay: '', role: 'img', 'aria-label': FILM_COPY.seen }) as HTMLVideoElement
  live.muted = true
  const played = h(doc, 'video', 'fp-film-video is-filmed', { id: 'film-filmed', playsinline: '', muted: '', loop: '', controls: '', 'aria-label': FILM_COPY.filmed }) as HTMLVideoElement
  played.muted = true
  const hint = h(doc, 'p', 'fp-coach is-glass fp-film-hint', { id: 'film-hint' }, [FILM_COPY.hint])
  const cutLine = h(doc, 'p', 'fp-film-cut', { id: 'film-cut', role: 'status' }, [FILM_COPY.cut])
  const timer = fpPill(doc, { label: timerText(0), kind: 'neutral', glass: true, recording: true })
  timer.id = 'film-timer'
  timer.classList.add('fp-film-timer')
  const timerWord = timer.querySelector('.fp-pill-label') as HTMLElement
  const recordWord = h(doc, 'span', 'fp-rec-label', {}, [FILM_COPY.record])
  const record = h(doc, 'button', 'fp-rec', { type: 'button', id: 'film-record' }, [h(doc, 'span', 'fp-rec-ring', { 'aria-hidden': 'true' }), recordWord])
  record.addEventListener('click', () => {
    if (state === 'recording') void stop()
    else if (state === 'ready') void start()
  })
  const use = fpButton(doc, { label: FILM_COPY.use, kind: 'primary', block: true, onClick: () => {
    const video = filmed
    if (!video) return
    page.close()
    options.use(video)
  } })
  use.id = 'film-use'
  const again = fpButton(doc, { label: FILM_COPY.again, kind: 'secondary', block: true, onClick: () => { void openCamera() } })
  again.id = 'film-again'
  const foot = h(doc, 'div', 'fp-film-foot', { id: 'film-foot' })
  const body = h(doc, 'div', 'fp-film-frame')

  const page: PageHandle = openPage(doc, {
    heading: title,
    body: [title, body],
    pinned: [foot],
    back: { label: FILM_COPY.back },
    surface: 'stage',
    className: 'fp-film',
    // Back while it records is Stop: what was filmed shows and the next Back asks before it goes.
    ask: () => {
      if (state === 'review') {
        return confirmSheet(doc, {
          title: UPLOAD_COPY.discardTitle,
          body: UPLOAD_COPY.discardBody,
          action: UPLOAD_COPY.discard,
          keep: UPLOAD_COPY.keep,
        }, stack)
      }
      if (state !== 'recording' && state !== 'stopping') return true
      if (state === 'recording') void stop()
      return false
    },
    onClose: () => {
      doc.defaultView?.removeEventListener('pagehide', letGo)
      letGo()
      dropFilmed()
    },
  }, stack)
  page.element.id = 'film'

  const letGo = (): void => {
    if (ticker) clearInterval(ticker)
    ticker = null
    options.wakeLock?.stop()
    camera.release()
  }
  doc.defaultView?.addEventListener('pagehide', letGo)

  const dropFilmed = (): void => {
    if (filmedUrl) URL.revokeObjectURL(filmedUrl)
    filmedUrl = null
    played.removeAttribute('src')
  }

  const draw = (): void => {
    const recording = state === 'recording' || state === 'stopping'
    page.element.setAttribute('data-state', state)
    if (state === 'review') {
      body.replaceChildren(...(cut ? [cutLine] : []), played)
      foot.replaceChildren(use, again)
      return
    }
    body.replaceChildren(...[live, recording ? timer : null, hint].filter((part): part is HTMLElement => part !== null))
    record.classList.toggle('is-on', recording)
    recordWord.textContent = recording ? FILM_COPY.stop : FILM_COPY.record
    if (state === 'ready' || state === 'recording') record.removeAttribute('aria-disabled')
    else record.setAttribute('aria-disabled', 'true')
    foot.replaceChildren(record)
  }

  const openCamera = async (): Promise<void> => {
    state = 'opening'
    filmed = null
    dropFilmed()
    draw()
    const refusal = await camera.open(live)
    if (!page.open) {
      camera.release()
      return
    }
    state = refusal === null ? 'ready' : 'refused'
    if (refusal) showToast(doc, { message: refusal, kind: 'warn' })
    draw()
  }

  const start = async (): Promise<void> => {
    state = 'opening'
    draw()
    const refusal = await camera.record(() => {
      if (state === 'recording') void stop(true)
    })
    if (!page.open) {
      camera.release()
      return
    }
    // Empty when the camera was let go while it opened: it doesn't film either.
    if (refusal !== null) {
      state = 'refused'
      if (refusal) showToast(doc, { message: refusal, kind: 'warn' })
      draw()
      return
    }
    state = 'recording'
    startedAt = Date.now()
    options.wakeLock?.start()
    paintTimer()
    ticker = setInterval(paintTimer, 250)
    draw()
  }

  const paintTimer = (): void => {
    const ms = Date.now() - startedAt
    timerWord.textContent = timerText(ms)
    timer.setAttribute('aria-label', timerLabel(ms))
  }

  const stop = async (byItself = false): Promise<void> => {
    state = 'stopping'
    cut = byItself
    if (ticker) clearInterval(ticker)
    ticker = null
    options.wakeLock?.stop()
    draw()
    const video = await camera.stop()
    if (!page.open) return
    if (!video) {
      // Nothing came out of the recorder: the camera opens for another try.
      showToast(doc, { message: FILM_COPY.nothing, kind: 'warn' })
      await openCamera()
      return
    }
    filmed = video
    if (typeof URL.createObjectURL === 'function') {
      filmedUrl = URL.createObjectURL(video.blob)
      played.src = filmedUrl
      void played.play?.()?.catch(() => {})
    }
    state = 'review'
    draw()
    use.focus()
  }

  void openCamera()
  return {
    element: page.element,
    get open() {
      return page.open
    },
    get holdsFilm() {
      return page.open && (state === 'recording' || state === 'stopping' || state === 'review')
    },
    close: () => page.close(),
  }
}
