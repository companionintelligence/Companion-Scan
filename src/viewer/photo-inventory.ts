/**
 * The editor's Photos list and photo screen (wave 25 ticket 0004, wave 30 ticket 0005): the photos a scan was captured
 * from and one of them over the view, as big as the space allows, with the names of the things it shows on it. A name
 * opens the thing in the right panel with the photo still there (./picked-panel.ts), which also says what is in the photo.
 *
 * A name is not stored here. It is the object's own fields, kept as EditPatches in the Place's world file. This module
 * reads them off the object nodes the editor has already resolved (applyStoredPatches). An edit made anywhere calls
 * `refresh` here, so it shows on the photo.
 *
 * Markers on the photos are projected, even when a tag cites its original frame. We use each object's position, the photo's
 * pose and pinhole (src/shared/frame-projection.ts). There is no occlusion test, so a thing behind a wall that is in
 * the camera's field of view counts as seen.
 *
 * A click on the photo where no marker is tags what is there (ticket 0007): the host follows the photo's ray to the
 * scan's mesh (`pointAt`), the viewer marks the spot with its distance, and the host asks for the name and adds the
 * object the way the Add object tool does (`addTag`, an EditPatch.create placed from 'editor-photo').
 */
import { frameHandoff } from './spatial-photo.ts'
import * as THREE from 'three'
import type { FactSource, FrameObservation, Vec3 } from '../world/types.ts'
import { isNativeShell } from '../shared/api-base.ts'
import { frameImageCorners, framePosed, framesSeeing, projectToFrame, type FramePixel } from '../shared/frame-projection.ts'
import { cameraHeadingDeg } from '../shared/pose-math.ts'
import { dropPicture, freePicture, showPicture } from '../shared/server-picture.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import { nearPictures } from './near-pictures.ts'
import { placeRoomMarks } from './room-marks.ts'
import { OTHER_LABEL, TAG_MENU, thingCategoryFor, type ThingCategory } from '../shared/thing-categories.ts'

/** A scan the Photos tab lists: its frames, and the root its objects and frames hang from. */
export interface PhotoScan {
  scanId: string
  sessionId?: string | null
  name: string
  /** The room it is in, as the panel names it. */
  room: string
  root: THREE.Object3D
  frames: readonly FrameObservation[]
}

/** An object of a scan, as the photos see it. */
export interface PhotoObject {
  node: THREE.Object3D
  id: string
  label: string
  /** Its `category` fact as resolved (a person's, else the scan's), any spelling. */
  category: string | null
  /** Whose that category is: 'user' when a person set it, else the scan's ('vision', 'measured'). Null with none. */
  categorySource: FactSource | null
  /** The AI isn't sure what it is and nobody has said. */
  unsure: boolean
}

/** The open photo, for the right panel. */
export interface PhotoPage {
  frameId: string
  /** Which of the scan's photos it is, from 1, of how many. */
  number: number
  count: number
  scanId: string
  room: string
  /** The things in it, nearest first. */
  things: PhotoObject[]
  positioned: boolean
  /** Where and when it was taken, in numbers. */
  taken: string
  /** How far it is faded into the 3D view behind it, 0 to 0.9. */
  fade: number
  /** Closes it and looks from where it was taken. */
  look(): void
  setFade(value: number): void
}

/** One object in one photo. */
export interface PhotoTag {
  object: PhotoObject
  pixel: FramePixel
}

