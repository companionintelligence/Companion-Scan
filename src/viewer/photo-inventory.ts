/**
 * The editor's Photos tab and photo viewer (wave 25, ticket 0004): an inventory of the photos a scan was captured
 * from, where each was taken, and the tags of the things it shows, with each tag editable on the photo.
 *
 * A tag is not stored here. It is the object's own fields (its label, and its Companion Memory category, the `category`
 * fact), kept as EditPatches in the Place's world file. This module only reads them off the object nodes the editor
 * has already resolved (applyStoredPatches) and saves through the host's `save`, which is the editor's one write path
 * (`saveObjectFields` in ./viewer.ts). That save redraws the chip, the inspector, the Items and Things lists and the
 * Room map, and calls `refresh` here, so an edit made on a photo shows everywhere the tag is read, and one made in the
 * 3D view shows on the photo.
 *
 * Which photos show which tags is worked out, not recorded: each object's position projected through each photo's
 * pose and pinhole (src/shared/frame-projection.ts). There is no occlusion test, so a thing behind a wall that is in
 * the camera's field of view counts as seen.
 *
 * A click on the photo where no marker is tags what is there (ticket 0007): the host follows the photo's ray to the
 * scan's mesh (`pointAt`), the viewer marks the spot with its distance, and the host asks for the name and adds the
 * object the way the Add object tool does (`addTag`, an EditPatch.create placed from 'editor-photo').
 *
 * A tag's editor offers the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004), as every
 * scanner does: the thing's current tag above the groups, the quick groups as chips and the rest under "More groups",
 * and the open group's labels under them (`openTagGroup`).
 */
import * as THREE from 'three'
import type { FactSource, FrameObservation, Vec3 } from '../world/types.ts'
import { framesSeeing, projectToFrame, type FramePixel } from '../shared/frame-projection.ts'
import { cameraHeadingDeg } from '../shared/pose-math.ts'
import { OTHER_LABEL, TAG_MENU, thingCategoryFor, type TagMenuGroup, type ThingCategory } from '../shared/thing-categories.ts'
import type { ObjectFieldsPatch } from './object-edits.ts'

/** A scan the Photos tab lists: its frames, and the root its objects and frames hang from. */
export interface PhotoScan {
  scanId: string
  name: string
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
}

/** One object in one photo. */
export interface PhotoTag {
  object: PhotoObject
  pixel: FramePixel
}

