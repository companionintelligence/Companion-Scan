import './paired-review.css'
import { keyframePath } from './mac-splat-plan.ts'
import { planMaps, type MapLayers } from './paired-map.ts'
import { pairRevision, reviewPair, type Survey } from './paired-plans.ts'
import type { ScanManifest } from '../world/types.ts'
import type { RoomFit } from '../shared/room-sync.ts'

interface Options {
  slug: string
  first: ScanManifest
  others: ScanManifest[]
  /**
   * What a walk is called: the name it goes by (shownScanName in src/world/scan-name.ts), its own else its room's, else
   * `otherwise`. Never its session id or its file's name.
   */
  name: (walk: ScanManifest, otherwise: string) => string
  load: (scan: ScanManifest) => Promise<Survey>
  combine: (pair: [Survey, Survey], fit: RoomFit, revision: string) => Promise<void>
  photo: (path: string) => Promise<Blob>
  current: () => boolean
  separate: () => void
}

const device = { 'meta-openxr': 'Quest', arkit: 'ARKit', roomplan: 'ARKit', arcore: 'ARCore', webxr: 'WebXR' }
const cm = (n: number) => Math.round(n * 100) + ' cm'
const deg = (n: number) => n.toFixed(1) + '°'
const walkName = (w: ScanManifest, i: number, name: Options['name']) => {
  const time = w.capturedAt && new Date(w.capturedAt)
  return [
    name(w, 'Walk ' + (i + 1)),
    time && Number.isFinite(time.getTime())
      ? time.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function pairedReview(root: HTMLElement, options: Options) {
  root.innerHTML = `
    <div class="wp-header">
      <label>Compare with <select aria-label="Compare with"><option value="">Select a second walk…</option></select></label>
      <div role="group" aria-label="Plan comparison">
        <button class="wp-split" aria-pressed="true">Side by side</button>
        <button class="wp-overlay" aria-pressed="false" disabled>Overlay</button>
      </div>
    </div>
    <p class="wp-notice" role="status"></p>
    <div class="wp-review" hidden>
      <div class="wp-content">
        <p class="wp-summary wp-warning"></p>
        <div class="wp-maps"></div>
        <div class="wp-controls" role="group" aria-label="Plan layers">
          <label><input type="checkbox" value="cameras" checked> Camera paths</label>
          <label><input type="checkbox" value="walls" checked> Walls</label>
          <label><input type="checkbox" value="marks" checked> A → B direction</label>
          <label><input type="checkbox" value="objects"> Objects</label>
        </div>
        <p class="wp-key">Same scale · Dots are camera positions. Orange marks show positions outside the floor or walls without a match. Select a dot to inspect a photo.</p>
        <div class="wp-cards"></div>
        <div class="wp-photo" hidden>
          <img alt="" hidden>
          <div><strong></strong><p></p><button class="wp-dismiss">Close photo</button></div>
        </div>
      </div>
      <section class="wp-checks" aria-label="Room checks">
        <h3></h3>
        <p class="wp-advice"></p>
        <dl></dl>
        <button class="wp-gap" hidden></button>
        <p class="wp-coverage"></p>
        <p class="wp-model"></p>
        <button class="wp-combine" disabled>Combine in 3D</button>
        <button class="wp-forget" hidden>Forget comparison</button>
      </section>
    </div>
    <div class="wp-end"><span>Both original walks and their edits stay in the editor.</span>
    <button class="wp-separate">Keep separate</button></div>`
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const choose = get<HTMLSelectElement>('select')
  const overlay = get<HTMLButtonElement>('.wp-overlay')
  const combine = get<HTMLButtonElement>('.wp-combine')
  const maps = get('.wp-maps'),
    cards = get('.wp-cards'),
    review = get('.wp-review')
  const notice = get('.wp-notice'),
    photo = get('.wp-photo'),
    image = get<HTMLImageElement>('.wp-photo img')
  const forget = get('.wp-forget')
  const layers: MapLayers = { overlay: false, cameras: true, walls: true, marks: true, objects: false }
  for (const [i, w] of options.others.entries()) choose.add(new Option(walkName(w, i, options.name), String(i)))

  // One recoverable comparison for this reference in this tab. The scoped ids
  // only select existing authorized walks. Never fetch a URL from storage.
  const storageKey =
    'companion-scan-editor-comparison:' + JSON.stringify([options.slug, options.first.scanId])
  function bookmark() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
      const index = options.others.findIndex((w) => w.scanId === saved?.second)
      if (index >= 0 && typeof saved?.revision === 'string') return { index, revision: saved.revision }
    } catch {
      /* Private browsing can disable storage. */
    }
  }

  let loadNumber = 0,
    photoNumber = 0,
    url = ''
  let draw = () => {}
  let selection: { side: number; photo: number } | undefined
  function closePhoto() {
    photoNumber++
    URL.revokeObjectURL(url)
    image.removeAttribute('src')
    image.hidden = photo.hidden = true
    selection = undefined
  }
  function leave() {
    loadNumber++
    closePhoto()
    maps.replaceChildren()
    cards.replaceChildren()
    maps.onclick = null
    combine.onclick = null
    draw = () => {}
    root.hidden = true
  }
  function comparisonMode(both: boolean) {
    layers.overlay = both && !overlay.disabled
    get('.wp-split').setAttribute('aria-pressed', String(!layers.overlay))
    overlay.setAttribute('aria-pressed', String(layers.overlay))
    draw()
  }
  get('.wp-dismiss').onclick = () => {
    closePhoto()
    draw()
  }
  get('.wp-split').onclick = () => comparisonMode(false)
  overlay.onclick = () => comparisonMode(true)
  get('.wp-separate').onclick = options.separate
  for (const cb of root.querySelectorAll<HTMLInputElement>('.wp-controls input')) {
    cb.onchange = () => {
      layers[cb.value as keyof MapLayers] = cb.checked
      draw()
    }
  }
  forget.onclick = () => {
    try {
      sessionStorage.removeItem(storageKey)
      forget.hidden = true
      combine.textContent = 'Combine in 3D'
      notice.textContent = 'Comparison forgotten in this tab. Both originals are unchanged.'
    } catch {
      notice.textContent = 'Browser storage is unavailable.'
    }
  }

  async function load() {
    const mine = ++loadNumber
    const active = () => mine === loadNumber && options.current()
    closePhoto()
    review.hidden = true
    overlay.disabled = combine.disabled = true
    draw = () => {}
    comparisonMode(false)
    const idx = Number(choose.value)
    const target = options.others[idx]
    if (!choose.value || !target) {
      notice.textContent = 'Choose the walk that used the same floor spot A and direction toward B.'
      return
    }
    notice.textContent = 'Checking both walks against their recorded floors…'
    try {
      const pair = await Promise.all([options.load(options.first), options.load(target)])
      if (!active()) return
      const result = reviewPair(...pair)
      const revision = result.ready ? await pairRevision(...pair) : ''
      if (!active()) return
      const remembered = bookmark()
      const resume = !!revision && remembered?.index === idx && revision === remembered.revision
      forget.hidden = !remembered
      notice.textContent =
        !remembered || remembered.index !== idx
          ? ''
          : resume
            ? 'Saved comparison rechecked in this tab. Reopen it in 3D below.'
            : 'The saved comparison has changed. Review the current checks before combining.'
      const summary = get('.wp-summary')
      summary.textContent = result.issue || (pair.some(s => s.outside.length) ? 'Check the orange positions outside the recorded floor.' : '')
      review.hidden = false
      overlay.disabled = !result.fit
      combine.disabled = !result.ready
      combine.textContent = resume ? 'Reopen combined 3D' : 'Combine in 3D'
      get('h3').textContent = result.fit
        ? result.fit.partial
          ? 'Partial floor match'
          : 'Measured plans match'
        : 'Check the walks'
      get('h3').classList.toggle('wp-warning', !result.fit)
      get('.wp-advice').textContent =
        result.issue ||
        'Confirm the same A and direction toward B. Floor shift accounts for each device’s origin. Both plans keep their measured size.'
      const stats = get('dl')
      stats.replaceChildren()
      function metric(name: string, value: string) {
        const label = document.createElement('dt'),
          data = document.createElement('dd')
        label.textContent = name
        data.textContent = value
        stats.append(label, data)
      }
      metric('Valid sync points', pair.filter((s) => s.anchor).length + ' / 2')
      if (result.walls) {
        const { shared, matches } = result.walls
        metric('Shared walls', String(shared.length))
        const checks = result.fit ? shared : matches
        if (checks.length) {
          metric('Largest wall gap', cm(Math.max(...checks.map((m) => m.error))))
          metric('Wall angle gap', deg(Math.max(...checks.map((m) => m.angle))))
        }
        if (result.fit) {
          metric('Heading correction', deg(result.headingChange))
          metric('Floor origin shift', cm(result.floorShift))
        }
        metric('Ceiling height gap', result.height === undefined ? 'Unknown' : cm(result.height))
      }
      const gap = get<HTMLButtonElement>('.wp-gap')
      const worst = result.walls?.matches.filter((m) => !m.ok).sort((a, b) => b.error - a.error)[0]
      gap.hidden = !worst
      gap.onclick = null
      if (worst) {
        gap.textContent = 'Locate walls ' + (worst.first + 1) + ' and ' + (worst.second + 1)
        gap.onclick = () => {
          layers.walls = get<HTMLInputElement>('input[value=walls]').checked = true
          comparisonMode(false)
          for (const [i, n] of [worst.first, worst.second].entries()) {
            const wall = maps.querySelector('.wp-side-' + i + ' [data-wall="' + n + '"]')
            wall?.setAttribute('stroke-width', '9')
            wall?.setAttribute('stroke-dasharray', '8 9')
          }
          maps.scrollIntoView({ block: 'nearest' })
        }
      }
      get('.wp-coverage').textContent = pair.some((s) => s.outside.length)
        ? 'The camera crossed a measured boundary. Check the orange positions. Extend a partial floor or add the next room.'
        : pair.some((s) => s.plan && s.plan.ceilingHeightM == null)
          ? 'Ceiling height is missing. Tilt up and follow the wall to the ceiling.'
          : result.fit
            ? 'Check that the paths cover the same room.'
            : ''
      get('.wp-model').textContent = !result.fit
        ? 'Keep both walks while you check these areas.'
        : !result.ready
          ? '3D needs a finished room model from the marked tracking segment of each walk. Check Scan results.'
          : 'Preview the combined points and save a GLB copy with links to the source tags. The comparison is remembered in this tab.'
      draw = () => {
        maps.classList.toggle('wp-overlaid', layers.overlay)
        maps.innerHTML = planMaps(pair, result, layers, selection)
          .map((svg) => '<div>' + (svg || '<span>Measured plan unavailable</span>') + '</div>')
          .join('')
      }
      draw()
      async function inspect(side: number, index: number) {
        const s = pair[side],
          p = s?.positions.find((pos) => pos.frame.index === index)
        if (!p || !s.source.scan.sessionId || !active()) return
        closePhoto()
        const n = photoNumber
        selection = { side, photo: index }
        draw()
        const text = get('.wp-photo p')
        photo.hidden = false
        get('.wp-photo strong').textContent =
          'Walk ' + (side + 1) + ' · Photo ' + (index + 1) + (p.inside ? ' · Inside' : ' · Outside')
        text.textContent = 'Opening photo…'
        photo.scrollIntoView({ block: 'nearest' })
        try {
          const blob = await options.photo(keyframePath(s.source.scan.sessionId, index))
          if (n !== photoNumber || !active()) return
          url = URL.createObjectURL(blob)
          image.src = url
          await image.decode()
          if (n !== photoNumber || !active()) return
          image.alt = 'Camera view for photo ' + (index + 1)
          image.hidden = false
          text.textContent = p.frame.tags.map((t) => t.label).join(', ') || 'No tags saved for this photo.'
          photo.scrollIntoView({ block: 'nearest' })
        } catch {
          if (n === photoNumber && active()) text.textContent = 'The photo is no longer available.'
        }
      }
      maps.onclick = (e) => {
        const hit = (e.target as Element).closest('[data-photo]')
        if (hit) void inspect(Number(hit.getAttribute('data-side')), Number(hit.getAttribute('data-photo')))
      }
      cards.replaceChildren()
      for (const [i, s] of pair.entries()) {
        const card = document.createElement('section')
        card.className = 'wp-side-' + i
        card.innerHTML = '<strong></strong><p></p><small></small><div></div>'
        const name = s.plan?.source && Object.hasOwn(device, s.plan.source) ? device[s.plan.source] : 'Walk'
        const walk = [options.first, ...options.others].find((one) => one.scanId === s.source.scan.scanId)
        card.querySelector('strong')!.textContent =
          i + 1 + ' · ' + name + ' · ' + (walk ? options.name(walk, 'Untitled') : 'Untitled')
        const count = s.positions.length,
          outside = s.outside.length
        const excluded = s.source.walk.frames.length - count
        card.querySelector('p')!.textContent = count
          ? count - outside + ' / ' + count + ' inside · ' + outside + ' outside'
          : 'No matching camera path'
        card.querySelector('small')!.textContent = [
          s.plan ? s.plan.areaM2!.toFixed(1) + ' m² · ' + s.walls.length + ' walls' : '',
          typeof s.segment === 'number' ? 'Tracking segment ' + s.segment : '',
          excluded ? count + ' of ' + s.source.walk.frames.length + ' photos on this plan' : '',
          excluded ? excluded + (excluded === 1 ? ' photo excluded' : ' photos excluded') : '',
        ]
          .filter(Boolean)
          .join(' · ')
        if (s.issue) {
          const error = document.createElement('p')
          error.className = 'wp-warning'
          error.textContent = s.issue
          card.append(error)
        }
        if (count) {
          const slider = document.createElement('input')
          slider.type = 'range'
          slider.setAttribute('aria-label', 'Inspect walk ' + (i + 1) + ' photos')
          slider.min = '0'
          slider.max = String(count - 1)
          slider.value = String(outside ? s.positions.indexOf(s.outside[0]!) : 0)
          const show = () => void inspect(i, s.positions[Number(slider.value)]!.frame.index)
          slider.onchange = show
          const first = document.createElement('button')
          first.textContent = outside ? 'First outside photo' : 'First photo'
          first.onclick = () => {
            slider.value = String(outside ? s.positions.indexOf(s.outside[0]!) : 0)
            show()
          }
          card.querySelector('div')!.append(first, slider)
        }
        cards.append(card)
      }
      combine.onclick = async () => {
        if (!active() || !result.fit || !result.ready) return
        combine.disabled = choose.disabled = true
        try {
          await options.combine(pair, result.fit, revision)
          if (!options.current()) return
          try {
            sessionStorage.setItem(storageKey, JSON.stringify({ second: target.scanId, revision }))
          } catch {
            /* The 3D copy is still available when storage is blocked. */
          }
        } catch {
          if (active())
            notice.textContent = 'The comparison could not be opened. Check both saved room models.'
        } finally {
          choose.disabled = combine.disabled = false
        }
      }
    } catch {
      if (active())
        notice.textContent =
          'This walk is unavailable. Check its saved photos and access, then select another walk.'
    }
  }
  choose.onchange = () => void load()
  return {
    leave,
    show() {
      root.hidden = false
      const saved = bookmark()
      if (!choose.value) choose.value = saved ? String(saved.index) : options.others.length === 1 ? '0' : ''
      void load()
    },
  }
}
