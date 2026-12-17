import * as THREE from 'three'
import { isolateLayer } from './space-focus.ts'
import { explorePath, readRendering, readRooms, roomMedia } from './space-media.ts'
import type { Splat4DLayer } from './splat4d-layer.ts'

interface Choice {
  label: string
  points?: boolean
  read(): Promise<THREE.Object3D[]> | THREE.Object3D[]
}

export interface SpaceSelection {
  id: string
  root: THREE.Object3D
  choices: Record<string, Choice>
  motion?: Splat4DLayer
}

interface Host {
  slug(): string | undefined
  privateView(): boolean
  selected(): SpaceSelection | null
  parse(bytes: ArrayBuffer): Promise<THREE.Object3D>
  dispose(root: THREE.Object3D): void
  changed(): void
  navigate(page: 'room' | 'objects' | 'plan' | 'time'): void
  motion(layer: Splat4DLayer, playing: boolean): void
}

/** The space bar acts on the selected scan. Its solo view is temporary, even across a reload of the same scan. */
export function mountSpaceViews(host: Host) {
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById('space-' + id) as T
  const bar = el('views')
  const visual = el<HTMLSelectElement>('visual')
  const size = el<HTMLInputElement>('dot-size')
  const cut = el<HTMLInputElement>('cut')
  const frame = el<HTMLInputElement>('frame')
  const play = el('play')
  const dialog = el<HTMLDialogElement>('video')
  const film = dialog.querySelector('video')!
  const note = dialog.querySelector('p')!
  const caption = note.textContent
  const link = el<HTMLAnchorElement>('explore')
  const meta = document.querySelector<HTMLMetaElement>('meta[name="scan-explore"]')?.content
  const map = document.getElementById('schematic-map-panel')!
  const things = document.getElementById('tab-btn-things')!
  let catalogue: unknown
  let requested = false
  let pending: AbortController | null = null
  let session: { root: THREE.Object3D, targets: THREE.Object3D[], overlay?: THREE.Object3D } | null = null
  let mask: ReturnType<typeof isolateLayer> | null = null
  let root: THREE.Object3D | undefined
  let media: ReturnType<typeof roomMedia> = null
  let message = ''

  function pages() {
    const plan = !map.hidden
    const objects = !plan && things.getAttribute('aria-selected') === 'true'
    el('plan').setAttribute('aria-pressed', String(plan))
    el('objects').setAttribute('aria-pressed', String(objects))
    el('room').setAttribute('aria-pressed', String(!plan && !objects))
  }
  const observer = new MutationObserver(pages)
  observer.observe(map, { attributes: true, attributeFilter: ['hidden'] })
  observer.observe(things, { attributes: true, attributeFilter: ['aria-selected'] })
  for (const page of ['room', 'objects', 'plan', 'time'] as const) {
    el(page).addEventListener('click', () => {
      if (page === 'objects' || page === 'time') reset()
      host.navigate(page)
      pages()
    })
  }

  function closeFilm() {
    film.pause()
    film.removeAttribute('src')
    film.removeAttribute('poster')
    film.load()
    dialog.close()
  }
  el('video-close').addEventListener('click', closeFilm)
  dialog.addEventListener('cancel', closeFilm)
  film.addEventListener('error', () => {
    if (dialog.open) note.textContent = 'The rendered video could not load. Close this window to return to the scan.'
  })
  el('film').addEventListener('click', () => {
    if (!media?.video || !host.privateView() || host.selected()?.root !== root) return
    note.textContent = caption
    film.poster = media.base + 'nerf.jpg'
    film.src = media.base + 'nerf.mp4'
    dialog.showModal()
    void film.play().catch(() => { /* Native controls remain usable if playback requires another tap. */ })
  })

  let clock: Splat4DLayer | undefined
  let frameNumber = -1
  function tick(eye?: THREE.Vector3) {
    if (eye && mask?.count) mask.cutaway(cut.checked ? eye : null)
    if (!clock) return
    const n = Math.min(clock.frameCount - 1, Math.floor(clock.playhead * clock.fps))
    if (n === frameNumber) return
    frameNumber = n
    frame.value = String(n)
    const text = (n + 1) + ' / ' + clock.frameCount
    frame.setAttribute('aria-valuetext', 'Frame ' + text)
    el('position').textContent = text
  }
  play.addEventListener('click', () => {
    if (!clock) return
    reset()
    if (clock.playing) {
      clock.pause()
      host.motion(clock, false)
    } else host.motion(clock, true)
    play.textContent = clock.playing ? 'Pause 4D' : 'Play 4D'
  })
  frame.addEventListener('input', () => {
    if (!clock) return
    const index = Number(frame.value)
    reset()
    clock.pause()
    host.motion(clock, false)
    clock.setPlayhead(index / clock.fps)
    play.textContent = 'Play 4D'
    tick()
  })

  function unwind() {
    mask?.restore()
    mask = null
  }

  function reset(redraw = true) {
    const wasActive = session || pending
    unwind()
    pending?.abort()
    pending = null
    if (session?.overlay) {
      session.overlay.removeFromParent()
      host.dispose(session.overlay)
    }
    session = null
    message = ''
    visual.value = ''
    el('cutaway').hidden = el('size').hidden = true
    if (dialog.open) closeFilm()
    if (redraw && wasActive) host.changed()
  }

  function choices(selection: SpaceSelection): Record<string, Choice> {
    const result = selection.choices
    if (media) {
      for (const kind of ['surface', 'points'] as const) {
        const isPoints = kind === 'points'
        if (isPoints && !media.points) continue
        result[kind] = {
          label: isPoints ? 'NeRF point cloud' : 'Textured surface',
          points: isPoints,
          read: async () => {
            const bytes = await readRendering(media!.base, kind, pending!.signal)
            const group = await host.parse(bytes)
            group.userData['visualPreview'] = true
            group.traverse(node => { node.raycast = () => {} })
            return [group]
          },
        }
      }
    }
    return result
  }

  visual.addEventListener('change', async () => {
    const key = visual.value
    reset(false)
    host.navigate('room')
    const selected = host.selected()
    const choice = selected && choices(selected)[key]
    if (!choice || !selected) return host.changed()
    visual.value = key
    const task = pending = new AbortController()
    cut.checked = key === 'points'
    message = 'Loading ' + choice.label + '…'
    host.changed()
    try {
      const targets = await choice.read()
      const overlay = targets[0]?.userData['visualPreview'] ? targets[0] : undefined
      if (task.signal.aborted || selected.root !== host.selected()?.root || (overlay && !host.privateView())) {
        if (overlay) host.dispose(overlay)
        return
      }
      if (overlay) selected.root.add(overlay)
      if (!targets.length) throw new Error('No visible layer')
      session = {root: selected.root, targets, overlay}
      message = ''
    } catch {
      if (task.signal.aborted) return
      visual.value = ''
      message = 'Could not open ' + choice.label + '. Check Layers or try again.'
    } finally {
      if (pending === task) {
        pending = null
        host.changed()
      }
    }
  })
  size.addEventListener('input', () => {
    mask?.resize(Number(size.value))
    el('size').querySelector('output')!.textContent = size.value + ' px'
  })

  /** Called after the editor has applied its ordinary visibility switches. */
  function sync() {
    const slug = host.slug()
    const selection = host.selected()
    const href = explorePath(meta, location.origin, host.privateView())
    const path = href && selection && slug ? roomMedia(catalogue, slug, selection.id) : null
    if (selection?.root !== root || (media && media.base !== path?.base)) reset(false)
    root = selection?.root
    media = path
    bar.hidden = !slug
    link.hidden = !host.privateView()
    if (link.hidden) link.removeAttribute('href')
    else {
      const room = media?.key ?? selection?.id
      link.href = (href ?? '/explore.html') + (room ? '?room=' + encodeURIComponent(room) : '')
    }
    if (slug && href && selection && !requested) {
      requested = true
      void readRooms().then(rooms => {
        catalogue = rooms
        host.changed()
      }).catch(() => { /* An optional site catalog cannot block normal scan layers. */ })
    }
    el('time').hidden = document.getElementById('timeline-scrubber')!.hidden
    el('film').hidden = !media?.video
    clock = selection?.motion
    el('motion').hidden = !clock
    if (clock) {
      frame.max = String(clock.frameCount - 1)
      play.textContent = clock.playing ? 'Pause 4D' : 'Play 4D'
      frameNumber = -1
      tick()
    }
    const list = selection ? choices(selection) : {}
    visual.parentElement!.hidden = !Object.keys(list).length
    const keys = Object.keys(list)
    if (keys.join(',') !== visual.dataset['keys']) {
      visual.dataset['keys'] = keys.join(',')
      const previous = visual.value
      visual.replaceChildren(new Option('My layers', ''), ...keys.map(key => new Option(list[key].label, key)))
      visual.value = list[previous] ? previous : ''
    }
    let status = message
    if (session) {
      mask = isolateLayer(session.root, session.targets, Number(size.value))
      el('cutaway').hidden = el('size').hidden = !mask.count
      status = mask.count ? mask.count.toLocaleString() + ' points' : ''
      if (visual.value === 'points') status += ' · Learned from images and geometry'
    }
    if (el('status').textContent !== status) el('status').textContent = status
  }

  // A manual layer change always returns to editable layers, including changes made with a keyboard.
  for (const id of ['view-menu', 'tab-layers']) document.getElementById(id)?.addEventListener('change', () => reset(), true)
  for (const id of ['view-show-all', 'view-hide-all', 'btn-move', 'btn-add-object', 'btn-measure', 'btn-measure-area']) {
    document.getElementById(id)?.addEventListener('click', () => reset(), true)
  }
  for (const control of ['cloud', 'labels', 'bounds']) document.getElementById('btn-toggle-' + control)?.addEventListener('click', () => reset(), true)
  return { sync, tick, unwind, reset, get active() { return session?.root } }
}