/** What the editor gives the Photos tab. */
export interface PhotoInventoryHost {
  scans(): PhotoScan[]
  /** The scans of the room the editor is in, or null for every scan of the place. */
  listedScans(): ReadonlySet<string> | null
  /**
   * Whether the list is on screen (its tab is open). A list that is not is drawn when its tab opens, not on every edit:
   * drawing it projects every object into every photo and builds a card per photo.
   */
  listShown(): boolean
  objects(scanId: string): PhotoObject[]
  /**
   * A server path (`/sessions/…/kf-NNNNN.jpg`) as an address an image can load, or null when it couldn't be read
   * (src/shared/server-picture.ts). `signal` stops a read nobody waits for.
   */
  photoUrl(rgbUrl: string, signal?: AbortSignal): Promise<string | null>
  /** Whether names can be added. */
  canEdit(): boolean
  /** The picked thing's id, whose name stays bright on the photo. */
  pickedId(): string | null
  /** A name on the photo was pressed. */
  openThing(node: THREE.Object3D): void
  /** Put the 3D camera where the photo was taken. */
  viewFrom(scanId: string, frame: FrameObservation): void
  /** Private automated comparison of a photo and its reconstructed view. */
  review?(scanId: string, frame: FrameObservation): void
  canReview?(): boolean
  /** The same, with the 3D view behind the photo lined up with it, so one can be faded into the other. `stage` is the photo on the page. */
  compare(scanId: string, frame: FrameObservation, stage: HTMLElement): void
  /** A photo was chosen from the list: what was picked before is let go. */
  chosen(): void
  /** The open photo changed (null: closed), for the 3D view's highlight and the right panel. */
  frameShown(scanId: string | null, frameId: string | null): void
  /**
   * Where the photo's ray through its pixel (u, v) meets the scan's mesh, in the scan frame, and how far that is from
   * the camera; or, when nothing of the mesh is near enough along it, why not, in words.
   */
  pointAt(scanId: string, frame: FrameObservation, u: number, v: number): { position: Vec3; distanceM: number } | { problem: string }
  /**
   * Asks for a name and adds an object there (`where` finishes the form's title). Resolves what happened in words and
   * the new object's id, or null when the person cancelled.
   */
  addTag(scanId: string, position: Vec3, where: string): Promise<{ message: string; objectId: string | null } | null>
}

/** A thing's position in its scan frame, where the frames' poses are. */
export function scanPosition(node: THREE.Object3D, root: THREE.Object3D): Vec3 {
  root.updateMatrixWorld(true)
  const local = root.worldToLocal(node.getWorldPosition(new THREE.Vector3()))
  return { x: local.x, y: local.y, z: local.z }
}

/** The objects a photo shows, nearest first. */
export function tagsInFrame(frame: FrameObservation, objects: ReadonlyArray<PhotoObject & { position: Vec3 }>): PhotoTag[] {
  const tags: PhotoTag[] = []
  for (const object of objects) {
    const pixel = projectToFrame(frame, object.position)
    if (pixel) tags.push({ object, pixel })
  }
  return tags.sort((a, b) => a.pixel.depthM - b.pixel.depthM)
}

/** Whose an object's category is, in words: a person's, or the one its scan gave. */
export function categoryWhose(object: Pick<PhotoObject, 'categorySource'>): string {
  return object.categorySource === 'user' ? 'Set by a person' : 'From the scan'
}

/** A tag's Memory category: its own, else (marked as a suggestion) the one its name implies, else null. */
export function categoryOf(object: Pick<PhotoObject, 'label' | 'category'>): { category: ThingCategory; suggested: boolean } | null {
  const own = thingCategoryFor(object.category)
  if (own) return { category: own, suggested: false }
  const implied = thingCategoryFor(object.label)
  return implied ? { category: implied, suggested: true } : null
}

/**
 * The TAG_MENU group a tag's editor opens on: the one a person opened last for this object (`chosen`, an index), else
 * its category's (its own, else the one its name implies), else the group its label is filed under, else the first.
 */
export function openTagGroup(object: Pick<PhotoObject, 'label' | 'category'>, chosen: number | null = null): number {
  if (chosen !== null && chosen >= 0 && chosen < TAG_MENU.length) return chosen
  const category = categoryOf(object)?.category ?? null
  const byCategory = category ? TAG_MENU.findIndex((group) => group.category === category) : -1
  if (byCategory >= 0) return byCategory
  const byLabel = TAG_MENU.findIndex((group) => object.label !== OTHER_LABEL && group.labels.includes(object.label))
  return byLabel >= 0 ? byLabel : 0
}

/** The keyframe number in a frame id (`<sessionId>-NNNNN`), or null. */
export function frameNumber(frameId: string): number | null {
  const match = /-(\d+)$/.exec(frameId)
  return match ? Number(match[1]) : null
}