/** What the editor gives the Photos tab. */
export interface PhotoInventoryHost {
  scans(): PhotoScan[]
  /** The scan the list is narrowed to (the editor's selected scan), or null for every scan. */
  listedScanId(): string | null
  /**
   * Whether the list is on screen (its tab is open). A list that is not is drawn when its tab opens, not on every edit:
   * drawing it projects every object into every photo and builds a card per photo.
   */
  listShown(): boolean
  objects(scanId: string): PhotoObject[]
  /** A server path (`/sessions/…/kf-NNNNN.jpg`) as a URL the browser can fetch: in a shell, with a URL token of a few minutes. */
  photoUrl(rgbUrl: string): Promise<string>
  /** The editor's one write path for an object's fields. Resolves true once the server has it. */
  save(node: THREE.Object3D, fields: ObjectFieldsPatch): Promise<boolean>
  selectObject(node: THREE.Object3D): void
  /** Put the 3D camera where the photo was taken. */
  viewFrom(scanId: string, frame: FrameObservation): void
  /** The open photo changed (null: closed), for the 3D view's highlight. */
  frameShown(scanId: string | null, frameId: string | null): void
  /** The opacity of the open photo in the 3D view, 0 to 1. */
  photoOpacity(value: number): void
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

interface Elements {
  /** The Photos tab's list. */
  list: HTMLElement
  /** One line above it: how many photos, and the filter. */
  summary: HTMLElement
  /** The tag filter input. */
  filter: HTMLInputElement
  /** The photo viewer panel. */
  viewer: HTMLElement
}

interface OpenPhoto {
  scanId: string
  frameId: string
  /** The object whose tag editor is open, by id. */
  objectId: string | null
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
export function createPhotoInventory(host: PhotoInventoryHost, elements: Elements) {
  let open: OpenPhoto | null = null
  /** The menu group a person opened in a tag's editor, by object: kept while the editor is drawn again after a save. */
  let chosenGroup: { objectId: string; group: number } | null = null
  /** Narrow the list to photos showing this object (a 3D selection), or to labels matching the filter text. */
  let focus: { scanId: string; objectId: string; label: string } | null = null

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
    const listed = host.listedScanId()
    const scans = host.scans().filter((scan) => scan.frames.length > 0 && (!listed || scan.scanId === listed || focus?.scanId === scan.scanId))
    let shown = 0
    let total = 0
    for (const scan of scans) {
      const objects = objectsWithPositions(scan)
      let frames: Array<{ frame: FrameObservation; tags: PhotoTag[] }> = scan.frames.map((frame) => ({ frame, tags: tagsInFrame(frame, objects) }))
      total += frames.length
      if (focus) {
        if (focus.scanId !== scan.scanId) continue
        const target = objects.find((object) => object.id === focus!.objectId)
        const seeing = target ? framesSeeing(scan.frames, target.position) : []
        const order = new Map(seeing.map((sighting, i) => [sighting.frame.frameId, i]))
        frames = frames.filter((entry) => order.has(entry.frame.frameId)).sort((a, b) => order.get(a.frame.frameId)! - order.get(b.frame.frameId)!)
      }
      frames = frames.filter((entry) => matchesFilter(entry.tags))
      if (frames.length === 0) continue
      shown += frames.length

      const section = el('section', 'photo-scan')
      const heading = el('div', 'photo-scan-heading')
      heading.append(el('strong', '', scan.name), el('span', 'layer-meta', `${frames.length} photo${frames.length === 1 ? '' : 's'}`))
      section.append(heading)
      const grid = el('div', 'photo-grid')
      for (const { frame, tags } of frames) grid.append(photoCard(scan, frame, tags))
      section.append(grid)
      list.append(section)
    }

    elements.summary.replaceChildren()
    if (focus) {
      const chip = el('button', 'photo-focus-chip', `Photos of “${focus.label}” ×`)
      chip.type = 'button'
      chip.title = 'Show every photo again'
      chip.addEventListener('click', () => { focus = null; render() })
      elements.summary.append(chip)
    } else {
      elements.summary.textContent = total === 0 ? '' : `${shown} of ${total} photo${total === 1 ? '' : 's'}`
    }
    if (shown === 0) {
      list.append(el('div', 'inventory-empty', total === 0
        ? 'No photos: no scan here has keyframes on this server.'
        : focus ? 'No photo shows this thing.' : 'No photo shows a tag that matches.'))
    }
  }

  function photoCard(scan: PhotoScan, frame: FrameObservation, tags: PhotoTag[]): HTMLElement {
    const card = el('button', 'photo-card')
    card.type = 'button'
    card.dataset['frameId'] = frame.frameId
    if (open?.frameId === frame.frameId) card.classList.add('active')
    const image = el('img')
    image.loading = 'lazy'
    image.decoding = 'async'
    image.alt = `Photo ${frameNumber(frame.frameId) ?? ''}`
    void host.photoUrl(frame.rgbUrl).then((url) => { image.src = url })
    image.style.setProperty('--photo-ratio', `${frame.intrinsics.width} / ${frame.intrinsics.height}`)
    const caption = el('span', 'photo-card-caption', `#${frameNumber(frame.frameId) ?? '?'}`)
    const labels = el('span', 'photo-card-tags')
    const names = [...new Set(tags.map((tag) => tag.object.label))]
    labels.textContent = names.length === 0 ? 'no tags' : names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '')
    card.title = names.length ? names.join(', ') : 'No tagged thing in view'
    card.append(image, caption, labels)
    card.addEventListener('click', () => show(scan.scanId, frame.frameId))
    return card
  }

