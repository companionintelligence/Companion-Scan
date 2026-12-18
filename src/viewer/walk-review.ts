import './walk-review.css'
import { roomSource, roomArtifact, type RoomJob } from '../explore/room-job.ts'
import type { ScanManifest } from '../world/types.ts'
import {
  canReviewWalk,
  matchesRoom,
  reviewInput,
  solvedViews,
  groupedTags,
  openingFrame,
  pathDiagram,
  type Frame,
  type Layer,
} from './walk-model.ts'
import { keyframePath, SESSION_MAX_FRAMES } from './mac-splat-plan.ts'
import { readBodyWithin, splatCountProblem } from './scan-layers.ts'
import { detectSplatDeviceClass } from './splat-budget.ts'
import { walkStage } from './walk-stage.ts'

interface Host {
  scan: ScanManifest
  slug: string
  jobs: RoomJob[]
  api: (path: string, init: RequestInit) => Promise<Response>
  file: (path: string, init: RequestInit) => Promise<Response>
  current: () => boolean
}

const labels = {
  photo: 'Tagged photos',
  plan: 'Floor plan',
  points: 'Point cloud',
  splat: 'Gaussian splat',
  room: '3D room',
} as const

export function openWalk(host: Host, initial: Layer) {
  const { scan, slug } = host
  const id = scan.sessionId
  if (!id || !canReviewWalk(scan) || !host.current()) return
  const dialog = document.createElement('dialog')
  dialog.className = 'walk-review'
  dialog.setAttribute('aria-label', 'Review scan')
  dialog.innerHTML = `
    <header>
      <div><h2>Review scan</h2><small class="wr-summary">Opening saved walk…</small></div>
      <nav aria-label="Scan layer"></nav>
      <button class="wr-close">Back to editor</button>
    </header>
    <div class="wr-layout">
      <aside class="wr-panel">
        <div class="wr-count">Photo tags <span>Views</span></div>
        <div class="wr-list"></div>
        <p class="wr-note">Labels are predictions. A ? marks conflicting guesses. Pick a label to see its photos.</p>
      </aside>
      <div class="wr-stage">
        <div class="wr-media">
          <div class="wr-photo" hidden><div class="wr-image"></div></div>
          <img alt="Saved floor plan" class="wr-plan" hidden>
          <canvas hidden aria-label="Drag to orbit the selected 3D layer"></canvas>
          <div class="wr-message" role="status">Loading…</div>
        </div>
        <div class="wr-tools"><span class="wr-current" aria-live="polite"></span><button class="wr-samples" hidden>Surface points</button><button class="wr-reset" hidden>Reset view</button></div>
      </div>
    </div>
    <footer><button class="wr-prev" aria-label="Previous view">‹</button>
    <input type="range" min="1" max="1" aria-label="Viewpoint" value="1">
    <span class="wr-position"></span><button class="wr-next" aria-label="Next view">›</button></footer>`
  const find = <T extends HTMLElement = HTMLElement>(s: string) => dialog.querySelector<T>(s)!
  const media = find('.wr-media'),
    photo = find('.wr-photo'),
    box = find('.wr-image')
  const plan = find<HTMLImageElement>('.wr-plan'),
    canvas = find<HTMLCanvasElement>('canvas')
  const slider = find<HTMLInputElement>('input'),
    reset = find('.wr-reset')
  const samples = find<HTMLButtonElement>('.wr-samples')
  const list = find('.wr-list'),
    note = find('.wr-current'),
    msg = find('.wr-message')
  const cancel = new AbortController()
  const allowed = () => !cancel.signal.aborted && host.current()
  const init: RequestInit = { signal: cancel.signal, cache: 'no-store', redirect: 'error' }
  const session = '/sessions/' + encodeURIComponent(id)
  const base = '/scans/' + encodeURIComponent(id)
  let photoUrl = '',
    planUrl = '',
    version = 0
  let stage: ReturnType<typeof walkStage> | undefined
  let width = 0,
    height = 0
  const fit = () => {
    if (!width || !height) return
    const s = Math.min(media.clientWidth / width, media.clientHeight / height)
    box.style.width = width * s + 'px'
    box.style.height = height * s + 'px'
  }
  const size = new ResizeObserver(fit)
  size.observe(media)
  const close = () => {
    if (cancel.signal.aborted) return
    cancel.abort()
    size.disconnect()
    stage?.dispose()
    URL.revokeObjectURL(photoUrl)
    URL.revokeObjectURL(planUrl)
    dialog.close()
    dialog.remove()
  }
  find('.wr-close').onclick = close
  dialog.addEventListener('close', close)
  dialog.addEventListener('keydown', (e) => e.stopPropagation())
  document.body.append(dialog)
  dialog.showModal()

  async function open() {
    const api = async (path: string) => {
      const r = await host.api(path, init)
      if (!r.ok) throw Error('Unavailable')
      return r.json()
    }
    const [record, raw] = await Promise.all([
      api(session),
      api(
        '/worlds/' +
          encodeURIComponent(slug) +
          '/frames/' +
          encodeURIComponent(scan.scanId) +
          '?limit=' +
          SESSION_MAX_FRAMES,
      ),
    ])
    if (!allowed()) return close()
    const walk = reviewInput(scan.scanId, id!, record, raw)
    const frames = walk.frames
    const room = roomSource(slug, scan.scanId, scan.filename, host.jobs)
    const artifact = room?.latest && roomArtifact(room.latest, room.model)
    const hasRoom = matchesRoom(walk, artifact?.metadata)
    let coverage = '',
      sampleCount = 0,
      showSamples = false
    const head = find('h2')
    const time = new Date(record.startedAt)
    head.textContent = 'Walk · ' + frames.length + ' photos'
    find('.wr-summary').textContent = [
      Number.isFinite(time.getTime())
        ? time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : '',
      walk.total + ' tag observations',
    ]
      .filter(Boolean)
      .join(' · ')
    let filter = '',
      current = openingFrame(frames),
      layer: Layer = initial,
      shown: Frame[] = frames
    let solved = new Map<number, number[]>()
    let lens: { fy?: number; height?: number } | undefined
    const loaded: Partial<Record<Layer, Promise<void>>> = {}
    const buttons = new Map<Layer, HTMLButtonElement>()
    const tagButtons = new Map<string, HTMLButtonElement>()
    for (const name of Object.keys(labels) as Layer[]) {
      const b = document.createElement('button')
      if (name === 'room' && !hasRoom) continue
      b.textContent = labels[name]
      b.onclick = () => void switchTo(name)
      buttons.set(name, b)
      find('nav').append(b)
    }
    for (const [label, count] of [
      ['', frames.length] as const,
      ...[...walk.counts].sort((a, b) => b[1] - a[1]),
    ]) {
      const b = document.createElement('button'),
        n = document.createElement('span')
      b.textContent = label || 'All photos'
      n.textContent = String(count)
      b.append(n)
      b.onclick = () => {
        filter = label
        void switchTo('photo')
      }
      list.append(b)
      tagButtons.set(label, b)
    }
    const one = async (suffix: string) => {
      const r = await host.file(base + suffix, init)
      if (!r.ok) throw Error('Missing layer')
      return r
    }
    async function load(layer: Layer) {
      if (layer === 'photo') return
      if (layer === 'plan') {
        const r = await host.file(base + '.floor-plan.json', init)
        if (r.status === 404) {
          const path = pathDiagram(walk.tracked)
          if (!path) throw Error('no-plan')
          if (!allowed()) return
          planUrl = URL.createObjectURL(new Blob([path], { type: 'image/svg+xml' }))
          plan.src = planUrl
          await plan.decode()
          plan.alt = 'Top-down camera path. No measured floor plan.'
          plan.dataset.description =
            'For measured walls, floor and ceiling, grant room access on the headset before scanning.'
          return
        }
        if (!r.ok) throw Error('Plan unavailable')
        const p = await r.json()
        const svg = await (await one('.floor-plan.svg')).blob()
        if (!allowed()) return
        planUrl = URL.createObjectURL(svg)
        plan.src = planUrl
        await plan.decode()
        plan.alt = 'Floor plan'
        plan.dataset.description = [
          Number.isFinite(p.areaM2) ? p.areaM2 + ' m²' : '',
          Number.isFinite(p.ceilingHeightM) ? p.ceilingHeightM + ' m ceiling' : '',
          Number.isInteger(p.wallCount) ? p.wallCount + ' walls' : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return
      }
      const device = detectSplatDeviceClass()
      if (!allowed()) return
      stage ??= walkStage(canvas)
      const poses = await api(session + '/colmap.poses.json').catch(() => null)
      lens = poses?.camera
      if (layer === 'room') {
        if (!hasRoom) throw Error('No aligned model')
        const bytes = await readBodyWithin(await one('.glb/room.glb'), device)
        if (!allowed()) return
        const m = await stage.room(bytes, walk.tracked[0]!.epoch)
        sampleCount = m.pointCount
        const pct = (v: number | undefined) => (v === undefined ? '—' : Math.round(v * 100) + '%')
        coverage = [
          m.reconstructed === 'mesh' ? 'Mesh' : 'Planes',
          pct(m.texture) + ' photographed',
          pct(m.estimated) + ' estimated',
          pct(m.missing) + ' missing',
        ].join(' · ')
      } else if (layer === 'points') {
        solved = solvedViews(poses?.frames, frames)
        if (!solved.size) throw Error('No camera solve')
        const bytes = await readBodyWithin(await one('.glb'), device)
        if (allowed()) await stage.cloud(bytes)
      } else {
        const info = await (await one('.splat-train.manifest.json')).json()
        if (
          info.status !== 'ok' ||
          info.quality?.degenerate ||
          info.poseFrame !== 'capture' ||
          !walk.tracked.length
        )
          throw Error('No tracked fit')
        if (
          !Number.isSafeInteger(info.gaussianCount) ||
          info.gaussianCount < 1 ||
          splatCountProblem(info.gaussianCount, device)
        )
          throw Error('Budget')
        const bytes = await readBodyWithin(await one('.splat.ply'), device)
        if (allowed()) await stage.splat(bytes)
      }
    }
    const message = (text: string) => {
      msg.textContent = text
      msg.hidden = !text
    }
    const draw = async (pos: number) => {
      const token = ++version
      const f = shown[pos]
      if (!f || !allowed()) return
      current = f
      slider.value = String(pos + 1)
      find('.wr-position').textContent = pos + 1 + ' / ' + shown.length
      note.textContent = 'Photo ' + (f.index + 1)
      if (layer === 'photo') {
        photo.hidden = true
        box.replaceChildren()
        message('Loading photo…')
        try {
          const r = await host.api(keyframePath(id!, f.index), init)
          if (!r.ok) throw Error('Missing photo')
          const blob = await r.blob()
          if (!allowed() || token !== version) return
          URL.revokeObjectURL(photoUrl)
          photoUrl = URL.createObjectURL(blob)
          const img = document.createElement('img')
          img.alt = 'Photo ' + (f.index + 1)
          img.src = photoUrl
          await img.decode()
          if (!allowed() || token !== version) return
          width = img.naturalWidth
          height = img.naturalHeight
          box.append(img)
          const tags = groupedTags(f.tags).filter((d) => !filter || d.labels.includes(filter))
          const caption = (labels: string[]) => (labels.length > 1 ? labels.join(' / ') + ' ?' : labels[0]!)
          for (const {
            labels,
            bbox: [x, y, r, b],
          } of tags) {
            const rect = document.createElement('div'),
              name = document.createElement('span')
            rect.className = 'wr-box' + (y < 0.06 ? ' near-top' : '')
            rect.style.cssText =
              'left:' +
              x * 100 +
              '%;top:' +
              y * 100 +
              '%;width:' +
              (r - x) * 100 +
              '%;height:' +
              (b - y) * 100 +
              '%'
            name.textContent = caption(labels)
            if (labels.length > 1) rect.classList.add('uncertain')
            if (x > 0.68) name.style.cssText = 'right:-2px;left:auto'
            rect.append(name)
            box.append(rect)
          }
          note.textContent +=
            ' · ' + (tags.length ? tags.map((t) => caption(t.labels)).join(', ') : 'No tags on this photo')
          photo.hidden = false
          fit()
          message('')
        } catch {
          if (allowed() && token === version) message('Photo unavailable.')
        }
      } else {
        canvas.hidden = false
        stage?.focus(
          f,
          layer === 'points' ? solved.get(f.index) : undefined,
          lens,
          layer === 'room' ? (showSamples ? 'samples' : 'mesh') : undefined,
        )
        if (layer === 'room') {
          note.textContent +=
            ' · ' + (showSamples ? sampleCount.toLocaleString() + ' reconstructed points' : coverage)
          return
        }
        note.textContent +=
          layer === 'splat' ? ' · Trained tracking segment · Drag to orbit' : ' · Solved camera · Drag to orbit'
      }
    }
    async function switchTo(next: Layer) {
      const token = ++version
      if (next !== 'photo') filter = ''
      layer = next
      for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === next))
      for (const [id, b] of tagButtons)
        b.setAttribute('aria-pressed', String(id === filter && next === 'photo'))
      samples.hidden = canvas.hidden = photo.hidden = plan.hidden = reset.hidden = find('footer').hidden = true
      note.textContent = ''
      message('Loading ' + labels[next].toLowerCase() + '…')
      try {
        await (loaded[next] ??= load(next))
        if (!allowed() || token !== version) return
        message('')
        if (next === 'plan') {
          plan.hidden = false
          note.textContent = plan.dataset.description ?? ''
          return
        }
        shown =
          next === 'points'
            ? frames.filter((f) => solved.has(f.index))
            : next === 'splat' || next === 'room'
              ? walk.tracked
              : frames.filter((f) => !filter || f.tags.some((t) => t.label === filter))
        find('footer').hidden = false
        reset.hidden = next === 'photo'
        samples.hidden = next !== 'room' || !sampleCount
        slider.max = String(shown.length)
        let i = shown.indexOf(current)
        if (i < 0) i = next === 'photo' ? shown.indexOf(openingFrame(shown)) : 0
        await draw(Math.max(i, 0))
      } catch (e) {
        delete loaded[next]
        if (!allowed() || token !== version) return
        message(
          (e as Error).message === 'no-plan'
            ? 'No floor plan was saved for this walk. Load room data on the headset before scanning to include measured walls, floor and ceiling.'
            : 'This layer could not be opened here. Check Scan results in the editor.',
        )
      }
    }
    const move = (step: number) => {
      if (!find('footer').hidden) void draw((Number(slider.value) - 1 + shown.length + step) % shown.length)
    }
    find('.wr-next').onclick = () => move(1)
    find('.wr-prev').onclick = () => move(-1)
    slider.oninput = () => move(0)
    reset.onclick = () => move(0)
    samples.onclick = () => {
      showSamples = !showSamples
      samples.textContent = showSamples ? 'Surface mesh' : 'Surface points'
      move(0)
    }
    dialog.addEventListener('keydown', (e) => {
      if (e.target === slider) return
      if (e.key === 'ArrowRight') move(1)
      if (e.key === 'ArrowLeft') move(-1)
    })
    await switchTo(initial === 'room' && !hasRoom ? 'photo' : initial)
  }
  void open().catch(() => {
    msg.textContent = 'No saved walk is available here. Check your sign-in and open the scan again.'
  })
  return close
}
