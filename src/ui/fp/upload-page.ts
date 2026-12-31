/**
 * Video and Photos (A28, docs/factory/29-footprint-redesign/0014): a room's shape from a video or a set of photos, as a
 * page over Home, one page each. It says what the server builds from them and what it doesn't before anything is
 * chosen, takes the video (filmed here or picked) or the photos, names the room and the place and sends them with their
 * bytes and a Cancel (../../capture/ingest-send.ts). A closed picker leaves the page as it was.
 *
 * Nothing is kept on the phone: the page holds the files it was given and a send that waits for a connection waits
 * while the page is open. Every id it sets starts with `upload-`.
 */
import { ingestBytes, type IngestAnswer, type IngestProgress, type IngestRequest, type IngestSend, type SaveTarget } from '../../capture/ingest-send.ts'
import type { Project } from '../../world/types.ts'
import type { LucideName } from '../icons.ts'
import { loginAsks } from '../server-setting.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton, setButtonUnavailable } from './button.ts'
import { confirmSheet } from './confirm.ts'
import { h, iconEl } from './dom.ts'
import { signInCard } from './failure-text.ts'
import { openFilmStage, type FilmCamera, type FilmedVideo, type FilmStage } from './film-stage.ts'
import { sendingLine } from './finish-copy.ts'
import { openMenu } from './menu.ts'
import { fpDetailsCard, fpErrorCard } from './notices.ts'
import { openPage, type PageHandle } from './page.ts'
import { pickFiles } from './pick-files.ts'
import { fpRoomField } from './room-field.ts'
import { fpList, fpRow } from './row.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import { sendTo } from './tripod-copy.ts'
import {
  buildsLine,
  busyServer,
  cantBuild,
  filmName,
  noAnswer,
  photosChosen,
  refusedUpload,
  savesAsLine,
  tooBig,
  UPLOAD_COPY,
  UPLOAD_KIND_COPY,
  videoMeta,
  type UploadKind,
} from './upload-copy.ts'

/** What the picker offers. The server reads these three kinds of photo. */
export const UPLOAD_ACCEPT: Readonly<Record<UploadKind, string>> = { video: 'video/*', photos: 'image/jpeg,image/png,image/webp' }

export interface UploadSent extends SaveTarget {
  answer: Extract<IngestAnswer, { kind: 'sent' }>
}

export interface UploadHost {
  kind: UploadKind
  serverName(): string
  /** Whether the server builds rooms in 3D: false when its report lists no stage ready, null when not known. */
  canBuild(): boolean | null
  /** Whether this phone can scan as you walk. */
  canWalk(): boolean
  /** The place it saves into at first: Home's, or none yet. */
  place(): Project | null
  /** The room it saves into at first, by its name: the one a Room page's Scan again named. None for Home's Video and Photos. */
  room?: string
  /** The place switcher over the page (0009's Change). Resolves with the place picked, or null. */
  pickPlace(current: Project | null): Promise<Project | null>
  /** The room of that name in that place, made now if it has none (0009's save). Null when it couldn't be written. */
  target(place: Project | null, roomName: string): Promise<SaveTarget | null>
  send(request: IngestRequest, onProgress: IngestProgress): IngestSend
  /** Signs an app in again where a login in front of the server asks for it (`loginAsks`). `done` runs once it has. */
  signIn(done: () => void): void
  /** Sent: the room's page opens. */
  sent(result: UploadSent): void
  /** Film now's camera. Left out where this phone can't record a video. */
  film?: () => FilmCamera
  /** Select existing media on headsets without trying to start a separate camera. */
  headsetImport?: boolean
  wakeLock?: { start(): void, stop(): void }
  /** A chosen video's length in ms, or null when the phone can't read it. */
  videoLength?(file: File): Promise<number | null>
  online?: { now(): boolean, on(listener: () => void): () => void }
}

export interface UploadPage {
  readonly element: HTMLElement
  readonly open: boolean
  /** Draws again once the server's report has said what it builds. */
  redraw(): void
  close(): void
}