  function show(scanId: string, frameId: string, objectId: string | null = null): void {
    open = { scanId, frameId, objectId }
    host.frameShown(scanId, frameId)
    renderViewer()
    for (const card of elements.list.querySelectorAll<HTMLElement>('.photo-card')) {
      card.classList.toggle('active', card.dataset['frameId'] === frameId)
    }
  }

  function close(): void {
    open = null
    elements.viewer.hidden = true
    elements.viewer.replaceChildren()
    host.frameShown(null, null)
    for (const card of elements.list.querySelectorAll('.photo-card.active')) card.classList.remove('active')
  }

  function renderViewer(): void {
    const viewer = elements.viewer
    const scan = open ? host.scans().find((candidate) => candidate.scanId === open!.scanId) : undefined
    const index = scan ? scan.frames.findIndex((frame) => frame.frameId === open!.frameId) : -1
    if (!open || !scan || index < 0) { close(); return }
    const frame = scan.frames[index]!
    const objects = objectsWithPositions(scan)
    const tags = tagsInFrame(frame, objects)
    if (open.objectId && !tags.some((tag) => tag.object.id === open!.objectId)) open.objectId = null

    viewer.hidden = false
    viewer.replaceChildren()

    // Header: which photo, step through the scan's photos, close.
    const header = el('div', 'pv-header')
    const title = el('strong', 'pv-title', `Photo #${frameNumber(frame.frameId) ?? index} · ${scan.name}`)
    const prev = el('button', 'pv-icon', '‹')
    prev.type = 'button'
    prev.title = 'Previous photo'
    // The glyph is not a name a screen reader can say.
    prev.setAttribute('aria-label', 'Previous photo')
    prev.disabled = index === 0
    prev.addEventListener('click', () => show(scan.scanId, scan.frames[index - 1]!.frameId))
    const next = el('button', 'pv-icon', '›')
    next.type = 'button'
    next.title = 'Next photo'
    next.setAttribute('aria-label', 'Next photo')
    next.disabled = index === scan.frames.length - 1
    next.addEventListener('click', () => show(scan.scanId, scan.frames[index + 1]!.frameId))
    const closeButton = el('button', 'pv-icon', '×')
    closeButton.type = 'button'
    closeButton.title = 'Close the photo'
    closeButton.setAttribute('aria-label', 'Close the photo')
    closeButton.addEventListener('click', close)
    header.append(title, prev, next, closeButton)

    // The photo, and a marker where each thing it shows lands.
    const stage = el('div', 'pv-stage')
    stage.style.setProperty('--pv-ratio', String(frame.intrinsics.width / frame.intrinsics.height))
    const image = el('img')
    image.alt = title.textContent ?? 'Photo'
    void host.photoUrl(frame.rgbUrl).then((url) => { image.src = url })
    image.title = 'Click something with no tag to tag it'
    image.addEventListener('click', (event) => {
      const box = stage.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) return
      const u = ((event.clientX - box.left) / box.width) * frame.intrinsics.width
      const v = ((event.clientY - box.top) / box.height) * frame.intrinsics.height
      void tagAt(scan, frame, u, v)
    })
    stage.append(image)
    for (const tag of tags) {
      const marker = el('button', 'pv-marker', tag.object.label)
      marker.type = 'button'
      marker.style.setProperty('--pv-x', `${(tag.pixel.u / frame.intrinsics.width) * 100}%`)
      marker.style.setProperty('--pv-y', `${(tag.pixel.v / frame.intrinsics.height) * 100}%`)
      marker.title = `${tag.object.label}, ${metres(tag.pixel.depthM)} from the camera`
      if (tag.object.id === open.objectId) marker.classList.add('active')
      marker.addEventListener('click', () => { open!.objectId = tag.object.id; renderViewer() })
      stage.append(marker)
    }
    if (open.pending) {
      const marker = el('span', 'pv-marker pv-pending', `New tag · ${metres(open.pending.distanceM)}`)
      marker.style.setProperty('--pv-x', `${(open.pending.u / frame.intrinsics.width) * 100}%`)
      marker.style.setProperty('--pv-y', `${(open.pending.v / frame.intrinsics.height) * 100}%`)
      marker.title = `The new tag lands here, ${metres(open.pending.distanceM)} from the camera`
      stage.append(marker)
    }
    const note = el('p', 'layer-meta pv-note', open.note ?? 'Click something in the photo that has no tag to tag it.')
    note.setAttribute('role', 'status')

