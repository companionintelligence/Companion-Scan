import './walk-review.css'
import { PLACE_ACCESS_ENDED } from '../shared/place-access.ts'
import { evidencePanel } from './walk-evidence-panel.ts'
import { roomSource, roomArtifact, type RoomJob } from '../explore/room-job.ts'
import { pairedReview } from './paired-review.ts'
import { surveyWalk, reviewPair, pairRevision, sourceLinks } from './paired-plans.ts'
import { SPLAT_BUDGETS } from './splat-budget.ts'
import type { ScanManifest } from '../world/types.ts'
import {
  canReviewWalk,
  walkBase,
  matchesRoom,
  roomFrames,
  reviewInput,
  readWalkSplat,
  solvedViews,
  walkLenses,
  visibleTags,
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
  walks: ScanManifest[]
  /**
   * What a walk is called in Compare walks (shownScanName): its own name, else its room's, else `otherwise`. A host that
   * gives none has the walk called by its stored name.
   */
  name?: (walk: ScanManifest, otherwise: string) => string
  api: (path: string, init: RequestInit) => Promise<Response>
  file: (path: string, init: RequestInit) => Promise<Response>
  current: () => boolean
  onClose?: () => void
}

const labels = {
  photo: 'Tagged photos',
  plan: 'Floor plan',
  points: 'Point cloud',
  splat: 'Gaussian splat',
  room: '3D room',
} as const

// Each layer's name as it reads inside a sentence. Lower-casing the labels
// turned "3D room" into "3d room" and "Gaussian splat" into "gaussian splat".
const inSentence: Record<Layer, string> = {
  photo: 'tagged photos',
  plan: 'floor plan',
  points: 'point cloud',
  splat: 'Gaussian splat',
  room: '3D room',
}