/** A video's length, read from its own header. A recording with no length in it, or one the phone can't play, has none. */
export function readVideoLength(doc: Document, file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const video = doc.createElement('video')
    const finish = (ms: number | null): void => {
      clearTimeout(timer)
      video.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(ms)
    }
    const timer = setTimeout(() => finish(null), 5_000)
    video.preload = 'metadata'
    video.addEventListener('loadedmetadata', () => finish(Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : null), { once: true })
    video.addEventListener('error', () => finish(null), { once: true })
    video.src = url
  })
}

/** What was chosen: the files, a video's length once read and whether it was filmed here. */
interface Chosen {
  files: File[]
  durationMs: number | null
  filmed: boolean
}

type Ending =
  | { kind: 'too-big' }
  | { kind: 'sign-in' }
  | { kind: 'refused', details: string }
  | { kind: 'no-answer' | 'busy', details: string }

export function openUploadPage(doc: Document, host: UploadHost, stack: BackStack = backStack()): UploadPage {
  const { kind } = host
  const words = UPLOAD_KIND_COPY[kind]
  const server = host.serverName()
  let chosen: Chosen | null = null
  let stage: FilmStage | null = null
  let none = false
  let place: Project | null = host.place()
  let roomName = host.room ?? ''
  let sending: IngestSend | null = null
  /** From the tap on Send until it is sent or has failed: the room is made before the request starts. */
  let busy = false
  /** Counts the sends, so one that was cancelled while its room was being made starts no request. */
  let sendRun = 0
  let waiting = false
  let ending: Ending | null = null
  let savesAs: SheetHandle | null = null
  let unlisten: (() => void) | null = null
  let urls: string[] = []

  const title = h(doc, 'h1', 'fp-t-title fp-upload-title', { id: 'upload-title' }, [words.title])
  const content = h(doc, 'div', 'fp-upload-content', { id: 'upload-content' })
  const page: PageHandle = openPage(doc, {
    heading: title,
    body: [title, content],
    pinned: [h(doc, 'span', '')],
    back: { label: UPLOAD_COPY.back },
    className: 'fp-upload',
    // Back while it sends or waits is Cancel. A video filmed here is nowhere else, so leaving it asks first.
    ask: () => {
      if (busy || waiting) {
        cancel()
        return false
      }
      return chosen?.filmed ? confirmSheet(doc, {
        title: UPLOAD_COPY.discardTitle,
        body: UPLOAD_COPY.discardBody,
        action: UPLOAD_COPY.discard,
        keep: UPLOAD_COPY.keep,
      }, stack) : true
    },
    onClose: () => {
      doc.defaultView?.removeEventListener('beforeunload', onUnload)
      sendRun += 1
      waiting = false
      chosen = null
      sending?.cancel()
      unlisten?.()
      dropPictures()
    },
  }, stack)
  page.element.id = 'upload'
  const pinned = page.element.querySelector('.fp-pinned') as HTMLElement
  // A tab that closes or reloads takes a video filmed here with it.
  const onUnload = (event: BeforeUnloadEvent): void => {
    if (!chosen?.filmed && !stage?.holdsFilm) return
    event.preventDefault()
    event.returnValue = ''
  }
  doc.defaultView?.addEventListener('beforeunload', onUnload)

  // ── Choosing ───────────────────────────────────────────────────────────────
  const dropPictures = (): void => {
    for (const url of urls) URL.revokeObjectURL(url)
    urls = []
  }
  const take = (next: Chosen): void => {
    dropPictures()
    chosen = next
    none = false
    ending = null
    thumb = null
    render()
  }
  const choose = async (): Promise<void> => {
    if (busy) return
    const wanted = kind === 'video' ? 'video/' : 'image/'
    const picked = (await pickFiles(doc, UPLOAD_ACCEPT[kind], kind === 'photos')).filter((file) => file.type.startsWith(wanted))
    if (!page.open || busy) return
    if (picked.length === 0) {
      // Closing the picker keeps what was chosen before it and says so only when there was nothing.
      none = chosen === null
      render()
      return
    }
    const files = kind === 'video' ? picked.slice(0, 1) : picked
    take({ files, durationMs: null, filmed: false })
    if (kind === 'photos' || !host.videoLength) return
    const ms = await host.videoLength(files[0]!).catch(() => null)
    if (ms === null || !page.open || chosen?.files !== files) return
    chosen.durationMs = ms
    render()
  }
  const film = (): void => {
    if (!host.film || busy) return
    stage = openFilmStage(doc, {
      camera: host.film(),
      ...(host.wakeLock ? { wakeLock: host.wakeLock } : {}),
      use: (video: FilmedVideo) => {
        if (!page.open) return
        const file = new File([video.blob], filmName(roomName, video.extension), { type: video.blob.type })
        take({ files: [file], durationMs: video.durationMs, filmed: true })
      },
    }, stack)
  }
  /** The chosen row's Change: the picker, or both of Video's ways where this phone can film. */
  const changeChosen = (anchor: HTMLElement): void => {
    if (!host.film || kind === 'photos') {
      void choose()
      return
    }
    openMenu(doc, anchor, [
      { label: UPLOAD_COPY.filmNow, icon: 'video', run: film },
      { label: words.choose, icon: 'images', run: () => { void choose() } },
    ], stack)
  }

  // ── Saves as ───────────────────────────────────────────────────────────────
  const placeName = (): string => place?.name ?? UPLOAD_COPY.newHome
  /** The room and the place. With `thenSend` it was Send that asked and the sheet's button is Send. */
  const openSavesAs = (thenSend: boolean): void => {
    if (savesAs?.open || busy) return
    let typed = roomName
    let into = place
    const field = fpRoomField(doc, {
      label: UPLOAD_COPY.roomName,
      value: roomName,
      onEdit: (name) => {
        typed = name
        sync()
      },
    })
    field.input.id = 'upload-room-name'
    const label = field.element.querySelector('label')
    label?.setAttribute('for', field.input.id)
    const shownPlace = h(doc, 'span', 'fp-row-main fp-row-title', { id: 'upload-place-name' }, [into?.name ?? UPLOAD_COPY.newHome])
    const change = fpButton(doc, { label: UPLOAD_COPY.change, kind: 'text' })
    change.id = 'upload-change-place'
    change.append(iconEl(doc, 'chevron-right', 20))
    change.addEventListener('click', () => {
      void host.pickPlace(into).then((picked) => {
        if (!page.open || !savesAs?.open || !picked) return
        into = picked
        shownPlace.textContent = picked.name
      })
    })
    const done = fpButton(doc, {
      label: thenSend ? sendTo(server) : UPLOAD_COPY.done,
      kind: 'primary',
      block: true,
      onClick: () => {
        roomName = typed.trim()
        place = into
        savesAs?.close()
        render()
        if (thenSend) void send()
      },
    })
    done.id = 'upload-saves-done'
    const sync = (): void => { setButtonUnavailable(doc, done, thenSend && typed.trim() === '' ? '' : null) }
    sync()
    field.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') field.input.blur()
    })
    savesAs = openSheet(doc, {
      title: UPLOAD_COPY.savesAs,
      body: [
        field.element,
        field.chips,
        h(doc, 'div', 'fp-row no-lead fp-upload-place', {}, [h(doc, 'span', 'fp-row-label', {}, [UPLOAD_COPY.place]), shownPlace, change]),
      ],
      actions: [done],
      className: 'fp-upload-saves-sheet',
      onClose: () => { savesAs = null },
    }, stack)
    savesAs.element.id = 'upload-saves-sheet'
    if (thenSend) field.input.focus()
  }

  // ── Sending ────────────────────────────────────────────────────────────────
  const cancel = (): void => {
    waiting = false
    if (sending) {
      sending.cancel()
      return
    }
    sendRun += 1
    busy = false
    render()
  }
  const wait = (): void => {
    waiting = true
    busy = false
    unlisten ??= host.online?.on(() => {
      if (waiting) void send()
    }) ?? null
    render()
  }
  const send = async (): Promise<void> => {
    if (!page.open || busy || !chosen) return
    if (!roomName.trim()) {
      openSavesAs(true)
      return
    }
    ending = null
    waiting = false
    if (host.online && !host.online.now()) {
      wait()
      return
    }
    busy = true
    const run = (sendRun += 1)
    const { files } = chosen
    const name = roomName.trim()
    const request = (areaId: string | null, projectId: string | null): IngestRequest => ({
      route: kind === 'video' ? '/ingest-video' : '/ingest-photos',
      files: files.map((file) => ({ field: kind === 'video' ? 'video' as const : 'files' as const, file, name: file.name || (kind === 'video' ? 'video.mp4' : 'photo.jpg') })),
      // The room's name goes with the scan, also into a room. An older server names the scan by it. A scan moved out of
      // the room keeps it too. While the scan is in a room of that name it is set aside as the room's (ownScanName,
      // src/world/scan-name.ts), so the scan's page and its Scans rows go by when it was made.
      fields: { name, ...(projectId ? { projectId } : {}), ...(areaId ? { areaId } : {}) },
    })
    const total = ingestBytes(request(null, null))
    sendingBar(0, total)
    render()
    const target = await host.target(place, name)
    if (run !== sendRun) return
    if (!target) {
      const signIn = await loginAsks(0)
      if (run === sendRun) finish(signIn ? { kind: 'sign-in' } : { kind: 'no-answer', details: noAnswer(server) })
      return
    }
    place = target.place
    sending = host.send(request(target.areaId, target.place?.projectId ?? null), sendingBar)
    const answer = await sending.answer
    if (run !== sendRun) return
    sending = null
    if (answer.kind === 'refused' || answer.kind === 'not-answering') {
      const signIn = await loginAsks(answer.status)
      if (run !== sendRun) return
      if (signIn) {
        finish({ kind: 'sign-in' })
        return
      }
    }
    switch (answer.kind) {
      case 'sent':
        busy = false
        // Sent, so Back has nothing to ask about.
        chosen = null
        page.close()
        host.sent({ place: target.place, areaId: target.areaId, answer })
        return
      case 'cancelled':
        busy = false
        if (page.open) render()
        return
      case 'too-big':
        finish({ kind: 'too-big' })
        return
      case 'busy':
        finish({ kind: 'busy', details: 'HTTP 503' })
        return
      case 'refused':
        finish({ kind: 'refused', details: answer.error ?? `HTTP ${answer.status}` })
        return
      case 'not-answering':
        // Nothing was taken and the phone is offline: it goes by itself when the phone is back online.
        if (!answer.reached && host.online && !host.online.now()) wait()
        else finish({ kind: 'no-answer', details: answer.error ?? (answer.status ? `HTTP ${answer.status}` : noAnswer(server)) })
    }
  }
  const finish = (next: Ending): void => {
    busy = false
    ending = next
    if (page.open) render()
  }

  const fill = h(doc, 'i', '')
  const bar = h(doc, 'div', 'fp-progress', { role: 'progressbar', 'aria-labelledby': 'upload-sending', 'aria-valuemin': '0' }, [fill])
  const barLine = h(doc, 'p', 'fp-progress-meta', { id: 'upload-sending' })
  const sendingBar = (sent: number, total: number): void => {
    const line = sendingLine(server, sent, total)
    fill.style.width = total > 0 ? `${(Math.min(sent, total) / total) * 100}%` : '0%'
    bar.setAttribute('aria-valuemax', String(total))
    bar.setAttribute('aria-valuenow', String(Math.min(sent, total)))
    bar.setAttribute('aria-valuetext', line.slice(line.indexOf('. ') + 2))
    barLine.textContent = line
  }

  // ── Drawing ────────────────────────────────────────────────────────────────
  const section = (text: string): HTMLElement => h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [text])
  const picture = (file: File): string | null => {
    if (typeof URL.createObjectURL !== 'function') return null
    const url = URL.createObjectURL(file)
    urls.push(url)
    return url
  }
  /** The chosen row's picture, drawn once for a choice: a video's first frame, or four of the photos. */
  let thumb: HTMLElement | null = null
  const chosenThumb = (files: readonly File[]): HTMLElement => {
    if (thumb) return thumb
    thumb = h(doc, 'span', `fp-upload-thumb is-${kind}`, { role: 'img', 'aria-label': words.thumb })
    if (kind === 'video') {
      const url = picture(files[0]!)
      const frame = h(doc, 'video', '', { muted: '', playsinline: '', preload: 'metadata', tabindex: '-1', 'aria-hidden': 'true' }) as HTMLVideoElement
      frame.muted = true
      // A frame just inside the video: at 0 a phone draws nothing until it plays.
      if (url) frame.src = `${url}#t=0.1`
      thumb.append(frame)
      return thumb
    }
    const step = Math.max(1, Math.floor(files.length / 4))
    for (const file of files.filter((_, i) => i % step === 0).slice(0, 4)) {
      const url = picture(file)
      const img = h(doc, 'img', '', { alt: '', 'aria-hidden': 'true' }) as HTMLImageElement
      if (url) img.src = url
      thumb.append(img)
    }
    return thumb
  }
  const lineItem = (icon: LucideName, text: string): HTMLElement => h(doc, 'li', '', {}, [iconEl(doc, icon), h(doc, 'span', '', {}, [text])])

  function render(): void {
    const off = host.canBuild() === false
    const intro = host.headsetImport && kind === 'video'
      ? 'Choose a saved video that shows the floor, walls and ceiling. Include furniture from both sides.'
      : words.intro
    const parts: HTMLElement[] = [h(doc, 'p', 'fp-t-body fp-upload-intro', { id: 'upload-intro' }, [intro])]
    if (off) parts.push(h(doc, 'p', 'fp-upload-note', { id: 'upload-cant-build' }, [cantBuild(kind, server)]))
    if (!chosen) {
      const ways: HTMLButtonElement[] = []
      const filming = kind === 'video' && host.film !== undefined
      if (filming) {
        const button = fpButton(doc, { label: UPLOAD_COPY.filmNow, kind: 'primary', icon: 'video', block: true, onClick: film })
        button.id = 'upload-film'
        ways.push(button)
      }
      const button = fpButton(doc, { label: words.choose, kind: filming ? 'secondary' : 'primary', icon: 'images', block: true, onClick: () => { void choose() } })
      button.id = 'upload-choose'
      ways.push(button)
      if (off) for (const way of ways) setButtonUnavailable(doc, way, '')
      parts.push(h(doc, 'div', 'fp-upload-source', {}, ways))
      if (none) parts.push(h(doc, 'p', 'fp-upload-note', { id: 'upload-none', role: 'status' }, [words.none]))
    }
    // Nothing can be chosen or sent: what it would give isn't true here.
    if (off && !chosen) {
      content.replaceChildren(...parts)
      drawPinned()
      return
    }
    parts.push(section(words.before), h(doc, 'ul', 'fp-upload-gives', { id: 'upload-gives' }, [
      lineItem('check', buildsLine(kind, server)),
      lineItem('x', UPLOAD_COPY.limit),
      lineItem('footprints', host.headsetImport
        ? 'If your headset has no file picker, import from a phone or computer connected to the same server.'
        : host.canWalk() ? UPLOAD_COPY.walk : words.noWalk),
    ]))

    const held = busy || waiting
    const changeSaves = fpButton(doc, { label: UPLOAD_COPY.change, kind: 'text', onClick: () => openSavesAs(false) })
    changeSaves.id = 'upload-change-saves'
    changeSaves.append(iconEl(doc, 'chevron-right', 20))
    changeSaves.setAttribute('aria-label', `${UPLOAD_COPY.change}, ${UPLOAD_COPY.savesAs}`)
    if (held) changeSaves.setAttribute('aria-disabled', 'true')
    const saves = fpRow(doc, { title: savesAsLine(roomName, placeName()), trailing: { kind: 'control', element: changeSaves } })
    saves.id = 'upload-saves'
    saves.classList.add('fp-upload-saves')
    parts.push(section(UPLOAD_COPY.savesAs), fpList(doc, [saves], UPLOAD_COPY.savesAs))

    if (chosen) {
      const { files, durationMs } = chosen
      const change = fpButton(doc, { label: UPLOAD_COPY.change, kind: 'text' })
      change.id = 'upload-change-chosen'
      change.setAttribute('aria-label', `${UPLOAD_COPY.change}, ${UPLOAD_COPY.chosen}`)
      change.addEventListener('click', () => changeChosen(change))
      if (held) change.setAttribute('aria-disabled', 'true')
      const row = fpRow(doc, {
        title: kind === 'video' ? files[0]!.name : photosChosen(files.length),
        ...(kind === 'video' ? { secondary: videoMeta(durationMs, files[0]!.size) } : {}),
        thumb: chosenThumb(files),
        trailing: { kind: 'control', element: change },
      })
      row.id = 'upload-chosen'
      row.classList.add('fp-upload-chosen')
      parts.push(section(UPLOAD_COPY.chosen), fpList(doc, [row], UPLOAD_COPY.chosen))
      if (ending?.kind === 'too-big') {
        const card = fpErrorCard(doc, { message: tooBig(kind, server), tone: 'error' })
        card.id = 'upload-too-big'
        parts.push(card)
      }
    }
    content.replaceChildren(...parts)
    drawPinned()
  }

  const cancelButton = fpButton(doc, { label: UPLOAD_COPY.cancel, kind: 'text', onClick: () => cancel() })
  cancelButton.id = 'upload-cancel'

  const drawPinned = (): void => {
    const pins: HTMLElement[] = []
    if (busy) {
      pins.push(barLine, h(doc, 'div', 'fp-upload-bar', {}, [bar, cancelButton]))
    } else if (waiting) {
      pins.push(h(doc, 'div', 'fp-upload-bar', {}, [h(doc, 'p', 'fp-progress-meta', { id: 'upload-waiting', role: 'status' }, [UPLOAD_COPY.waiting]), cancelButton]))
    } else if (chosen && ending?.kind !== 'too-big') {
      if (ending?.kind === 'sign-in') {
        const card = signInCard(doc, async () => {
          // Signing in can replace this account and close the upload. A film
          // made here has no copy in the user's photo library.
          if (chosen?.filmed && !await confirmSheet(doc, {
            title: UPLOAD_COPY.discardTitle,
            body: UPLOAD_COPY.signInBody,
            action: UPLOAD_COPY.signInAction,
            keep: UPLOAD_COPY.keep,
          }, stack)) return
          if (page.open) host.signIn(() => {
            if (!page.open) return
            ending = null
            render()
          })
        }, chosen.filmed ? UPLOAD_COPY.signInBody : UPLOAD_COPY.chooseAgain)
        card.id = 'upload-sign-in'
        pins.push(card)
      } else if (ending) {
        const again = ending.kind !== 'refused'
        const card = fpDetailsCard(doc, {
          message: ending.kind === 'refused' ? refusedUpload(kind, server) : ending.kind === 'busy' ? busyServer(server) : noAnswer(server),
          details: ending.details,
          words: UPLOAD_COPY,
          ...(again ? { tryAgain: () => { void send() } } : {}),
        })
        card.element.id = `upload-${ending.kind}`
        pins.push(card.element)
      } else {
        const button = fpButton(doc, { label: sendTo(server), kind: 'primary', block: true, onClick: () => { void send() } })
        button.id = 'upload-send'
        if (host.canBuild() === false) setButtonUnavailable(doc, button, '')
        pins.push(button)
      }
    }
    pinned.classList.toggle('is-sending', busy || waiting)
    pinned.hidden = pins.length === 0
    pinned.replaceChildren(...pins)
  }

  render()
  return {
    element: page.element,
    get open() {
      return page.open
    },
    redraw: () => {
      if (page.open && !busy) render()
    },
    close: () => page.close(),
  }
}