    // Where it was taken: the Place frame position (the scan's placement applied) and the camera's heading.
    const meta = el('div', 'pv-meta')
    const place = new THREE.Vector3(frame.pose.position.x, frame.pose.position.y, frame.pose.position.z).applyMatrix4(scan.root.matrixWorld)
    const first = scan.frames[0]!.timestamp
    const seconds = frame.timestamp >= first ? (frame.timestamp - first) / 1000 : null
    meta.textContent = [
      `x ${metres(place.x)} · y ${metres(place.y)} · z ${metres(place.z)}`,
      `heading ${Math.round((cameraHeadingDeg(frame.pose.rotation) + 360) % 360)}°`,
      seconds !== null && seconds < 86400 ? `t+${seconds.toFixed(1)} s` : '',
      frame.epoch !== undefined && frame.epoch > 0 ? `tracking stretch ${frame.epoch}` : '',
      `${frame.intrinsics.width}×${frame.intrinsics.height}`,
    ].filter(Boolean).join(' · ')

    // Look at the scan from where the photo was taken, and fade the photo in the 3D view to compare the two.
    const actions = el('div', 'pv-actions')
    const viewFrom = el('button', 'job-btn', 'View from here')
    viewFrom.type = 'button'
    viewFrom.title = 'Put the 3D camera where this photo was taken'
    viewFrom.addEventListener('click', () => host.viewFrom(scan.scanId, frame))
    const fade = el('label', 'pv-fade')
    const slider = el('input')
    slider.type = 'range'
    slider.min = '0'
    slider.max = '100'
    slider.value = '100'
    slider.setAttribute('aria-label', 'Photo opacity in the 3D view')
    slider.addEventListener('input', () => host.photoOpacity(Number(slider.value) / 100))
    fade.append(el('span', '', 'Photo in 3D'), slider)
    actions.append(viewFrom, fade)

    // The tags in this photo, nearest first.
    const tagList = el('div', 'pv-tags')
    if (tags.length === 0) tagList.append(el('span', 'layer-meta', 'No tagged thing is in view in this photo.'))
    for (const tag of tags) {
      const chip = el('button', 'pv-tag')
      chip.type = 'button'
      const category = categoryOf(tag.object)
      const categoryLine = el('span', 'pv-tag-category', category ? `${category.category}${category.suggested ? '?' : ''}` : 'no category')
      categoryLine.title = category?.suggested ? 'Suggested from its name: not set yet' : category ? categoryWhose(tag.object) : ''
      chip.append(el('span', 'pv-tag-label', tag.object.label), categoryLine)
      if (tag.object.id === open.objectId) chip.classList.add('active')
      chip.addEventListener('click', () => { open!.objectId = tag.object.id; renderViewer() })
      tagList.append(chip)
    }

