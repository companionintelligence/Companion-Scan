import '../shared/shell-sign-in.ts'
import { formatLength, formatArea } from '../viewer/measure-area.ts'
import { apiCredentials, apiUrl, appHasNoServer, editorPath, isCapacitorShell } from '../shared/api-base.ts'
import { inspectRoom, readRoomResponse, roomByteLimit } from './room-model.ts'
import { processingPanel } from './processing.ts'
import {
  datedScans,
  matches,
  libraryNote,
  directoryNote,
  label,
  dimensions,
  spaceUnit,
  readAtlas,
  listScans,
  planFitsScan,
  type Anchor,
  type Space,
} from './model'
import { planMap, locateCamera } from './map'
import type { Scene, Section, Shading } from './scene'
import { timeline, type TimelineState } from './timeline'
import { openTour } from './tour'
import { formats, TOO_LARGE } from './exports'
import { giveFile } from './give-file.ts'
import { loadingNotice, sceneFailureNotice } from './view-notice.ts'
import { followSystemBar } from '../ui/system-bar.ts'
import type { FieldPosition } from './field'

const el = (id: string) => document.getElementById(id)!
const element = <T extends keyof HTMLElementTagNameMap>(tag: T, txt = '') => {
  const node = document.createElement(tag)
  node.textContent = txt
  return node
}
function button(text: string, fn: () => void, active?: boolean) {
  const b = element('button', text)
  b.onclick = fn
  if (active !== undefined) b.setAttribute('aria-pressed', String(active))
  return b
}
const layers = {
  room: '3D room',
  points: 'Point cloud',
  fusion: 'Fused depth',
  video: 'NeRF tour',
  live: 'Look around',
  plan: 'Floor plan',
  bounds: 'Measurements',
}
type Mode = keyof typeof layers
const params = new URLSearchParams(location.search)
const lab = !!document.querySelector('meta[name="scan-explore"]')
const localOnly = params.get('local') === '1' || params.has('token')
const search = el('search') as HTMLInputElement
const media = el('media'),
  notice = el('notice'),
  controls = el('controls')
const stage = el('stage'),
  editor = el('editor') as HTMLAnchorElement,
  download = el('download') as HTMLAnchorElement
// A phone app gives a blob: link to nobody (../shared/save-file.ts), so the open room goes to its share sheet.
let sharing: AbortController | undefined
download.addEventListener('click', async (event) => {
  if (!isCapacitorShell() || !current || download.href !== current.url) return
  event.preventDefault()
  if (sharing) return
  const mine = (sharing = new AbortController())
  await giveFile(download.download, current.space.file ?? new Blob([current.bytes], { type: 'model/gltf-binary' }), el('shareStatus'), TOO_LARGE, mine.signal)
  if (sharing === mine) sharing = undefined
})
const categories = el('categories'),
  inventory = el('inventory')
let data: Space[] = [],
  room: Space | undefined,
  selected: Anchor | undefined,
  scene: Scene | undefined
let saved: ReturnType<Scene['pose']> | undefined
let shading: Shading = 'original'
let depthEvidence = false
let depthPhotos = true
let returnLayer: Mode | undefined
let motion: TimelineState = {}
let fieldPosition: FieldPosition = {}
let current: { space: Space; bytes: ArrayBuffer; url: string } | undefined
const processing = processingPanel((s) => {
  if (room !== s) return
  discardBundle()
  openSpace(s, 'room')
})
function discardBundle() {
  if (current) URL.revokeObjectURL(current.url)
  current = undefined
  // What became of this room's file isn't said of the next one.
  sharing?.abort()
  sharing = undefined
  el('shareStatus').textContent = ''
  formats()
  download.removeAttribute('href')
  download.hidden = true
}
function setBundle(s: Space, bytes: ArrayBuffer) {
  const bundle = inspectRoom(bytes)
  discardBundle()
  current = {
    space: s,
    bytes,
    url: URL.createObjectURL(s.file ?? new Blob([bytes], { type: 'model/gltf-binary' })),
  }
  s.bundle = bundle
  s.hasField = bundle.hasField
  s.hasPoints = bundle.pointCount > 0
  // Solved image poses live in a relative frame. A prior scan plan may not be registered to it.
  if (bundle.scale === 'relative') {
    s.plan = { floorZ: 0, rooms: [], walls: [] }
    s.height = s.area = 0
  }
  if (bundle.anchors.length || bundle.scale === 'relative') {
    s.anchors = bundle.anchors
    s.objects = bundle.anchors.filter((a) => a.role === 'object').length
    s.surfaces = s.anchors.length - s.objects
  }
  if (bundle.plan) {
    s.plan = bundle.plan
    s.height = bundle.plan.ceilingHeightM ?? s.height
    s.area = bundle.plan.areaM2 ?? s.area
  }
  // The plan remains browsable in 2D. Do not clip the model to an unrelated ceiling.
  if (!planFitsScan(s.plan)) s.height = 0
}
function canShow(s: Space, k: Mode) {
  if (k === 'plan') return true
  if (k === 'fusion') return !s.path && s.bundle?.scenes.fusion !== undefined
  if (!s.path) {
    if (!s.bundle) return k === 'room' && !!(s.source || s.file)
    if (k === 'live') return !!s.bundle.hasField
    return k !== 'video' && s.bundle.scenes[k] !== undefined
  }
  return (
    (k !== 'live' || !!s.hasField) && (k !== 'points' || !!s.hasPoints) && (k !== 'video' || !!s.hasVideo)
  )
}
let directory: 'all' | 'objects' | 'surfaces' = 'all'
let release: (() => void) | undefined
let pending: AbortController | undefined
let lastCamera: Parameters<typeof locateCamera>[0] | undefined
let detailField = false
let showSamples = true
let direct = false,
  stillNumber = 0