/** Only a recorded frame reference within this scan can identify a source.
 * Capture counters (including captureObservations[].captureIndex) belong
 * to the detection stream. They are not server keyframe indexes. */
export function recordedPhoto(scan: Pick<PhotoScan, 'scanId' | 'sessionId' | 'frames'>, data: Record<string, unknown>) {
  const { frameId, frameIndex, keyframeIndex } = data
  const index = frameIndex ?? keyframeIndex
  if (frameIndex != null && keyframeIndex != null && frameIndex !== keyframeIndex) return
  if (index != null && (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)) return
  const indexedId = scan.sessionId && index != null ? scan.sessionId + '-' + String(index).padStart(5, '0') : null
  if (frameId != null && indexedId && frameId !== indexedId) return
  const id = frameId ?? indexedId
  if (!id || typeof id !== 'string') return
  const found = scan.frames.filter(frame => frame.scanId === scan.scanId && frame.frameId === id)
  return found.length === 1 ? found[0] : undefined
}

interface Elements {
  /** The Photos tab's list. */
  list: HTMLElement
  /** One line above it: how many photos, and the filter. */
  summary: HTMLElement
  /** The tag filter input. */
  filter: HTMLInputElement
  /** The photo viewer panel. */
  viewer: HTMLElement
  /** The box the list scrolls in. */
  scroller?: HTMLElement | null
}