    viewer.append(header, stage, note, meta, actions, tagList)
    const selected = tags.find((tag) => tag.object.id === open!.objectId)
    if (selected) viewer.append(tagEditor(scan, selected.object))
  }

  /**
   * A click on the photo at pixel (u, v): follow the photo's ray to the scan's mesh, mark the spot with its distance,
   * ask for a name and add the object there. With nothing of the mesh near enough along the ray, say so and add
   * nothing: a tag is never put at a guessed distance.
   */
  async function tagAt(scan: PhotoScan, frame: FrameObservation, u: number, v: number): Promise<void> {
    if (!open || open.pending) return
    const asked = open
    const found = host.pointAt(scan.scanId, frame, u, v)
    if ('problem' in found) {
      asked.note = found.problem
      renderViewer()
      return
    }
    asked.pending = { u, v, distanceM: found.distanceM }
    asked.note = `The new tag lands ${metres(found.distanceM)} from the camera. Name it, or cancel.`
    renderViewer()
    const number = frameNumber(frame.frameId)
    const where = `${metres(found.distanceM)} from the camera of photo ${number === null ? '' : `#${number} `}in ${scan.name}`
    let added: Awaited<ReturnType<PhotoInventoryHost['addTag']>> = null
    try {
      added = await host.addTag(scan.scanId, found.position, where)
    } finally {
      delete asked.pending
      asked.note = added ? added.message : 'No tag added.'
      if (added?.objectId) asked.objectId = added.objectId
      // Still this photo: draw it again with the new tag (another photo opened meanwhile draws itself).
      if (open === asked) renderViewer()
    }
  }

  /**
   * The editor for one tag: its name, then the one tag menu. The current tag (its label and category, and whose the
   * category is) sits above the groups; a group's chip files the thing under that category and opens the group; a
   * label in the open group renames it and files it under the group in one save. Every change is one save.
   */
  function tagEditor(scan: PhotoScan, object: PhotoObject): HTMLElement {
    const box = el('div', 'pv-editor')
    const status = el('span', 'layer-meta pv-status')
    status.setAttribute('aria-live', 'polite')
    const save = (fields: ObjectFieldsPatch, what: string) => {
      status.textContent = 'Saving…'
      void host.save(object.node, fields).then((saved) => {
        // The save redraws this panel (refresh), so the status line is a new one by then; say it on the new one.
        const line = elements.viewer.querySelector<HTMLElement>('.pv-status')
        if (line) line.textContent = saved ? `${what} saved` : `${what} not saved: the server did not take it. It will retry.`
      })
    }

    const nameRow = el('form', 'pv-row')
    const name = el('input', 'ci-input')
    name.value = object.label
    name.maxLength = 80
    name.setAttribute('aria-label', 'Name')
    const rename = el('button', 'job-btn', 'Rename')
    rename.type = 'submit'
    nameRow.append(name, rename)
    nameRow.addEventListener('submit', (event) => {
      event.preventDefault()
      const value = name.value.trim()
      if (value && value !== object.label) save({ label: value }, 'Name')
    })

    const current: ThingCategory | null = thingCategoryFor(object.category)
    // With none set, the category the name implies is outlined: one click sets it.
    const suggested = current ? null : categoryOf(object)?.category ?? null
    const openIndex = openTagGroup(object, chosenGroup?.objectId === object.id ? chosenGroup.group : null)
    const openGroup = TAG_MENU[openIndex]!
    const choose = (group: TagMenuGroup) => {
      chosenGroup = { objectId: object.id, group: TAG_MENU.indexOf(group) }
      if (group.category && group.category !== current) save({ facts: { category: group.category } }, 'Category')
      else renderViewer()
    }

    // The current tag, above the groups (the Unity quick-tag menu's layout).
    const now = el('div', 'pv-row pv-current')
    now.append(el('strong', '', object.label), el('span', '', current ?? (suggested ? `${suggested}?` : 'no category')))
    // Whose the category on the active chip is: a person's can be taken back out, the scan's cannot.
    const whose = el('span', 'layer-meta pv-category-source', current ? categoryWhose(object) : 'No category set')
    now.append(whose)

    const groups = el('div', 'pv-chips')
    groups.setAttribute('aria-label', 'Companion Memory category')
    for (const group of TAG_MENU.filter((candidate) => candidate.quick)) {
      const chip = el('button', 'tag-chip', group.name)
      chip.type = 'button'
      chip.classList.toggle('active', group.category !== null && current === group.category)
      chip.classList.toggle('open', group === openGroup)
      chip.setAttribute('aria-expanded', String(group === openGroup))
      if (group.category && current === group.category) chip.title = categoryWhose(object)
      if (group.category && group.category === suggested) {
        chip.classList.add('suggested')
        chip.title = 'Suggested from its name'
      }
      if (!group.category) chip.title = 'Labels Companion Memory has no category for'
      chip.addEventListener('click', () => choose(group))
      groups.append(chip)
    }
    const more = el('select', 'ci-select')
    more.setAttribute('aria-label', 'More Companion Memory categories')
    more.append(new Option(suggested && !TAG_MENU.some((group) => group.quick && group.category === suggested) ? `More groups… (suggested: ${suggested})` : 'More groups…', ''))
    for (const group of TAG_MENU.filter((candidate) => !candidate.quick)) {
      more.append(new Option(group.name, group.name, false, group === openGroup || (group.category !== null && current === group.category)))
    }
    more.addEventListener('change', () => {
      const group = TAG_MENU.find((candidate) => !candidate.quick && candidate.name === more.value)
      if (group) choose(group)
    })
    groups.append(more)
    // Only a person's category can be taken back out; a category the scan gave is the scan's own.
    if (object.category && object.categorySource === 'user') {
      const clear = el('button', 'tag-chip', 'Scan’s category')
      clear.type = 'button'
      clear.title = 'Take your category back out: the scan’s own shows again'
      clear.addEventListener('click', () => save({ facts: { category: null } }, 'Category'))
      groups.append(clear)
    }

    // The open group's labels. `other` is left out: the name above takes its place.
    const labels = el('div', 'pv-chips')
    labels.setAttribute('aria-label', 'Quick tags')
    const named = openGroup.labels.filter((label) => label !== OTHER_LABEL)
    for (const label of named) {
      const chip = el('button', 'tag-chip', label)
      chip.type = 'button'
      chip.classList.toggle('active', object.label === label)
      chip.addEventListener('click', () => {
        const fields: ObjectFieldsPatch = {}
        if (object.label !== label) fields.label = label
        if (openGroup.category && openGroup.category !== current) fields.facts = { category: openGroup.category }
        if (fields.label !== undefined || fields.facts) save(fields, fields.label !== undefined ? (fields.facts ? 'Tag' : 'Name') : 'Category')
      })
      labels.append(chip)
    }
    if (named.length === 0) labels.append(el('span', 'layer-meta', `No labels in ${openGroup.name} yet: name it above.`))

    const footer = el('div', 'pv-row')
    const select = el('button', 'job-btn', 'Select in 3D')
    select.type = 'button'
    select.addEventListener('click', () => host.selectObject(object.node))
    const photosOf = el('button', 'job-btn', 'Photos of this')
    photosOf.type = 'button'
    photosOf.addEventListener('click', () => focusObject(scan.scanId, object))
    footer.append(select, photosOf, status)

    box.append(el('span', 'items-eyebrow', 'Name'), nameRow, el('span', 'items-eyebrow', 'Tag'), now,
      el('span', 'items-eyebrow', 'Companion Memory category'), groups, el('span', 'items-eyebrow', openGroup.name), labels, footer)
    return box
  }

  /** Narrow the list to the photos that show one object, best view first. */
  function focusObject(scanId: string, object: Pick<PhotoObject, 'id' | 'label'>): void {
    focus = { scanId, objectId: object.id, label: object.label }
    elements.filter.value = ''
    render()
  }

  elements.filter.addEventListener('input', () => render())

  return {
    render,
    show,
    close,
    focusObject,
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