let mode: Mode = 'room',
  role: Anchor['role'] = 'object',
  epoch = 0,
  before = false,
  dots = 5,
  frontCut = false,
  openRoof = false,
  section: Section = 'open'
function resetCutaway(s: Space) {
  const bundle = s.bundle
  frontCut = !!bundle?.reconstructed
  // A cloud can have a fused surface but no separate room mesh. Keep its measured
  // ceiling open when switching from points, without slicing the front of the cloud.
  const depthOnly = bundle?.scenes.fusion !== undefined && bundle.scenes.room === undefined
  openRoof = s.height > 0 && (frontCut || depthOnly)
}
// Reveal the selected ceiling without changing the user's normal cutaway preference.
const roofHidden = () => (mode === 'room' || mode === 'fusion') && openRoof && selected?.tag !== 'CEILING'
const facts = (s: Space) =>
  [
    s.bundle?.scale === 'relative'
      ? 'Camera positions estimated from images · relative scale'
      : spaceUnit(s) === 'units'
        ? 'Scale unconfirmed'
        : '',
    s.area ? formatArea(s.area, spaceUnit(s)) : '',
    s.height ? formatLength(s.height, spaceUnit(s)) + ' high' : '',
    s.objects ? s.objects + (s.objects === 1 ? ' object' : ' objects') : '',
    s.surfaces ? s.surfaces + (s.surfaces === 1 ? ' surface' : ' surfaces') : '',
  ]
    .filter(Boolean)
    .join('  ·  ')
