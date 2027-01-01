import type { ScanManifest } from '../world/types.ts'
import type { FloorPlanManifest } from '../world/manifests.ts'
import { readArtifact, type ArtifactRead } from './artifact-read.ts'
import { readFloorPlanManifest, floorPlanJsonUrl } from './floor-plan-layer.ts'
import { inspectRoom, inspectionCsv, type Inspection } from './room-inspection.ts'
import { readReconstructionQuality, reconstructionVerdictFor } from './reconstruction-quality.ts'
import { photoAdvice, splatState } from './quality-tier.ts'
import { splatManifestUrl, splatFinishManifestUrl } from './splat-layer.ts'

type Options = {
  scan: ScanManifest
  /** What the dialog calls the scan: its page's title (scanTitle in src/viewer/viewer.ts), never its session id when it has a time. */
  name: string
  current: () => boolean
  privateView: () => boolean
  read: (path: string, init: RequestInit) => Promise<Response>
  api: (path: string, init: RequestInit) => Promise<Response>
  open: (target: 'plan' | 'splat' | 'photos' | 'things' | 'studio') => void
}

function element<K extends keyof HTMLElementTagNameMap>(name: K, text?: string) {
  const el = document.createElement(name)
  if (text !== undefined) el.textContent = text
  return el
}
function button(text: string, action: () => void) {
  const el = element('button', text)
  el.type = 'button'
  el.className = 'ed-btn is-line is-small'
  el.addEventListener('click', action)
  return el
}

/**
 * The line under a scan's Gaussian splat. Its PLY and the Unsplat Blender package are links in the scan's Download fold
 * (viewer.html `#scan-download`), not in Splat tools, which trains, shows and detects. A page that can't read the scan's
 * own files is told what a photoreal view can't do instead.
 */
export function splatNote(ready: boolean, privateView: boolean): string {
  return ready && privateView
    ? 'The PLY and the Unsplat Blender package are under Download on the scan\'s page. The package contains private scene imagery.'
    : 'A photoreal view alone cannot verify scale.'
}

/** Leads to what only somebody who can edit the place has (`data-edit`, public/styles/app.css). */
function forEditing(el: HTMLElement) {
  el.dataset['edit'] = ''
  return el
}

function drawPlan(plan: Inspection) {
  const wrap = element('div')
  const points = [...plan.edges.flatMap((e) => [e.a, e.b]), ...plan.areas.flat()]
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const { u, v } of points) {
    x = Math.min(x, u)
    y = Math.min(y, -v)
    right = Math.max(right, u)
    bottom = Math.max(bottom, -v)
  }
  if (!points.length) return wrap
  const size = Math.max(right - x, bottom - y, 0.05)
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute(
    'viewBox',
    [x - size * 0.08, y - size * 0.08, right - x + size * 0.16, bottom - y + size * 0.16].join(' '),
  )
  svg.setAttribute('aria-label', 'Plan with walls, doors and windows')
  for (const room of plan.areas) {
    const polygon = document.createElementNS(ns, 'polygon')
    polygon.setAttribute('points', room.map(({ u, v }) => u + ',' + -v).join(' '))
    polygon.setAttribute('class', 'room')
    svg.append(polygon)
  }
  const select = element('select')
  select.className = 'ci-select'
  select.setAttribute('aria-label', 'Inspect a segment')
  const output = element('output')
  const lines = plan.edges.map((e, i) => {
    const line = document.createElementNS(ns, 'line')
    line.setAttribute('x1', String(e.a.u))
    line.setAttribute('x2', String(e.b.u))
    line.setAttribute('y1', String(-e.a.v))
    line.setAttribute('y2', String(-e.b.v))
    line.setAttribute('stroke', { wall: '#ccdedf', door: '#ffca76', window: '#77caff' }[e.kind])
    line.setAttribute('stroke-width', String(size * (e.kind === 'wall' ? 0.016 : 0.027)))
    line.addEventListener('click', () => {
      select.selectedIndex = i
      choose()
    })
    select.append(new Option(e.name, String(i)))
    svg.append(line)
    return line
  })
  function choose() {
    const edge = plan.edges[select.selectedIndex]
    if (!edge) return
    lines.forEach((line, i) => line.classList.toggle('selected', i === select.selectedIndex))
    output.textContent = edge.length.toFixed(2) + ' ' + plan.unit
  }
  select.addEventListener('change', choose)
  choose()
  const controls = element('div')
  controls.className = 'result-measure'
  controls.append(
    select,
    output,
    button('Export CSV', () => {
      const link = element('a')
      link.href = URL.createObjectURL(new Blob([inspectionCsv(plan)], { type: 'text/csv;charset=utf-8' }))
      link.download = 'room-segments.csv'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    }),
  )
  wrap.append(svg, element('small', 'Walls in white · Doors in amber · Windows in blue'))
  if (lines.length) wrap.append(controls)
  return wrap
}

async function inspectPlan(
  scan: ScanManifest,
  read: ArtifactRead<FloorPlanManifest>,
  file: (url: string) => Promise<Response>,
) {
  if (read.state !== 'found' || read.value?.status !== 'ok') return null
  const raw = await readArtifact<unknown>(floorPlanJsonUrl(scan, read.value.createdAt || 'ok'), file)
  return raw.state === 'found' ? inspectRoom(raw.value, read.value) : null
}