interface OpenPhoto {
  scanId: string
  frameId: string
  /** A tag being placed by a click on the photo, while its name is asked: the pixel, and how far from the camera. */
  pending?: { u: number; v: number; distanceM: number }
  /** What the last click on the photo did, or why it did nothing. */
  note?: string
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

const metres = (value: number) => `${value.toFixed(2)} m`

/** The Photos tab and photo viewer, bound to the editor through `host`. */
/**
 * How long a photo stays while the walk plays, from the time between it and the one before: four times as fast as it was
 * walked, and never so fast that a photo can't be seen or so slow that a pause in the walk looks like the end.
 */
export function playGap(betweenMs: number): number {
  return Number.isFinite(betweenMs) ? Math.min(700, Math.max(250, betweenMs / 4)) : 250
}

export function createPhotoInventory(host: PhotoInventoryHost, elements: Elements) {
  let open: OpenPhoto | null = null
  /** How far the open photo is faded into the view behind it. The next one starts solid, unless the walk is playing. */
  let fade = 0
  /** Narrow the list to photos showing this object (a 3D selection), or to labels matching the filter text. */
  let focus: { scanId: string; objectId: string; label: string; evidence: boolean } | null = null
  /** The list's pictures in an app, which holds in memory what it shows. */
  const near = isNativeShell() ? nearPictures(elements.scroller ?? null, (path, signal) => host.photoUrl(path, signal)) : null
  /** The open photo's picture. */
  let picture: {
    image: HTMLImageElement
    reading: AbortController
    action: HTMLButtonElement
    status: HTMLSpanElement
    hint: string
  } | null = null

  /** The walk is playing: its photos one after another, each from where it was taken. */
  let playing: AbortController | null = null
  /** The next photo's picture, read before it is turned to, so the walk doesn't blink. */
  let ahead: { frame: FrameObservation; url: string | null } | null = null

  function stopPlaying(): void {
    playing?.abort()
    playing = null
    freePicture(ahead?.url)
    ahead = null
  }

  /**
   * Plays the scan's photos in the order they were taken, from the open one, or from the first once the last is open.
   * One faded into the 3D view stays so, and the view behind follows each photo's camera.
   */
  async function play(): Promise<void> {
    stopPlaying()
    const from = opened()
    if (!from) return
    const run = new AbortController()
    const { signal } = run
    playing = run
    const { scanId, frames } = from.scan
    renderViewer()
    for (let i = from.index + 1 < frames.length ? from.index + 1 : 0; i < frames.length; i++) {
      const before = frames[i - 1]
      const frame = frames[i]!
      const [url] = await Promise.all([
        host.photoUrl(frame.rgbUrl, signal).then(async (read) => {
          // Decoded before it is shown. One that can't be read is passed over by the next.
          if (read && !signal.aborted) await Object.assign(new Image(), { src: read }).decode().catch(() => {})
          return read
        }),
        new Promise((resolve) => setTimeout(resolve, playGap(before ? frame.timestamp - before.timestamp : 0))),
      ])
      if (signal.aborted) { freePicture(url); return }
      ahead = { frame, url }
      turnTo(scanId, frame.frameId, fade)
      const here = opened()
      if (!here) return
      const stage = elements.viewer.querySelector<HTMLElement>('.pv-stage')
      if (fade > 0 && stage && framePosed(frame) && frameImageCorners(frame, 1) !== null) host.compare(scanId, frame, stage)
    }
    stopPlaying()
    if (open) renderViewer()
  }

  function dropOpenPicture(): void {
    if (!picture) return
    picture.reading.abort()
    dropPicture(picture.image)
    picture = null
  }

  const objectsWithPositions = (scan: PhotoScan) =>
    host.objects(scan.scanId).map((object) => ({ ...object, position: scanPosition(object.node, scan.root) }))

  function matchesFilter(tags: PhotoTag[]): boolean {
    const text = elements.filter.value.trim().toLowerCase()
    if (!text) return true
    return tags.some((tag) => tag.object.label.toLowerCase().includes(text) || (thingCategoryFor(tag.object.category) ?? '').toLowerCase().includes(text))
  }

  function render(): void {
    const list = elements.list
    list.replaceChildren()
    const listed = host.listedScans()
    const scans = host.scans().filter((scan) => scan.frames.length > 0 && (!listed || listed.has(scan.scanId) || focus?.scanId === scan.scanId))
    let recorded = false
    let shown = 0
    let total = 0
    const groups = new Map<string, { count: number; grid: HTMLElement }>()
    for (const scan of scans) {
      const objects = objectsWithPositions(scan)
      let frames: Array<{ frame: FrameObservation; tags: PhotoTag[] }> = scan.frames.map((frame) => ({ frame, tags: tagsInFrame(frame, objects) }))
      total += frames.length
      if (focus) {
        if (focus.scanId !== scan.scanId) continue
        const target = objects.find((object) => object.id === focus!.objectId)
        const original = focus.evidence && target && recordedPhoto(scan, target.node.userData)
        if (original) {
          recorded = true
          frames = frames.filter(entry => entry.frame === original)
        } else {
          const seeing = target ? framesSeeing(scan.frames.filter(frame => frame.scanId === scan.scanId), target.position) : []
          const order = new Map(seeing.map((sighting, i) => [sighting.frame, i]))
          frames = frames.filter(entry => order.has(entry.frame)).sort((a, b) => order.get(a.frame)! - order.get(b.frame)!)
        }
      }
      frames = frames.filter((entry) => matchesFilter(entry.tags))
      if (frames.length === 0) continue
      shown += frames.length

      // A room's scans are one group: people look for a photo by where it was taken.
      const group = groups.get(scan.room) ?? { count: 0, grid: el('div', 'photo-grid') }
      groups.set(scan.room, group)
      group.count += frames.length
      for (const { frame, tags } of frames) group.grid.append(photoCard(scan, frame, tags))
    }
    for (const [name, { count, grid }] of groups) {
      const heading = el('p', 'ed-group')
      heading.append(el('span', '', name), el('span', '', String(count)))
      const section = el('section')
      section.setAttribute('aria-label', name)
      section.append(heading, grid)
      list.append(section)
    }
    near?.drawn()

    elements.summary.replaceChildren()
    if (focus) {
      const all = el('button', 'ed-btn is-text is-small', 'Show all')
      all.type = 'button'
      all.addEventListener('click', () => { focus = null; render() })
      const description = recorded ? `Recorded photo for ${focus.label} · Markers are projected`
        : `Possible views of ${focus.label} · Projected from the current tag position`
      elements.summary.append(el('span', '', description), all)
    } else {
      elements.summary.textContent = shown === total || shown === 0 ? '' : `${shown} of ${total} photos`
    }
    if (shown === 0) {
      list.append(el('p', 'ed-say', total === 0
        ? 'No photos here. A scan made on a phone brings its photos with it.'
        : focus ? `No matching views for ${focus.label}.` : 'No photo shows a thing with that name.'))
    }
  }

  function photoCard(scan: PhotoScan, frame: FrameObservation, tags: PhotoTag[]): HTMLElement {
    const card = el('button', 'photo-card')
    card.type = 'button'
    card.dataset['frameId'] = frame.frameId
    if (open?.frameId === frame.frameId) card.classList.add('active')
    const image = near?.image(`${scan.scanId} ${frame.frameId}`, frame.rgbUrl) ?? el('img')
    image.decoding = 'async'
    if (!near) {
      image.loading = 'lazy'
      void host.photoUrl(frame.rgbUrl).then((url) => showPicture(image, url))
    }
    const names = [...new Set(tags.map((tag) => thingTitle(tag.object.label)))]
    card.title = names.length ? names.join(', ') : 'Nothing named in this photo'
    image.alt = `Photo ${frameNumber(frame.frameId) ?? ''}. ${card.title}`
    card.append(image)
    card.addEventListener('click', () => {
      host.chosen()
      show(scan.scanId, frame.frameId)
    })
    return card
  }

  function show(scanId: string, frameId: string): void {
    stopPlaying()
    turnTo(scanId, frameId, 0)
  }

  function turnTo(scanId: string, frameId: string, faded: number): void {
    open = { scanId, frameId }
    fade = faded
    host.frameShown(scanId, frameId)
    renderViewer()
    for (const card of elements.list.querySelectorAll<HTMLElement>('.photo-card')) {
      card.classList.toggle('active', card.dataset['frameId'] === frameId)
    }
  }

  function close(): void {
    stopPlaying()
    if (!open && elements.viewer.hidden) return
    open = null
    fade = 0
    dropOpenPicture()
    elements.viewer.hidden = true
    elements.viewer.replaceChildren()
    host.frameShown(null, null)
    for (const card of elements.list.querySelectorAll('.photo-card.active')) card.classList.remove('active')
  }

  function renderViewer(): void {
    const viewer = elements.viewer
    const here = opened()
    if (!open || !here) { close(); return }
    const { scan, index, frame, tags } = here
    const positioned = framePosed(frame) && frameImageCorners(frame, 1) !== null
    // Read before anything is taken out: a name that had the keyboard is gone once the stage is drawn again.
    const focused = viewer.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null

    viewer.hidden = false
    // Drawn again for a thing picked or renamed: the picture itself stays, so it does not blink.
    const kept = viewer.querySelector<HTMLImageElement>(`.pv-stage img[data-frame="${CSS.escape(frame.frameId)}"]`)
    const reuse = kept && kept.dataset['scanId'] === scan.scanId && picture?.image === kept
    const image = reuse ? kept : el('img')
    if (!reuse || !picture) {
      image.dataset['scanId'] = scan.scanId
      image.dataset['frame'] = frame.frameId
      dropOpenPicture()
      // Clipboard writes may outlive a redraw. Keep the control and live region
      // with their image, so a late completion cannot update a different frame.
      const status = el('span', 'ed-say pv-note')
      status.setAttribute('role', 'status')
      const reading = new AbortController()
      const { signal } = reading
      picture = { image, reading, status, hint: '', action: frameHandoff(image, status, signal) }
      if (ahead?.frame === frame) {
        showPicture(image, ahead.url)
        ahead = null
      } else void host.photoUrl(frame.rgbUrl, signal).then((url) => {
        if (signal.aborted) freePicture(url)
        else showPicture(image, url)
      })
      image.addEventListener('click', (event) => {
        const box = stage.getBoundingClientRect()
        if (!positioned || !host.canEdit() || box.width <= 0 || box.height <= 0) return
        const u = ((event.clientX - box.left) / box.width) * frame.intrinsics.width
        const v = ((event.clientY - box.top) / box.height) * frame.intrinsics.height
        void tagAt(scan, frame, u, v)
      })
    }
    image.alt = `Photo ${index + 1} of ${scan.frames.length}`
    // A click adds a thing only for somebody who may change the place: the rest are told which photo it is.
    image.title = positioned && host.canEdit() ? 'Click something with no name to add it' : image.alt

    // The photo and a name where each thing it shows lands. The rest step back while one is picked.
    const picked = host.pickedId()
    const stage = (reuse ? image.parentElement : null) ?? el('div', 'pv-stage')
    stage.style.setProperty('--pv-ratio', String(frame.intrinsics.width / frame.intrinsics.height))
    if (!positioned) {
      // Frame metadata may have a 1 × 1 placeholder. Use the decoded image aspect.
      const size = () => {
        if (image.naturalHeight) stage.style.setProperty('--pv-ratio', String(image.naturalWidth / image.naturalHeight))
      }
      if (image.complete && image.naturalWidth) size()
      else if (!reuse) image.addEventListener('load', size, { once: true })
      image.style.cursor = 'default'
    }
    stage.style.opacity = String(1 - fade)
    stage.replaceChildren(image)
    for (const tag of tags) {
      const marker = el('button', `pv-marker label3d is-mark${tag.object.unsure ? ' label3d-room-unsure' : ''}`, `${thingTitle(tag.object.label)}${tag.object.unsure ? '?' : ''}`)
      marker.type = 'button'
      marker.dataset['thing'] = tag.object.id
      marker.style.setProperty('--pv-x', `${(tag.pixel.u / frame.intrinsics.width) * 100}%`)
      marker.style.setProperty('--pv-y', `${(tag.pixel.v / frame.intrinsics.height) * 100}%`)
      marker.title = `${thingTitle(tag.object.label)}, ${metres(tag.pixel.depthM)} from the camera`
      marker.classList.toggle('is-picked', tag.object.id === picked)
      marker.classList.toggle('is-back', picked !== null && tag.object.id !== picked)
      marker.addEventListener('click', () => {
        host.openThing(tag.object.node)
        // Its name lights up and the rest step back.
        if (open) renderViewer()
      })
      stage.append(marker)
    }
    if (open.pending) {
      const marker = el('span', 'pv-marker pv-pending label3d is-mark is-picked', `New thing, ${metres(open.pending.distanceM)}`)
      marker.style.setProperty('--pv-x', `${(open.pending.u / frame.intrinsics.width) * 100}%`)
      marker.style.setProperty('--pv-y', `${(open.pending.v / frame.intrinsics.height) * 100}%`)
      marker.title = `The new thing lands here, ${metres(open.pending.distanceM)} from the camera`
      stage.append(marker)
    }

    const step = (word: string, by: number): HTMLButtonElement => {
      const button = el('button', 'ed-btn is-text is-small', word)
      button.type = 'button'
      button.dataset['step'] = word
      button.disabled = !scan.frames[index + by]
      button.addEventListener('click', () => stepBy(by))
      return button
    }
    const { status: says, action } = picture
    const hint = open.note ?? (positioned && host.canEdit() ? 'Click something with no name to add it.' : '')
    if (picture.hint !== hint) {
      picture.hint = hint
      says.textContent = hint
    }
    const strip = el('div', 'ed-strip pv-strip')
    strip.append(step('Previous', -1), el('span', 'pv-count', `Photo ${index + 1} of ${scan.frames.length}`), step('Next', 1))
    if (scan.frames.length > 1) {
      const button = el('button', 'ed-btn is-text is-small', playing ? 'Pause' : 'Play the walk')
      button.type = 'button'
      button.dataset['step'] = 'play'
      button.title = playing ? 'Stay on this photo' : 'The photos in the order they were taken'
      button.addEventListener('click', () => {
        if (!playing) return void play()
        stopPlaying()
        renderViewer()
      })
      strip.append(button)
    }
    if (host.review && host.canEdit() && host.canReview?.()) {
      const review = el('button', 'ed-btn is-text is-small', 'Check reconstruction')
      review.type = 'button'
      review.addEventListener('click', () => {
        stopPlaying()
        renderViewer()
        host.review?.(scan.scanId, frame)
      })
      strip.append(review)
    }
    strip.append(says)
    const dismiss = el('button', 'ed-btn is-text is-small', 'Close')
    dismiss.type = 'button'
    dismiss.setAttribute('aria-label', 'Close photo')
    dismiss.addEventListener('click', close)
    strip.append(dismiss, action)
    const frameBox = el('div', 'pv-frame')
    frameBox.append(stage)
    viewer.replaceChildren(frameBox, strip)
    stageSized.disconnect()
    stageSized.observe(stage)
    layNames(stage)
    // Stepping or picking draws this again: the keyboard stays where it was.
    const again = focused?.['step'] ? `[data-step="${focused['step']}"]` : focused?.['thing'] ? `[data-thing="${CSS.escape(focused['thing'])}"]` : null
    if (again) viewer.querySelector<HTMLButtonElement>(again)?.focus()
  }

  const stageSized = new ResizeObserver(([entry]) => layNames(entry!.target as HTMLElement))
  /** Names that would cover each other are dots, as in the 3D view (./room-marks.ts). The picked thing keeps its name. */
  function layNames(stage: HTMLElement): void {
    const { clientWidth: width, clientHeight: height } = stage
    const markers = [...stage.querySelectorAll<HTMLElement>('.pv-marker')]
      .sort((a, b) => Number(b.classList.contains('is-picked')) - Number(a.classList.contains('is-picked')))
    if (width === 0 || markers.length === 0) return
    for (const marker of markers) marker.classList.remove('label3d-dot')
    const at = (marker: HTMLElement, axis: 'x' | 'y', size: number): number => (Number.parseFloat(marker.style.getPropertyValue(`--pv-${axis}`)) / 100) * size
    const things = markers.map((marker, i) => ({ key: String(i), x: at(marker, 'x', width), y: at(marker, 'y', height), nameWidth: marker.offsetWidth }))
    const { dots } = placeRoomMarks(things, { width, height, top: 0, nameHeight: markers[0]!.offsetHeight, avoid: [] })
    const placed = new Map(dots.map((dot) => [dot.key, dot]))
    markers.forEach((marker, i) => {
      const dot = placed.get(String(i))
      marker.classList.toggle('label3d-dot', !dot?.side)
      if (dot?.side) marker.dataset['side'] = dot.side
      marker.style.setProperty('--slide', `${dot?.slide ?? 0}px`)
    })
  }

  /** The open photo with its scan and the things in it, or null when there is none or its scan went. */
  function opened(): { scan: PhotoScan; index: number; frame: FrameObservation; tags: PhotoTag[] } | null {
    const scan = open ? host.scans().find((candidate) => candidate.scanId === open!.scanId) : undefined
    const index = scan ? scan.frames.findIndex((frame) => frame.frameId === open!.frameId) : -1
    if (!scan || index < 0) return null
    const frame = scan.frames[index]!
    return { scan, index, frame, tags: tagsInFrame(frame, objectsWithPositions(scan)) }
  }

  /** The next photo of the scan, or the one before. */
  function stepBy(by: number): void {
    const here = opened()
    const next = here?.scan.frames[here.index + by]
    if (here && next) show(here.scan.scanId, next.frameId)
  }

  /** What the right panel says of the open photo. */
  function page(): PhotoPage | null {
    const here = opened()
    if (!here) return null
    const { scan, index, frame, tags } = here
    // Where it was taken: the Place frame position (the scan's placement applied) and the camera's heading.
    const positioned = framePosed(frame) && frameImageCorners(frame, 1) !== null
    const place = new THREE.Vector3(frame.pose.position.x, frame.pose.position.y, frame.pose.position.z).applyMatrix4(scan.root.matrixWorld)
    const first = scan.frames[0]!.timestamp
    const seconds = frame.timestamp >= first ? (frame.timestamp - first) / 1000 : null
    return {
      frameId: frame.frameId,
      number: index + 1,
      count: scan.frames.length,
      scanId: scan.scanId,
      room: scan.room,
      things: [...new Map(tags.map((tag) => [tag.object.id, tag.object] as const)).values()],
      positioned,
      taken: !positioned ? 'Camera position unavailable' : [
        `x ${metres(place.x)}, y ${metres(place.y)}, z ${metres(place.z)}`,
        `heading ${Math.round((cameraHeadingDeg(frame.pose.rotation) + 360) % 360)}°`,
        seconds !== null && seconds < 86400 ? `${seconds.toFixed(1)} s into the walk` : '',
        frame.epoch !== undefined && frame.epoch > 0 ? `tracking stretch ${frame.epoch}` : '',
        `${frame.intrinsics.width} x ${frame.intrinsics.height} px`,
      ].filter(Boolean).join(', '),
      fade,
      look() {
        if (!positioned) return
        close()
        host.viewFrom(scan.scanId, frame)
      },
      setFade(value) {
        if (!positioned) return
        fade = Math.min(0.9, Math.max(0, value))
        const stage = elements.viewer.querySelector<HTMLElement>('.pv-stage')
        if (!stage) return
        stage.style.opacity = String(1 - fade)
        if (fade > 0) host.compare(scan.scanId, frame, stage)
      },
    }
  }

  /**
   * A click on the photo at pixel (u, v): follow the photo's ray to the scan's mesh, mark the spot with its distance,
   * ask for a name and add the object there. With nothing of the mesh near enough along the ray, say so and add
   * nothing: a thing is never put at a guessed distance.
   */
  async function tagAt(scan: PhotoScan, frame: FrameObservation, u: number, v: number): Promise<void> {
    if (!open || open.pending) return
    stopPlaying()
    const asked = open
    const found = host.pointAt(scan.scanId, frame, u, v)
    if ('problem' in found) {
      asked.note = found.problem
      renderViewer()
      return
    }
    asked.pending = { u, v, distanceM: found.distanceM }
    asked.note = `It lands ${metres(found.distanceM)} from the camera. Name it, or cancel.`
    renderViewer()
    const number = frameNumber(frame.frameId)
    const where = `${metres(found.distanceM)} from the camera of photo ${number === null ? '' : `#${number} `}in ${scan.name}`
    let added: Awaited<ReturnType<PhotoInventoryHost['addTag']>> = null
    try {
      added = await host.addTag(scan.scanId, found.position, where)
    } finally {
      delete asked.pending
      asked.note = added ? added.message : 'Nothing added.'
      // Still this photo: draw it again with the new name (another photo opened meanwhile draws itself).
      if (open === asked) renderViewer()
    }
  }

  /** Narrow the list to the photos that show one object, best view first. */
  function focusObject(scanId: string, object: Pick<PhotoObject, 'id' | 'label'>, mode: 'views' | 'evidence' = 'views'): void {
    focus = { scanId, objectId: object.id, label: object.label, evidence: mode === 'evidence' }
    elements.filter.value = ''
    render()
  }

  elements.filter.addEventListener('input', () => render())

  /** The photos of a scan that show a thing, best view first. */
  function seeing(scanId: string, objectId: string): string[] {
    const scan = host.scans().find((candidate) => candidate.scanId === scanId)
    const object = scan && host.objects(scanId).find((candidate) => candidate.id === objectId)
    return scan && object ? framesSeeing(scan.frames, scanPosition(object.node, scan.root)).map((sighting) => sighting.frame.frameId) : []
  }

  /** Whether `show` has this photo to open. */
  function has(scanId: string, frameId: string): boolean {
    return host.scans().some((scan) => scan.scanId === scanId && scan.frames.some((frame) => frame.frameId === frameId))
  }

  return {
    render,
    show,
    has,
    seeing,
    close,
    page,
    stepBy,
    focusObject,
    /** A capture frame is evidence. A projection is just a possible angle. */
    inspectSighting(scanId: string, object: Pick<PhotoObject, 'id' | 'label'>) {
      focusObject(scanId, object, 'evidence')
      const scan = host.scans().find(s => s.scanId === scanId)
      const target = scan && host.objects(scanId).find(o => o.id === object.id)
      const source = target && scan && recordedPhoto(scan, target.node.userData)
      if (source) {
        host.chosen()
        show(scanId, source.frameId)
      }
    },
    clearFocus(): void {
      if (!focus) return
      focus = null
      if (host.listShown()) render()
    },
    /** Something the list or an open photo shows may have changed (an edit, a load): draw what is on screen again. */
    refresh(): void {
      if (host.listShown()) render()
      if (open) renderViewer()
    },
    get openPhoto(): Readonly<OpenPhoto> | null { return open },
  }
}

export type PhotoInventory = ReturnType<typeof createPhotoInventory>