function library() {
  const list = el('library')
  list.replaceChildren()
  let count = 0,
    n = 0
  for (const s of data) {
    const { whole, hits, visible } = matches(s, search.value)
    if (!visible) continue
    count++
    n += whole ? s.objects : hits.filter((a) => a.role === 'object').length
    const tile = button(
      '',
      () => {
        openSpace(s, room ? mode : 'room')
        if (!whole && hits.length) choose(hits[0])
      },
      s === room,
    )
    if (s.path) {
      const img = element('img')
      img.alt = ''
      img.src = s.path + 'preview.jpg'
      tile.append(img)
    }
    const copy = element('span')
    copy.append(
      element('b', s.name),
      element(
        'small',
        whole
          ? s.objects +
              (s.objects === 1 ? ' object' : ' objects') +
              (s.area ? '  ·  ' + formatArea(s.area, spaceUnit(s)) : '')
          : hits.length + ' matches',
      ),
    )
    tile.append(copy)
    list.append(tile)
  }
  el('stats').textContent =
    count + ' ' + (count === 1 ? 'space' : 'spaces') + '  ·  ' + n + (n === 1 ? ' object' : ' objects')
  const note = libraryNote(count, search.value)
  if (note) list.append(element('p', note))
  el('all').setAttribute('aria-pressed', String(!room && directory === 'all'))
  el('index').setAttribute('aria-pressed', String(!room && directory !== 'all'))
}
function updateUrl() {
  const query = new URLSearchParams()
  if (room?.file || localOnly) query.set('local', '1')
  else if (room) {
    query.set('room', room.key)
    query.set('view', mode)
    if (selected) query.set('item', selected.id)
    if (detailField) query.set('field', 'detail')
    if (before) query.set('version', 'before')
    if (direct && mode === 'room' && !before) query.set('colour', 'photos')
  } else query.set('view', directory)
  history.replaceState(null, '', '?' + query)
}
let closeTour: (() => void) | undefined
function clear() {
  closeTour?.()
  closeTour = undefined
  epoch++
  pending?.abort()
  pending = undefined
  lastCamera = undefined
  el('minimap').querySelector('path.camera')?.remove()
  release?.()
  release = undefined
  scene?.dispose()
  scene = undefined
  const video = media.querySelector('video')
  if (video) {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
  media.replaceChildren()
  controls.replaceChildren()
  el('layers').replaceChildren()
  notice.hidden = true
  el('hint').textContent = ''
  el('depth-key').hidden = true
}
function showAll(kind: typeof directory = 'all') {
  discardBundle()
  processing()
  directory = kind
  room = undefined
  selected = undefined
  el('focus-item').replaceChildren()
  before = false
  clear()
  library()
  updateUrl()
  el('workspace').className = 'overview'
  el('title').textContent = 'All floor plans'
  el('subtitle').textContent = 'Choose a space to see what’s inside. Each plan has its own scale.'
  editor.href = editorPath()
  download.hidden = true
  if (kind !== 'all') {
    const objects = kind === 'objects'
    stage.className = 'directory'
    el('title').textContent = objects ? 'All objects' : 'All surfaces'
    el('layers').append(
      button('Objects', () => showAll('objects'), objects),
      button('Surfaces', () => showAll('surfaces'), !objects),
    )
    let count = 0
    for (const s of data) {
      const { whole, hits } = matches(s, search.value)
      const list = (whole ? s.anchors : hits).filter((a) => a.role === (objects ? 'object' : 'surface'))
      if (!list.length) continue
      const group = element('section')
      group.append(element('h2', s.name + ' · ' + list.length))
      for (const a of list) {
        const entry = button('', () => {
          openSpace(s, (s.path || s.file || s.source) && objects ? 'room' : 'plan')
          choose(a)
          stage.scrollIntoView({ block: 'nearest' })
        })
        const title = element('span')
        title.append(element('b', label(a)), element('small', dimensions(a, spaceUnit(s))))
        entry.append(title, element('span', '↗'))
        group.append(entry)
        count++
      }
      media.append(group)
    }
    el('subtitle').textContent = count + ' ' + kind + '. Select one to see where it is.'
    if (!count) media.append(element('p', directoryNote(kind, data.length, search.value)))
    return
  }
  stage.className = 'grid'
  for (const s of data) {
    const { whole, hits, visible } = matches(s, search.value)
    if (!visible) continue
    const card = button('', () => {
      openSpace(s, s.path ? 'plan' : 'room')
      if (!whole && hits.length) choose(hits[0])
    })
    const plan = planMap(s, whole ? undefined : hits[0])
    // The name comes first where there is no drawing to lead with.
    card.append(...(plan instanceof SVGElement ? [plan, element('b', s.name)] : [element('b', s.name), plan]), element('small', facts(s)))
    media.append(card)
  }
  if (!media.childElementCount)
    media.append(element('p', data.length ? 'No matching floor plans.' : 'No saved spaces found.'))
}
function openSpace(s: Space, m: Mode) {
  const same = s === room
  room = s
  if (current && current.space !== s) discardBundle()
  processing(s)
  if (!s.detail) detailField = false
  if (!same) {
    saved = undefined
    motion = {}
    fieldPosition = {}
    shading = 'original'
    depthEvidence = false
    depthPhotos = true
    returnLayer = undefined
    role = 'object'
    selected = undefined
    direct = false
    stillNumber = 0
    resetCutaway(s)
  } else if (m === 'plan' && (mode === 'room' || mode === 'bounds' || mode === 'points' || mode === 'fusion')) {
    returnLayer = mode
  }
  mode =
    (s.source || s.file) && current?.space !== s
      ? m
      : canShow(s, m)
        ? m
        : canShow(s, 'room')
          ? 'room'
          : canShow(s, 'points')
            ? 'points'
            : 'plan'
  before = false
  section = mode === 'points' && s.height && selected?.tag === 'CEILING' ? 'ceiling' : 'open'
  el('workspace').className = ''
  el('title').textContent = s.name
  el('subtitle').textContent =
    facts(s) + (s.captured ? '  ·  ' + new Date(s.captured).toLocaleDateString() : '')
  editor.href = s.file
    ? editorPath()
    : '/viewer.html?world=' +
      encodeURIComponent(s.slug) +
      (s.path ? '' : '&scan=' + encodeURIComponent(s.scanId))
  download.textContent = s.joint ? 'Save room + NeRF ↓' : 'Save 3D file ↓'
  download.hidden = !s.path
  if (s.path) download.href = s.path + (s.hasArchive ? 'atlas.glb' : 'surface.glb')
  if (current?.space === s) {
    download.href = current.url
    download.textContent = s.hasField ? 'Save room + NeRF ↓' : 'Save 3D file ↓'
    download.hidden = false
  }
  formats(s.source?.downloads)
  download.download = s.file?.name ?? s.key + '.glb'
  library()
  renderList()
  void view(same)
}
function choose(a?: Anchor) {
  if (!room) return
  saved = undefined
  selected = a
  if (scene?.walk.pose) toggleWalk()
  if (motion.open && room.bundle?.tracking?.tracks.length) {
    motion.open = false
    ;(el('timeline') as HTMLDetailsElement).open = false
    scene?.track()
  }
  if (a) role = a.role
  if (a && scene && room.bundle && !planFitsScan(room.plan) && !room.bundle.anchors.includes(a)) {
    openSpace(room, 'plan')
    if (matchMedia('(max-width: 760px)').matches) stage.scrollIntoView({ block: 'center' })
    return
  }
  if ((mode === 'video' || mode === 'live') && a) mode = 'plan'
  if (mode === 'points' && room.height && a?.tag === 'CEILING') section = 'ceiling'
  else if (section === 'ceiling' && a?.tag !== 'CEILING') section = 'open'
  if (scene) {
    if (mode === 'room' || mode === 'fusion') scene.cut(frontCut, roofHidden())
    scene.section(section)
    scene.select(a)
    if (section === 'ceiling') scene.reset(true)
    viewControls()
  } else void view()
  renderList()
  updateUrl()
  if (!a) return
  if (matchMedia('(max-width: 760px)').matches) stage.scrollIntoView({ block: 'center' })
  else selectedRow()?.scrollIntoView({ block: 'nearest' })
}
const selectedRow = () => inventory.querySelector<HTMLButtonElement>('button[aria-pressed=true]')
function backToList() {
  const row = selectedRow() ?? categories.querySelector<HTMLButtonElement>('button[aria-pressed=true]')
  row?.scrollIntoView({ block: 'center' })
  row?.focus({ preventScroll: true })
}
function renderList() {
  if (!room) return
  const s = room
  el('minimap').replaceChildren(planMap(s, selected, choose))
  const enlarge = el('enlarge')
  const target = returnLayer && canShow(s, returnLayer)
    ? returnLayer
    : (['room', 'points', 'fusion', 'bounds'] as const).find((k) => canShow(s, k))
  enlarge.hidden = mode === 'plan' && !target
  enlarge.onclick = () => {
    openSpace(s, mode === 'plan' && target ? target : 'plan')
    if (matchMedia('(max-width: 760px)').matches) stage.scrollIntoView({ block: 'center' })
  }
  enlarge.textContent = mode === 'plan' && target ? layers[target] + ' ↗' : 'Expand ↗'
  if (lastCamera) locateCamera(lastCamera)
  const detail = el('detail')
  detail.replaceChildren()
  const focus = el('focus-item')
  focus.replaceChildren()
  if (selected) {
    const a = selected
    const text = element('div')
    text.append(element('b', label(a)), element('small', dimensions(a, spaceUnit(s))))
    if (a.boundary === 'plan-wall') {
      text.append(element('small', a.size.length === 2 ? 'Plan · length × height' : 'Plan · length only'))
    }
    focus.append(text.cloneNode(true), button('Back to list', backToList))
    detail.append(
      text,
      button('Clear', () => choose()),
    )
  }
  const next = s.bundle?.returnView
  const missed = next && s.anchors.find(a => a.role === 'surface' && a.id === next.id)
  if (missed && next) {
    if (!selected) detail.append(button('Show gap · ' + label(missed), () => choose(missed)))
    else if (selected === missed) {
      const tilt = next.aim[1] - next.from[1]
      detail.append(element('small', 'From the blue dot, aim ' + (tilt > .5 ? 'up ' : tilt < -.5 ? 'down ' : '') +
        'toward the gold mark. ' + (next.trail.length ? 'Dashes show your earlier camera path.' : '')))
    }
  }
  categories.replaceChildren()
  for (const kind of ['object', 'surface'] as const) {
    const text = kind === 'object' ? 'Objects ' + s.objects : 'Surfaces ' + s.surfaces
    categories.append(
      button(
        text,
        () => {
          role = kind
          renderList()
        },
        role === kind,
      ),
    )
  }
  inventory.replaceChildren()
  const { whole, hits } = matches(s, search.value)
  for (const a of (whole ? s.anchors : hits).filter((a) => a.role === role)) {
    const row = button('', () => choose(a === selected ? undefined : a), a === selected)
    const fraction = a.role === 'surface' ? s.bundle?.surfacePhotos?.get(a.id) : undefined
    row.append(element('span', label(a)), element('small', dimensions(a, spaceUnit(s)) +
      (fraction === undefined ? '' : ' · ' + Math.floor(fraction * 100) + '% photographed')))
    inventory.append(row)
  }
  if (!inventory.childElementCount)
    inventory.append(
      element(
        'p',
        search.value
          ? 'No matches here. Clear the search or try the other list.'
          : 'No records in this view.',
      ),
    )
}
function showNotice(text: string) {
  notice.hidden = false
  notice.textContent = text
}
// Offline, a reload loses the room on screen. The address has usually changed since the page loaded,
// so the service worker keeps no copy of it and opens the scanner's page, or the browser its error page.
// A file opened beside the library leaves ?local=1 in the address. A page loaded with it lists local
// files only.
function reloadPage() {
  if (navigator.onLine === false) {
    showNotice('You are offline. Reconnect, then reload the page.')
    return
  }
  if (room?.file && !localOnly) history.replaceState(null, '', location.pathname)
  location.reload()
}
const walkTip = 'Drag to look around. Use the buttons or arrow keys to walk inside the floor plan.'
const orbitTip = 'Drag to orbit. Scroll to zoom.'
function toggleWalk() {
  if (!scene?.walk.start) return
  const enter = !scene.walk.pose
  scene.section(enter ? 'full' : section)
  scene.walk.set(enter ? scene.walk.start : undefined)
  if (enter) media.querySelector('canvas')?.focus({ preventScroll: true })
  el('hint').textContent = (el('hint').textContent ?? '').replace(
    enter ? orbitTip : walkTip,
    enter ? walkTip : orbitTip,
  )
  viewControls()
}
const motionPanel = el('timeline') as HTMLDetailsElement
function canTour() {
  return !!scene && !scene.walk.pose && !motionPanel.open && section !== 'ceiling'
}
function syncTour() {
  const tour = controls.querySelector<HTMLButtonElement>('#open-tour')
  if (tour) tour.hidden = !canTour()
}
motionPanel.addEventListener('toggle', syncTour)
function hasSamples() {
  const scenes = room?.bundle?.scenes
  return mode === 'fusion' && scenes?.points !== undefined && scenes.points !== scenes.fusion
}
const inspectingDepth = () => depthEvidence && hasSamples()
function applySurfaceStyle() {
  const inspect = inspectingDepth()
  scene?.shade(shading, inspect, depthPhotos)
  scene?.showSamples(showSamples || inspect)
}
function viewControls() {
  controls.replaceChildren()
  el('depth-key').hidden = !inspectingDepth()
  const s = room
  if (!s) return
  if (mode === 'room' || mode === 'points' || mode === 'bounds' || mode === 'fusion') {
    if (mode === 'room' || mode === 'fusion') {
      const style = element('select')
      style.setAttribute('aria-label', 'Surface style')
      const photos = mode === 'fusion' && !!s.bundle?.depthPhotos
      if (photos) style.add(new Option('Photo detail', 'photos'))
      style.add(new Option('Original', 'original'))
      style.add(new Option('Clay', 'clay'))
      style.add(new Option('Wireframe', 'wire'))
      if (hasSamples()) style.add(new Option('Depth evidence', 'evidence'))
      style.value = inspectingDepth() ? 'evidence' :
        photos && depthPhotos && shading === 'original' ? 'photos' : shading
      style.onchange = () => {
        const previous = inspectingDepth()
        if (mode === 'fusion') depthEvidence = style.value === 'evidence'
        if (photos && (style.value === 'photos' || style.value === 'original')) depthPhotos = style.value === 'photos'
        if (style.value !== 'evidence') shading = style.value === 'photos' ? 'original' : style.value as Shading
        applySurfaceStyle()
        if (previous !== inspectingDepth()) {
          viewControls()
          controls.querySelector('select')?.focus({ preventScroll: true })
        }
      }
      controls.append(style)
    }
    if (scene?.walk.start) {
      controls.append(button(scene.walk.pose ? 'Exit walk' : 'Walk', toggleWalk, !!scene.walk.pose))
      if (scene.walk.pose) {
        controls.append(
          button('Turn left', () => scene?.walk.move(0, 0.36)),
          button('Forward', () => scene?.walk.move(0.35)),
          button('Back', () => scene?.walk.move(-0.35)),
          button('Turn right', () => scene?.walk.move(0, -0.36)),
        )
        return
      }
    }
    if (scene) {
      const tour = button('Tour', () => {
        if (scene && canTour()) closeTour = openTour(scene, s)
      })
      tour.id = 'open-tour'
      tour.hidden = !canTour()
      controls.append(tour)
    }
    const reset = button('Reset', () => {
      if (selected) return choose()
      scene?.select()
      if (section === 'ceiling') scene?.reset(true)
    })
    controls.append(
      button('−', () => scene?.zoom(0.8)),
      button('+', () => scene?.zoom(1.25)),
      button('Top', () => scene?.reset(true)),
      reset,
    )
    if (hasSamples() && !inspectingDepth()) {
      controls.append(button('Show samples', () => {
        showSamples = !showSamples
        scene?.showSamples(showSamples)
        viewControls()
      }, showSamples))
    }
    if ((mode === 'room' && (s.joint || s.bundle)) || mode === 'fusion') {
      if ((s.bundle?.reconstructed || mode === 'fusion') && s.height)
        controls.append(
          button(
            'Hide ceiling',
            () => {
              openRoof = !roofHidden()
              if (selected?.tag === 'CEILING') return choose()
              scene?.cut(frontCut, roofHidden())
              viewControls()
            },
            roofHidden(),
          ),
        )
      controls.append(
        button(
          'Cut away front',
          () => {
            frontCut = !frontCut
            scene?.cut(frontCut, roofHidden())
            viewControls()
          },
          frontCut,
        ),
      )
    }
    if (mode === 'points') {
      const size = element('input')
      size.type = 'range'
      size.min = '1'
      size.max = '12'
      size.value = String(dots)
      const desc = element('label', 'Dot size ')
      desc.append(size)
      size.oninput = () => {
        dots = Number(size.value)
        scene?.size(dots)
      }
      const select = element('select')
      select.setAttribute('aria-label', 'Cloud section')
      for (const [id, title] of [
        ['open', 'Cutaway'],
        ['full', 'All points'],
        ['ceiling', 'Ceiling'],
      ])
        if (s.height || id === 'full') select.add(new Option(title, id))
      select.value = section
      select.onchange = () => {
        section = select.value as Section
        syncTour()
        scene?.section(section)
        scene?.reset(section === 'ceiling' || section === 'full')
      }
      controls.append(desc, select)
    }
  }
  if (mode === 'room' || mode === 'points' || mode === 'video' || mode === 'live') {
    if (mode === 'room' && s.hasDirect && !before)
      controls.append(
        button(
          'Photo colours only',
          () => {
            direct = !direct
            void view(true)
          },
          direct,
        ),
      )
    if (s.detail && !(mode === 'room' && direct) && (!before || mode === 'video')) {
      const preset = element('select')
      preset.setAttribute('aria-label', 'Reconstruction')
      preset.add(new Option('Geometry first', 'geometry'))
      preset.add(new Option('Image detail', 'detail'))
      preset.value = detailField ? 'detail' : 'geometry'
      preset.onchange = () => {
        detailField = preset.value === 'detail'
        void view(true)
      }
      controls.append(preset)
    }
    if (mode === 'live' || s.bundle) return
    const versions = element('div')
    versions.className = 'versions'
    versions.append(
      button(
        mode === 'video' ? 'Compare' : 'Before',
        () => {
          before = true
          void view(true)
        },
        before,
      ),
      button(
        mode === 'video' ? 'Play tour' : 'After',
        () => {
          before = false
          void view(true)
        },
        !before,
      ),
    )
    controls.append(versions)
  }
}
async function view(keepPose = false, planFallback = false) {
  if (keepPose && scene) saved = scene.pose()
  const pose = keepPose ? saved : undefined
  const s = room
  if (!s) return
  clear()
  updateUrl()
  const job = epoch
  stage.className = mode
  // Deep links to a saved plan must also restore measured inventory and all available layers.
  if (
    !planFallback &&
    current?.space !== s &&
    (s.file || (s.source && (s.source.built || mode !== 'plan')))
  ) {
    showNotice('Opening room…')
    const request = (pending = new AbortController())
    try {
      const source = s.source
      const bytes = s.file
        ? await s.file.arrayBuffer()
        : await readRoomResponse(
            await fetch(apiUrl(source!.built ? source!.model : source!.primary), {
              credentials: apiCredentials(),
              cache: 'no-store',
              redirect: 'error',
              signal: request.signal,
            }),
          )
      if (job !== epoch) return
      setBundle(s, bytes)
      resetCutaway(s)
      const id = selected?.id ?? (params.get('room') === s.key ? params.get('item') : undefined)
      selected = s.anchors.find((a) => a.id === id)
      if (selected) role = selected.role
      openSpace(s, mode)
    } catch {
      if (job !== epoch) return
      mode = 'plan'
      await view(false, true)
      el('hint').textContent = s.file
        ? 'This file could not be opened. Choose a self-contained GLB.'
        : 'Could not open this model. Build the room again or check the original scan in the editor.'
    }
    return
  }
  for (const [key, value] of Object.entries(layers)) {
    const k = key as Mode
    if (!canShow(s, k)) continue
    el('layers').append(
      button(k === 'live' && s.bundle ? 'Live NeRF' : value, () => openSpace(s, k), k === mode),
    )
  }
  const prefix = detailField && s.detail ? 'detail-' : ''
  const fieldPath = s.path + prefix
  if (s.path && s.hasArchive) {
    download.href = fieldPath + 'atlas.glb'
    download.download = s.key + (prefix ? '-detail' : '') + '.glb'
  }
  const hint = el('hint')
  if (mode === 'plan') {
    const dates = datedScans(data, s)
    if (dates.length > 1 && dates.includes(s)) {
      const picker = element('select')
      const caption = element('label', 'Scans in this space ')
      for (const entry of dates) {
        picker.add(new Option(new Date(entry.captured!).toLocaleString() + ' · ' + entry.name, entry.key))
      }
      picker.value = s.key
      picker.onchange = () => {
        const next = dates.find((entry) => entry.key === picker.value)
        if (next) openSpace(next, 'plan')
      }
      caption.append(picker)
      controls.append(caption)
    }
    media.append(planMap(s, selected, choose))
    hint.textContent =
      'Select a dot or an item in the list to locate it. Blue marks windows, gold marks doors.'
    return
  }
  viewControls()
  if (mode === 'live') {
    showNotice('Loading the trained NeRF…')
    const fallback = () => {
      if (job !== epoch) return
      if (!s.hasVideo) {
        showNotice('The live NeRF could not load. Try a different layer.')
        controls.replaceChildren(button('View geometry', () => openSpace(s, 'room')))
        return
      }
      showNotice('Live rendering is unavailable. The recorded NeRF tour uses the same model.')
      controls.replaceChildren(button('Play NeRF tour', () => openSpace(s, 'video')))
    }
    const request = new AbortController()
    pending = request
    try {
      const { readField, interactiveField } = await import('./field')
      if (job !== epoch) return
      const data = await readField(fieldPath, request.signal, !!s.joint || !!s.bundle, current?.bytes)
      if (job !== epoch) return
      const canvas = element('canvas')
      media.replaceChildren(canvas)
      notice.hidden = true
      release = interactiveField(
        canvas,
        controls,
        data,
        fallback,
        (position) => {
          if (job !== epoch) return
          lastCamera = position
          locateCamera(position)
        },
        fieldPosition,
        saved?.walk,
      )
      hint.textContent =
        'Live NeRF · ' +
        (saved?.walk && !controls.querySelector('option[value="4"]')
          ? 'Your walk position is outside the trained area. Showing a preset. '
          : '') +
        (s.plan.rooms.length ? 'The arrow marks your position on the plan. ' : '') +
        'Drag to turn or use W A S D to move a short distance.'
    } catch (err) {
      if (job !== epoch) return
      console.warn(err)
      fallback()
    }
    return
  }
  if (mode === 'video') {
    if (!before) {
      const v = element('video')
      v.muted = true
      v.loop = true
      v.controls = true
      v.autoplay = !matchMedia('(prefers-reduced-motion: reduce)').matches
      v.playsInline = true
      v.poster = fieldPath + 'nerf.jpg'
      v.src = fieldPath + 'nerf.mp4'
      v.onerror = () => {
        if (job === epoch) showNotice('Playback unavailable. Open a rendered view below.')
      }
      media.append(v)
      hint.textContent =
        'A camera move rendered from the trained NeRF. The room itself is static. Pause or scrub to inspect details.'
    } else {
      const old = element('img'),
        current = element('img')
      old.src = s.path + 'before' + stillNumber + '.png'
      current.src = fieldPath + 'after' + stillNumber + '.png'
      const frame = element('select')
      frame.setAttribute('aria-label', 'Comparison viewpoint')
      for (let i = 0; i < 4; i++) frame.add(new Option('View ' + (i + 1), String(i)))
      frame.value = String(stillNumber)
      frame.onchange = () => {
        stillNumber = Number(frame.value)
        void view()
      }
      controls.prepend(frame)
      old.alt = s.joint ? 'Previous image detail model' : 'Previous wide model'
      current.alt = s.joint ? 'Joint surface and appearance model' : 'Geometry-guided model'
      for (const [img, title] of [
        [old, s.joint ? 'Before · image detail' : 'Before · wide field'],
        [current, s.joint ? 'After · combined' : prefix ? 'After · image detail' : 'After · geometry first'],
      ] as const) {
        const fig = element('figure')
        fig.append(img, element('figcaption', title))
        media.append(fig)
      }
      hint.textContent = 'Same camera, two trained models. Use the view selector to check four angles.'
    }
    const still = element('a', 'Open full-size render ↗')
    still.href = fieldPath + (before ? 'after' + stillNumber + '.png' : 'after.png')
    still.target = '_blank'
    still.rel = 'noopener'
    controls.prepend(still)
    const quality = prefix ? s.detailScore : s.guidedScore
    if (before && quality)
      hint.textContent += ' Test images scored ' + quality.toFixed(1) + ' dB before the final fit.'
    return
  }
  showNotice(loadingNotice(mode))
  let codeLoaded = false
  try {
    const { Scene } = await import('./scene')
    codeLoaded = true
    if (job !== epoch) return
    const separate = !!s.bundle && !planFitsScan(s.plan)
    const modelSpace = separate
      ? { ...s, anchors: s.bundle!.anchors, plan: { floorZ: 0, walls: [], rooms: [] }, height: 0 }
      : s
    const stageScene = new Scene(media, modelSpace, choose, (position) => {
      if (separate) return
      lastCamera = position
      if (position) locateCamera(position)
      else el('minimap').querySelector('path.camera')?.remove()
    })
    scene = stageScene
    await scene.load(mode, before, direct, Boolean(prefix), current?.bytes)
    if (job !== epoch) return
    if (mode === 'points' && !s.height) {
      section = 'full'
      viewControls()
    }
    if (mode === 'room' || mode === 'fusion') applySurfaceStyle()
    scene.size(dots)
    scene.cut((mode === 'room' || mode === 'fusion') && frontCut, roofHidden())
    scene.section(section)
    scene.select(selected && modelSpace.anchors.includes(selected) ? selected : undefined)
    if (section === 'ceiling') scene.reset(true)
    else if (pose) scene.restore(pose)
    if (scene.walk.pose) scene.section('full')
    viewControls()
    if (s.bundle?.tracking) release = timeline(scene, s.bundle.tracking, motion, modelSpace.anchors, choose)
    const navigation = (scene.walk.pose ? walkTip : orbitTip) +
      (separate ? ' Plan positions are shown in 2D only. The plan has no verified alignment to this model.' : '')
    notice.hidden = true
    if (s.bundle) {
      const b = s.bundle
      const photo = b.texture !== undefined ? Math.round(100 * b.texture) + '% photo colour. ' : ''
      const estimate = b.estimated !== undefined ? Math.round(100 * b.estimated) + '% estimated colour. ' : ''
      const missing = b.missing && b.missing >= 0.005 ? Math.round(100 * b.missing) + '% uncoloured. ' : ''
      const neural = b.fieldDamaged
        ? 'The embedded NeRF is unavailable. '
        : !b.hasField
          ? 'No trained NeRF in this file. ' + (s.file && b.fieldNote ? b.fieldNote + ' ' : '')
          : ''
      hint.textContent =
        (mode === 'fusion'
          ? 'Surface estimated from overlapping depth samples. ' +
            (b.depthPhotos
              ? Math.round(100 * b.depthPhotos.fraction) + '% of Photo detail samples use two views. Other colours come from vertices. '
              : '') +
            (hasSamples() ? 'Choose Depth evidence to compare points and surface. ' : '')
          : mode === 'points'
          ? b.pointCount.toLocaleString() +
            (b.pointCount === 1 ? ' point. ' : ' points. ') +
            (b.pointSource ? 'Source · ' + b.pointSource + '. ' : '')
          : mode === 'bounds'
            ? 'Object and surface boundaries. '
            : photo + estimate + missing) +
        neural +
        navigation
      return
    }
    const score = before ? s.before : prefix ? s.detail : s.after
    const tip =
      mode === 'points' && score
        ? score.points.toLocaleString() +
          ' learned points. ' +
          score.floor.toFixed(0) +
          '% floor and ' +
          score.ceiling.toFixed(0) +
          '% ceiling coverage within 10 cm of the measured planes.'
        : mode === 'bounds'
          ? 'Measured planes and object boundaries. Furniture is shown as boxes.'
          : before
            ? s.joint
              ? 'Previous geometry-first mesh.'
              : 'Original triangle projection.'
            : s.hasDirect
              ? Math.round(100 * (s.texture ?? 0)) +
                '% photo colour' +
                (direct
                  ? ''
                  : ', ' +
                    Math.round(100 * ((prefix ? s.detailTexture : s.estimated) ?? 0)) +
                    (s.joint
                      ? '% estimated from the field and nearby surface colours'
                      : '% colour estimated from nearby NeRF points')) +
                (direct || !s.joint || (s.missing ?? 0) > 0.0001 ? '. Slate marks missing colour.' : '.')
              : 'Native mesh. Slate marks missing colour.'
    hint.textContent =
      (s.joint && !before && mode === 'room'
        ? s.rebuilt
          ? 'Rebuilt from NeRF depth and measured room geometry. '
          : 'Measured mesh. '
        : '') +
      tip +
      ' ' +
      navigation
  } catch (err) {
    if (job !== epoch) return
    console.warn(err)
    scene?.dispose()
    scene = undefined
    showNotice(sceneFailureNotice(codeLoaded, !!s.file))
    controls.replaceChildren(button('Floor plan', () => openSpace(s, 'plan')))
    if (!codeLoaded) controls.prepend(button('Reload page', reloadPage))
    if (s.hasVideo) controls.append(button('NeRF tour', () => openSpace(s, 'video')))
  }
}
async function start() {
  el('source').textContent = localOnly ? 'Local files' : lab ? 'Meta XR Simulator' : 'Space library'
  editor.href = editorPath()
  const file = el('file') as HTMLInputElement
  el('import').onclick = () => file.click()
  file.onchange = async () => {
    const chosen = file.files?.[0]
    file.value = ''
    if (!chosen) return
    const revision = epoch
    try {
      if (chosen.size > roomByteLimit) throw Error('File too large')
      const bytes = await chosen.arrayBuffer()
      if (revision !== epoch) return
      const s: Space = {
        key: 'local',
        scanId: '',
        slug: '',
        objects: 0,
        surfaces: 0,
        height: 0,
        area: 0,
        anchors: [],
        plan: { floorZ: 0, walls: [], rooms: [] },
        name: chosen.name.replace(/\.glb$/i, ''),
        file: chosen,
      }
      setBundle(s, bytes)
      data = [s, ...data.filter((entry) => !entry.file)]
      search.value = ''
      openSpace(s, 'room')
    } catch {
      if (revision === epoch)
        el('hint').textContent = 'Choose a self-contained GLB with a mesh or points, up to 96 MB.'
    }
  }
  el('all').onclick = () => showAll()
  el('index').onclick = () => showAll('objects')
  search.oninput = () => {
    if (room) {
      library()
      renderList()
    } else showAll(directory)
  }
  if (localOnly || appHasNoServer()) {
    showAll()
    el('title').textContent = 'Open a room'
    el('subtitle').textContent =
      'View a textured model, point cloud or embedded NeRF without uploading the file.'
    media.replaceChildren(button('Choose a GLB file', () => file.click()))
    return
  }
  const revision = epoch
  const scans = lab ? await readAtlas() : await listScans()
  data = [...data.filter((entry) => entry.file), ...scans]
  if (revision !== epoch) {
    library()
    return
  }
  const requested = params.get('view')
  if (requested === 'objects' || requested === 'surfaces') {
    showAll(requested)
    return
  }
  const keyFromLink = params.get('room')
  const s = keyFromLink
    ? data.find((r) => r.key === keyFromLink)
    : data.find((r) => r.key === 'LivingRoom') ?? data[0]
  if (!s || requested === 'all' || (!lab && !keyFromLink)) {
    showAll()
    if (!s && keyFromLink && requested !== 'all') {
      el('title').textContent = 'Room unavailable'
      el('subtitle').textContent = 'Check your server and account or choose another space below.'
    }
    return
  }
  detailField = params.get('field') === 'detail' && !!s.detail
  const key = params.get('view') ?? ''
  openSpace(s, Object.hasOwn(layers, key) ? (key as Mode) : 'room')
  if (lab && params.get('version') === 'before') {
    before = true
    void view()
  } else if (params.get('colour') === 'photos' && s.hasDirect) {
    direct = true
    void view()
  }
  const item = s.anchors.find((a) => a.id === params.get('item'))
  if (item && !pending) choose(item)
}
followSystemBar()
start().catch(() => {
  if (room?.file) return
  el('stats').textContent = 'Library unavailable'
  showNotice('Open the editor to sign in or reconnect to your Scan server.')
})