export function openWalk(host: Host, initial: Layer) {
  const { scan, slug } = host
  const id = scan.sessionId
  const base = walkBase(scan)
  if (!id || !base || !host.current()) return
  const walkSessionId = id
  const direct = scan.filename !== id + '.glb'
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
        <details class="wr-evidence" hidden></details>
        <div class="wr-count">Photo tags <span>Views</span></div>
        <button class="wr-certain" aria-pressed="true">Stronger matches</button>
        <div class="wr-list"></div>
        <p class="wr-note">Hide conflicting labels and scores below 60%. Counts include all saved views. Pick a label to see its photos.</p>
      </aside>
      <div class="wr-stage">
        <div class="wr-media">
          <div class="wr-photo" hidden><div class="wr-image"></div></div>
          <img alt="Saved floor plan" class="wr-plan" hidden>
          <canvas hidden aria-label="Drag to orbit the selected 3D layer"></canvas>
          <div class="wr-message" role="status">Loading…</div>
        </div>
        <div class="wr-tools"><span class="wr-current" aria-live="polite"></span><input type="file" class="wr-file" accept=".glb,.ply" hidden>
        <button class="wr-save" hidden>Save combined GLB</button>
        <button class="wr-toggle" hidden>Original</button>
        <button class="wr-compare" hidden>Compare file…</button>
        <button class="wr-cut" aria-pressed="false" hidden>Cutaway</button>
        <button class="wr-package-open" hidden>Room package…</button>
        <button class="wr-samples" hidden>Surface points</button><button class="wr-reset" hidden>Reset view</button></div>
      </div>
    </div>
    <section class="wr-pair" aria-label="Compare walks" hidden></section>
    <footer><button class="wr-prev" aria-label="Previous view">‹</button>
    <input type="range" min="1" max="1" aria-label="Viewpoint" value="1">
    <span class="wr-position"></span><button class="wr-next" aria-label="Next view">›</button></footer>`
  const find = <T extends HTMLElement = HTMLElement>(s: string) => dialog.querySelector<T>(s)!
  const media = find('.wr-media'),
    photo = find('.wr-photo'),
    box = find('.wr-image')
  const plan = find<HTMLImageElement>('.wr-plan'),
    canvas = find<HTMLCanvasElement>('canvas')
  const slider = find<HTMLInputElement>('input[type=range]'),
    reset = find('.wr-reset')
  const samples = find<HTMLButtonElement>('.wr-samples')
  const list = find('.wr-list'),
    note = find('.wr-current'),
    msg = find('.wr-message')
  const cancel = new AbortController()
  const allowed = () => {
    if (cancel.signal.aborted) return false
    if (host.current()) return true
    close()
    return false
  }
  const init: RequestInit = { signal: cancel.signal, cache: 'no-store', redirect: 'error' }
  const session = '/sessions/' + encodeURIComponent(id)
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
  let pairing: ReturnType<typeof pairedReview> | undefined
  const close = () => {
    if (cancel.signal.aborted) return
    cancel.abort()
    host.onClose?.()
    size.disconnect()
    pairing?.leave()
    stage?.dispose()
    URL.revokeObjectURL(photoUrl)
    URL.revokeObjectURL(planUrl)
    dialog.close()
    dialog.remove()
  }
  const watch = { signal: cancel.signal }
  window.addEventListener(PLACE_ACCESS_ENDED, close, watch)
  window.addEventListener('pagehide', close, watch)
  window.addEventListener('storage', allowed, watch)
  window.addEventListener('focus', allowed, watch)
  document.addEventListener('visibilitychange', allowed, watch)
  find('.wr-close').onclick = close
  dialog.addEventListener('close', close)
  dialog.addEventListener('keydown', (e) => e.stopPropagation())
  document.body.append(dialog)
  dialog.showModal()

  async function open() {
    const api = async (path: string, source = false) => {
      if (!allowed()) throw Error('Walk closed')
      const r = await host.api(path, init)
      if (r.status === 401 || r.status === 403 || (source && (r.status === 404 || r.status === 410))) close()
      if (!r.ok || !allowed()) throw Error('Unavailable')
      return r.json()
    }
    async function loadWalk(w: ScanManifest, checking = false) {
      if (!w.sessionId || !canReviewWalk(w)) throw Error('Scan changed')
      const [record, raw] = await Promise.all([
        api('/sessions/' + encodeURIComponent(w.sessionId), checking),
        api(
          '/worlds/' +
            encodeURIComponent(slug) +
            '/frames/' +
            encodeURIComponent(w.scanId) +
            '?limit=' +
            SESSION_MAX_FRAMES,
          checking,
        ),
      ])
      try {
        return { walk: reviewInput(w.scanId, w.sessionId, record, raw, w.filename), record }
      } catch (error) {
        if (checking) close()
        throw error
      }
    }
    const { walk, record } = await loadWalk(scan)
    if (!allowed()) return close()
    const frames = walk.frames
    const room = roomSource(slug, scan.scanId, scan.filename, host.jobs)
    const artifact = room?.latest && roomArtifact(room.latest, room.model)
    const roomTrack = roomFrames(walk, artifact?.metadata)
    const roomEpoch = roomTrack[0]?.epoch
    const hasRoom = roomEpoch !== undefined
    const packageOpen = find<HTMLButtonElement>('.wr-package-open')
    const cut = find<HTMLButtonElement>('.wr-cut')
    let roomBytes: ArrayBuffer | undefined
    let floorLevel = 0, cutHeight = 1.5
    const save = find<HTMLButtonElement>('.wr-save')
    const compare = find<HTMLButtonElement>('.wr-compare'),
      toggle = find<HTMLButtonElement>('.wr-toggle')
    const file = find<HTMLInputElement>('.wr-file'),
      certain = find<HTMLButtonElement>('.wr-certain')
    const others = host.walks.filter(
      (w) =>
        canReviewWalk(w) &&
        w.scanId !== scan.scanId &&
        w.projectId === scan.projectId &&
        w.sessionId !== scan.sessionId &&
        w.filename !== scan.filename,
    )
    let stronger = true,
      mode: 'combined' | 'second' | 'alternate' | undefined,
      otherNote = '',
      showOther = false
    let coverage = '',
      sampleCount = 0,
      showSamples = false
    const head = find('h2')
    const time = new Date(record.startedAt)
    head.textContent = 'Walk · ' + frames.length + (frames.length === 1 ? ' photo' : ' photos')
    find('.wr-summary').textContent = [
      Number.isFinite(time.getTime())
        ? time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : '',
      walk.total + (walk.total === 1 ? ' tag observation' : ' tag observations'),
    ]
      .filter(Boolean)
      .join(' · ')
    let filter = '',
      current = openingFrame(frames),
      layer: Layer = initial,
      shown: Frame[] = frames
    let solved = new Map<number, number[]>()
    let lenses = new Map<number, { fy: number; height: number }>()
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
    let navigation = 0
    const pairButton = document.createElement('button')
    const layout = find('.wr-layout')
    const pairPanel = find('.wr-pair')
    async function survey(w: ScanManifest) {
      const path = walkBase(w)
      if (!path) throw Error('Scan changed')
      const [source, response] = await Promise.all([loadWalk(w), host.file(path + '.floor-plan.json', init)])
      if (!response.ok && response.status !== 404) throw Error('Plan unavailable')
      const job = roomSource(slug, w.scanId, w.filename, host.jobs)
      const info = job?.latest && roomArtifact(job.latest, job.model)?.metadata
      return surveyWalk({
        scan: w,
        walk: source.walk,
        plan: response.ok ? await response.json() : null,
        jobId: job?.latest?.jobId,
        modelEpoch: matchesRoom(source.walk, info) ? info.epoch : undefined,
      })
    }
    if (others.length) {
      pairButton.textContent = 'Compare walks'
      pairButton.setAttribute('aria-pressed', 'false')
      find('nav').append(pairButton)
      pairing = pairedReview(pairPanel, {
        slug,
        first: scan,
        others,
        name: host.name ?? ((walk, otherwise) => walk.name || otherwise),
        load: survey,
        current: allowed,
        photo: async (path) => {
          const response = await host.api(path, init)
          if (!response.ok) throw Error('Missing photo')
          return response.blob()
        },
        separate: () => {
          if (mode === 'combined') mode = undefined
          stage?.forgetCombined()
          void switchTo('photo')
        },
        combine: async ([first, second], alignment, revision) => {
          const w = others.find((w) => w === second.source.scan)
          if (!w || first.segment !== roomEpoch || first.source.jobId !== room?.latest?.jobId || second.segment == null)
            throw Error('Model changed')
          const job = roomSource(slug, w.scanId, w.filename, host.jobs)
          if (!job || job.latest?.jobId !== second.source.jobId || !hasRoom) throw Error('Room unavailable')
          const mine = version
          const checked = await Promise.all([survey(scan), survey(w)])
          if (
            !reviewPair(...checked).ready ||
            (await pairRevision(...checked)) !== revision ||
            mine !== version ||
            !allowed()
          )
            throw Error('Walk changed')
          mode = undefined
          const destination = navigation + 1
          await switchTo('room')
          const token = version
          const currentPair = () =>
            allowed() &&
            destination === navigation &&
            token === version &&
            layer === 'room' &&
            !!pairPanel.hidden
          if (!currentPair() || !stage || !sampleCount) throw Error('Missing samples')
          compare.disabled = true
          try {
            const response = await host.file(job.model, init)
            if (!response.ok || !currentPair()) throw Error('Room unavailable')
            const bytes = await readBodyWithin(response, detectSplatDeviceClass())
            const added = await stage.combine(
              bytes,
              second.segment,
              alignment,
              first.anchor,
              {
                revision,
                sources: checked.map(sourceLinks),
              },
              currentPair,
            )
            if (!currentPair()) throw Error('View changed')
            otherNote =
              'Combined · ' +
              (alignment.partial ? 'Partial floor' : 'Sync point + walls') +
              ' · ' +
              Math.round(alignment.errorM * 100) +
              ' cm plan mismatch · ' +
              added.toLocaleString() +
              ' new points'
            mode = 'combined'
            showSamples = false
            showOther = true
            comparisonTools()
            move(0)
          } catch (e) {
            if (currentPair())
              note.textContent = 'Could not combine those models. The original walks are unchanged.'
            throw e
          } finally {
            compare.disabled = false
          }
        },
      })
      pairButton.onclick = () => {
        // A previous preview must never be offered as the newly selected pair.
        if (mode === 'combined') mode = undefined
        stage?.forgetCombined()
        evidence.reset()
        navigation++
        version++
        layout.hidden = find('footer').hidden = true
        canvas.hidden = true
        for (const b of buttons.values()) b.setAttribute('aria-pressed', 'false')
        pairButton.setAttribute('aria-pressed', 'true')
        pairing!.show()
      }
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
    let splatRevision: string | undefined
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
      const poses = direct ? null : await api(session + '/colmap.poses.json').catch(() => null)
      lenses = walkLenses(poses, frames)
      if (layer === 'room') {
        if (!hasRoom) throw Error('No aligned model')
        const bytes = await readBodyWithin(await one('.glb/room.glb'), device)
        if (!allowed()) return
        const m = await stage.room(bytes, roomEpoch)
        if (m.plan?.ceilingHeightM && m.plan.ceilingHeightM > 1) {
          roomBytes = bytes
          floorLevel = m.plan.floorZ
          cutHeight = Math.min(1.5, m.plan.ceilingHeightM * 0.8)
        }
        sampleCount = m.pointCount
        const pct = (v: number | undefined) => (v === undefined ? '—' : Math.round(v * 100) + '%')
        coverage = [
          m.reconstructed === 'mesh' ? 'Mesh' : 'Planes',
          pct(m.texture) + ' photographed',
          pct(m.estimated) + ' estimated',
          pct(m.missing) + ' missing',
        ].join(' · ')
      } else if (layer === 'points') {
        if (direct) {
          // Exported SLAM points live in device space. Solved cameras use
          // another origin and scale. Mixed device epochs cannot share a cloud.
          if (!walk.tracked.length || frames.some((f) => f.device && f.epoch !== walk.tracked[0]!.epoch))
            throw Error('No common tracking space')
        } else {
          solved = solvedViews(poses?.frames, frames)
          if (!solved.size) throw Error('No camera solve')
        }
        const bytes = await readBodyWithin(await one('.glb'), device)
        if (allowed()) await stage.cloud(bytes)
      } else {
        const result = await readWalkSplat(walk, scan.scanId, walkSessionId, SPLAT_BUDGETS[device].maxSplats,
          async () => (await one('.splat-train.manifest.json')).json(),
          async () => readBodyWithin(await one('.splat.ply'), device), splatRevision)
        if (result && allowed()) {
          await stage.splat(result.bytes)
          splatRevision = result.revision
        }
      }
    }
    const message = (text: string) => {
      msg.textContent = text
      msg.hidden = !text
    }
    // Recheck both sides of the scan/session binding before following a saved
    // citation. Reused photo numbers alone can't establish a matching source.
    const evidence = evidencePanel(find('.wr-evidence'), frames, allowed, async (frame, valid) => {
      const token = version
      const checked = await loadWalk(scan, true)
      if (token !== version || !valid()) return
      if (record.startedAt !== checked.record.startedAt || record.finalizedAt !== checked.record.finalizedAt ||
          JSON.stringify(checked.walk.frames) !== JSON.stringify(frames)) {
        close()
        return
      }
      filter = ''
      stronger = true
      current = frame
      await switchTo('photo')
    })
    const draw = async (pos: number) => {
      const token = ++version
      const f = shown[pos]
      if (!f || !allowed()) return
      current = f
      slider.value = String(pos + 1)
      find('.wr-position').textContent = pos + 1 + ' / ' + shown.length
      note.textContent = 'Photo ' + (f.index + 1)
      if (layer === 'room' && roomTrack.length < frames.length) {
        note.textContent += ' · ' + roomTrack.length + ' of ' + frames.length + ' photos in this tracking segment'
      }
      if (layer === 'photo') {
        evidence.show(f)
        photo.hidden = true
        box.replaceChildren()
        message('Loading photo…')
        try {
          const r = await host.api(keyframePath(id!, f.index), init)
          if (r.status === 401 || r.status === 403) return close()
          // Retention can remove the source between the metadata and image
          // reads. Never keep citing a withdrawn photo in this snapshot.
          if (!allowed() || token !== version) return
          if (r.status === 404 || r.status === 410) return close()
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
          const tags = visibleTags(f.tags, stronger, filter)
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
            ' · ' +
            (tags.length
              ? tags.map((t) => caption(t.labels)).join(', ')
              : f.tags.length
                ? 'Only uncertain guesses. Turn off Stronger matches to see them.'
                : 'No tags on this photo')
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
          layer === 'points' ? (direct ? 'capture' : solved.get(f.index)) : undefined,
          lenses.get(f.index),
          showOther && mode
            ? mode === 'combined' && showSamples
              ? 'combined-points'
              : mode
            : layer === 'room'
              ? showSamples
                ? 'samples'
                : 'mesh'
              : undefined,
        )
        if (showOther && mode) {
          note.textContent += ' · ' + otherNote
          if (mode === 'combined')
            note.textContent += showSamples ? ' · Points only' : ' · Original surface + points'
          return
        }
        if (layer === 'room') {
          note.textContent +=
            ' · ' + (showSamples ? sampleCount.toLocaleString() + ' reconstructed points' : coverage)
          return
        }
        note.textContent +=
          layer === 'splat'
            ? ' · Trained tracking segment · Drag to orbit'
            : direct
              ? ' · Device camera · Drag to orbit'
              : ' · Solved camera · Drag to orbit'
      }
    }
    async function switchTo(next: Layer) {
      navigation++
      pairing?.leave()
      layout.hidden = false
      pairButton.setAttribute('aria-pressed', 'false')
      const token = ++version
      if (next !== 'photo') {
        filter = ''
        evidence.reset()
      }
      layer = next
      showOther = false
      toggle.hidden = save.hidden = compare.hidden = true
      packageOpen.hidden = cut.hidden = true
      cut.setAttribute('aria-pressed', 'false')
      stage?.cutaway()
      certain.hidden = next !== 'photo'
      certain.setAttribute('aria-pressed', String(stronger && !filter))
      certain.disabled = !!filter
      for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === next))
      for (const [id, b] of tagButtons)
        b.setAttribute('aria-pressed', String(id === filter && next === 'photo'))
      samples.hidden =
        canvas.hidden =
        photo.hidden =
        plan.hidden =
        reset.hidden =
        find('footer').hidden =
          true
      note.textContent = ''
      message('Loading ' + inSentence[next] + '…')
      try {
        await (loaded[next] ??= load(next))
        // Keep a single in-flight read. A later selection must recheck the manifest.
        if (next === 'splat') delete loaded.splat
        if (!allowed() || token !== version) return
        message('')
        if (next === 'plan') {
          plan.hidden = false
          note.textContent = plan.dataset.description ?? ''
          return
        }
        shown =
          next === 'points'
            ? direct
              ? walk.tracked
              : frames.filter((f) => solved.has(f.index))
            : next === 'room'
              ? roomTrack
              : next === 'splat'
                ? walk.tracked
                : frames.filter((f) => !filter || f.tags.some((t) => t.label === filter))
        find('footer').hidden = false
        reset.hidden = next === 'photo'
        comparisonTools()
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
            : next === 'splat'
              ? 'No stable splat matched this walk. Check tracking and try again after training finishes.'
              : 'This layer could not be opened here. Check Scan results in the editor.',
        )
      }
    }
    function comparisonTools() {
      const available =
        layer === 'room'
          ? mode === 'second' || mode === 'combined'
          : layer === 'splat' && mode === 'alternate'
      toggle.hidden = !available
      toggle.textContent = showOther
        ? 'Show original'
        : mode === 'combined'
          ? 'Show combined'
          : 'Show comparison'
      packageOpen.hidden = cut.hidden = layer !== 'room' || !roomBytes || showOther || showSamples
      if (cut.hidden && cut.getAttribute('aria-pressed') === 'true') {
        find('footer').hidden = false
        cut.setAttribute('aria-pressed', 'false')
        stage?.cutaway()
      }
      save.hidden = !(available && mode === 'combined' && showOther)
      samples.hidden = layer !== 'room' || !sampleCount || (showOther && mode !== 'combined')
      samples.textContent =
        showOther && mode === 'combined'
          ? showSamples
            ? 'Show surface'
            : 'Points only'
          : showSamples
            ? 'Surface mesh'
            : 'Surface points'
      save.title = showSamples ? 'Export aligned points' : 'Export reference surface and aligned points'
      compare.hidden = layer !== 'room' && layer !== 'splat'
      compare.title =
        'Choose a local reconstruction in the same coordinate system. The file stays on this device.'
      compare.textContent = layer === 'room' ? 'Compare GLB…' : 'Compare PLY…'
    }
    async function compareWith(local: File) {
      if (!stage || !allowed() || (layer !== 'room' && layer !== 'splat')) return
      const mine = version,
        device = detectSplatDeviceClass()
      compare.disabled = true
      const coverage = (x?: number) => (x === undefined ? '—' : Math.round(100 * x) + '%')
      const issue = 'Use a Scan room GLB or trained PLY aligned to this walk.'
      try {
        if (local.size > SPLAT_BUDGETS[device].maxBytes) throw Error()
        if (layer === 'room') {
          if (!hasRoom) throw Error('No aligned model')
          const m = await stage.compare(await local.arrayBuffer(), roomEpoch)
          otherNote =
            'Local comparison · ' +
            coverage(m.texture) +
            ' photographed · ' +
            coverage(m.missing) +
            ' missing'
          mode = 'second'
        } else {
          const head = new TextDecoder().decode(await local.slice(0, 8192).arrayBuffer())
          const count = Number(/^element vertex (\d+)/m.exec(head)?.[1])
          if (
            !head.startsWith('ply') ||
            !head.includes('end_header') ||
            !head.includes('property float opacity') ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            splatCountProblem(count, device)
          )
            throw Error()
          await stage.splat(await local.arrayBuffer(), true)
          otherNote = 'Local comparison · ' + count.toLocaleString() + ' Gaussians'
          mode = 'alternate'
        }
        if (allowed() && mine === version) {
          showOther = true
          comparisonTools()
          move(0)
        }
      } catch {
        if (allowed() && mine === version) note.textContent = issue
      } finally {
        compare.disabled = false
        file.value = ''
      }
    }
    const showCutaway = (active: boolean) => {
      cut.setAttribute('aria-pressed', String(active))
      find('footer').hidden = active
      stage?.cutaway(active ? floorLevel + cutHeight : undefined)
      if (active) note.textContent = 'Cutaway · ' + cutHeight.toFixed(2) + ' m above floor'
      else move(0)
    }
    cut.onclick = () => showCutaway(cut.getAttribute('aria-pressed') !== 'true')
    packageOpen.onclick = async () => {
      if (!roomBytes || !id || packageOpen.hidden || !allowed()) return
      packageOpen.disabled = true
      try {
        const { roomPackagePanel } = await import('./room-package-panel.ts')
        if (!allowed() || packageOpen.hidden || layout.hidden) return
        roomPackagePanel({
          parent: dialog, room: roomBytes, frames: roomTrack, epoch: roomEpoch, cutHeightM: cutHeight,
          setHeight: n => {
            cutHeight = n
            if (cut.getAttribute('aria-pressed') === 'true') showCutaway(true)
          },
          scanId: scan.scanId, sessionId: id, canSplat: roomTrack.length === frames.length && frames.length === record.keyframeIndices.length,
          current: allowed, signal: cancel.signal, read: one,
          solver: async () => (await api(session + '/colmap.poses.json')).frames,
        })
      } catch {
        if (allowed()) note.textContent = 'Room packages need a textured room with one measured floor and ceiling.'
      } finally {
        packageOpen.disabled = false
      }
    }
    compare.onclick = () => {
      file.accept = layer === 'room' ? '.glb' : '.ply'
      file.click()
    }
    file.onchange = () => {
      if (file.files?.length) void compareWith(file.files[0])
    }
    toggle.onclick = () => {
      showOther = !showOther
      comparisonTools()
      move(0)
    }
    save.onclick = () =>
      void stage?.download().catch(() => {
        note.textContent = 'The export could not be saved.'
      })
    certain.onclick = () => {
      stronger = !stronger
      certain.setAttribute('aria-pressed', String(stronger))
      move(0)
    }
    const move = (step: number) => {
      if (!find('footer').hidden) void draw((Number(slider.value) - 1 + shown.length + step) % shown.length)
    }
    find('.wr-next').onclick = () => move(1)
    find('.wr-prev').onclick = () => move(-1)
    slider.oninput = () => move(0)
    reset.onclick = () => cut.getAttribute('aria-pressed') === 'true' ? showCutaway(true) : move(0)
    samples.onclick = () => {
      showSamples = !showSamples
      comparisonTools()
      move(0)
    }
    dialog.addEventListener('keydown', (e) => {
      if (!pairPanel.hidden || e.target === slider || (e.target as Element).closest('.wr-evidence')) return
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