export function showScanResults(opts: Options): () => void {
  const { scan } = opts
  const dialog = element('dialog')
  dialog.className = 'scan-results'
  dialog.setAttribute('aria-labelledby', 'scan-result-name')
  const head = element('header')
  const name = element('h2', opts.name)
  name.id = 'scan-result-name'
  const content = element('div')
  const close = () => {
    controller?.abort()
    dialog.close()
    dialog.remove()
  }
  let controller: AbortController | undefined
  head.append(
    name,
    button('Refresh', () => void refresh()),
    button('Close', close),
  )
  dialog.append(head, content)
  dialog.addEventListener('cancel', close)
  document.body.append(dialog)
  dialog.showModal()
  function show(target: Parameters<Options['open']>[0]) {
    close()
    if (opts.current()) opts.open(target)
  }
  async function refresh() {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    const file = (path: string) => opts.read(path, { signal, cache: 'no-cache' })
    const api = (path: string) => opts.api(path, { signal, cache: 'no-cache' })
    content.replaceChildren(element('p', 'Checking saved results…'))
    content.setAttribute('aria-busy', 'true')
    try {
      const [room, solve, train, finish, caps] = await Promise.all([
        readFloorPlanManifest(scan, file),
        scan.sessionId && opts.privateView() ? readReconstructionQuality(scan.sessionId, api) : null,
        readArtifact<{ status: string; gaussianCount?: number }>(splatManifestUrl(scan), file),
        readArtifact<{ status: string; sogPath?: string }>(splatFinishManifestUrl(scan), file),
        opts.privateView()
          ? readArtifact<{ pipelines?: { id: string; status: string }[] }>('/capabilities?versions=0', api)
          : null,
      ])
      if (signal.aborted || !opts.current()) return
      const plan = await inspectPlan(scan, room, file)
      if (signal.aborted || !opts.current()) return
      const info = element('section')
      const scene = room.state === 'found' && room.value?.status === 'ok' ? room.value.scene : null
      const quest = scan.source === 'quest-passthrough'
      info.append(element('h3', plan ? 'Room outline' : 'Room plan'))
      if (plan) {
        info.append(drawPlan(plan))
        const stats = [
          plan.area ? 'Footprint ' + plan.area.toFixed(2) + ' ' + plan.unit + '²' : 'Area unknown',
          plan.height ? 'Height ' + plan.height.toFixed(2) + ' ' + plan.unit : 'Height unknown',
        ]
        info.append(element('strong', stats.join(' · ')), element('p', plan.basis))
      }
      if (scene && Number.isInteger(scene.planeCount)) {
        info.append(
          element(
            'p',
            scene.planeCount + ' saved surfaces · ' + scene.wallPlanes + ' walls · ' + scene.openings + ' openings',
          ),
        )
      }
      const missing =
        room.state === 'not-run' ? 'No saved plan yet.' : 'Plan unavailable. Check the job and your access.'
      info.append(
        element(
          'p',
          plan?.next ??
            missing +
              (quest
                ? ' On Quest, choose Load room before walking, then Stop and Add room to share the surfaces.'
                : ' Check floor, ceiling and corner coverage. Tracking alone cannot confirm room dimensions.'),
        ),
      )
      info.append(forEditing(button('Floor plan tools', () => show('plan'))))
      const pipeline = element('section')
      pipeline.append(element('h3', 'Camera positions'))
      const verdict = solve && reconstructionVerdictFor(solve)
      const solved = solve?.state === 'found' && solve.value?.status === 'ok' ? solve.value : null
      if (solved && Number.isInteger(solved.registeredImages) && Number.isInteger(solved.frameCount)) {
        pipeline.append(element('strong', solved.registeredImages + ' / ' + solved.frameCount + ' photos aligned'))
      }
      pipeline.append(
        element(
          'p',
          verdict
            ? verdict.headline + ' ' + verdict.detail
            : 'No camera solve available here. Tracked scans can use device poses.',
        ),
      )
      pipeline.append(
        button('Review photos', () => show('photos')),
        button('Inspect objects', () => show('things')),
      )
      pipeline.append(element('h3', 'Gaussian splat'))
      const state = train.state === 'found' ? splatState(train.value) : 'none'
      const n = train.state === 'found' ? train.value?.gaussianCount : null
      pipeline.append(
        element(
          'strong',
          state === 'poor'
            ? 'Needs a rescan'
            : state !== 'none'
              ? typeof n === 'number' && n > 0
                ? n.toLocaleString() + ' Gaussians'
                : 'Trained'
              : train.state === 'not-run'
                ? 'No trained splat'
                : 'Training result unavailable',
        ),
      )
      const advice = photoAdvice(state)
      if (advice) pipeline.append(element('p', advice))
      if (finish.state === 'found' && finish.value?.status === 'ok' && state === 'ok')
        pipeline.append(element('p', 'Finishing job completed.'))
      const stages = caps?.state === 'found' ? caps.value?.pipelines : null
      if (Array.isArray(stages)) {
        const brush = stages.find((s) => s?.id === 'splat-train')
        if (brush)
          pipeline.append(
            element(
              'p',
              brush.status === 'ready'
                ? 'Brush installed on this server. Training requires overlapping camera views.'
                : 'Brush unavailable here. Check the configured trainer before starting.',
            ),
          )
      }
      pipeline.append(element('p', splatNote(state === 'ok', opts.privateView())))
      pipeline.append(
        forEditing(button('Splat tools', () => show('splat'))),
        forEditing(button('Studio jobs', () => show('studio'))),
      )
      content.replaceChildren(info, pipeline)
    } catch {
      if (!signal.aborted && opts.current())
        content.replaceChildren(element('p', 'Could not read this scan. Refresh to try again.'))
    } finally {
      if (!signal.aborted) {
        if (!opts.current()) close()
        else content.setAttribute('aria-busy', 'false')
      }
    }
  }
  void refresh()
  return close
}
