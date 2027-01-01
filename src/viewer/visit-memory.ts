/** A visit is a dated walk in one room. Ask the Place server to match it, never pair labels in the browser. */
import type { ScanManifest } from '../world/types.ts'
import type { DisplacementClaim } from '../shared/displacement.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { readWhoAmI } from '../ui/account-chip.ts'
import { compareRefused } from './visit-access.ts'
import { rememberSighting } from './activity-transfer.ts'
import { privateTwin } from './twin/panel.ts'
import { transferControl } from './visit-transfer.ts'
import { homeHistoryControls } from './home-history.ts'
import { visitExport } from './visit-export.ts'
import './visit-memory.css'

type Visit = Pick<ScanManifest, 'scanId' | 'sessionId' | 'name' | 'capturedAt' | 'areaId'>
type Scene = { key: string, slug: string, token: string | null, scans: Visit[] }
type Side = 'earlier' | 'later'
interface Sighting { scan: string, targetId: string }
interface Entry {
  id: string
  label: string
  comparison: 'unobserved-earlier' | 'unobserved-later' | 'observed-in-both' | 'position-differs' | 'needs-review'
  earlier: Sighting | null
  later: Sighting | null
  distance: { value: number, confidence: 'low' | 'medium' | 'high' } | null
  displacement?: DisplacementClaim | null
}
interface Comparison {
  status: 'available'
  earlier: { scan: string }
  later: { scan: string }
  revision: string
  rows: Entry[]
  total: number
  nextOffset: number | null
  differenceCount: number
  singleCount: number
  reviewCount: number
  legacyFrame: boolean
}
interface Host {
  scene(): Scene | null
  align(laterScan: string, earlierScan: string): boolean
  highlight(scanId: string, targetId: string): boolean
  preview(scanId: string | null, scans: readonly Visit[]): boolean
}

const sideName = { earlier: 'Earlier', later: 'Later' }
const description: Record<Entry['comparison'], string> = {
  'position-differs': 'Positions differ', 'observed-in-both': 'Seen in both',
  'unobserved-earlier': 'Later only', 'unobserved-later': 'Earlier only', 'needs-review': 'Check match',
}
const movement: Record<DisplacementClaim['status'],string> = {
  moved:'Moved beyond measurement error', within_error:'Within measurement threshold',
  estimated:'Estimated change', unverified:'Movement unverified',
}
const limit = 6
const when = (s: Visit) => Date.parse(s.capturedAt ?? '')
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const metres = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, style: 'unit', unit: 'meter' })
const changed = 'The visits changed. Compare again to see the latest sightings.'

export function mountVisitMemory(panel: HTMLElement, host: Host) {
  const doc = panel.ownerDocument
  const earlier = h(doc, 'select', 'ci-select', { 'aria-label': 'Earlier visit' })
  const later = h(doc, 'select', 'ci-select', { 'aria-label': 'Later visit' })
  const compare = h(doc, 'button', 'ed-btn is-fill', { type: 'button' }, ['Compare'])
  const message = h(doc, 'p', 'ed-say', { role: 'status' })
  const results = h(doc, 'div', 'visits-results')
  const slider = h(doc, 'input', '', { type: 'range', min: '0', step: '1', 'aria-label': 'Browse visits in 3D' })
  const step = (delta: number) => {
    const button = h(doc, 'button', 'ed-btn is-line', {
      type: 'button', 'aria-label': delta < 0 ? 'Older visit' : 'Newer visit',
    }, [iconEl(doc, delta < 0 ? 'chevron-left' : 'chevron-right', 18)])
    button.onclick = () => {
      slider.valueAsNumber += delta
      scrub()
    }
    return button
  }
  const older = step(-1), newer = step(1)
  const all = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Show all visits'])
  const currentDate = h(doc, 'output', '')
  const timeline = h(doc, 'div', 'visits-timeline', {}, [
    currentDate, h(doc, 'div', 'visits-slider', {}, [older, slider, newer]), all,
  ])
  const history = homeHistoryControls(doc, host.scene, pair => {
    if (!fold.open || host.scene()?.key !== key) return reset(changed)
    later.value = pair.laterScan
    chooseEarlier()
    earlier.value = pair.earlierScan
    if (!earlier.value || !later.value) return reset(changed)
    void read(0, pair.revision)
  })
  const body = h(doc, 'div', 'ed-fold-body', {}, [
    h(doc, 'label', '', {}, ['Earlier visit', earlier]),
    h(doc, 'label', '', {}, ['Later visit', later]),
    compare, timeline, history.browse, history.out, message, results,
  ])
  const fold = h(doc, 'details', 'ed-fold visit-memory', { hidden: '' }, [
    h(doc, 'summary', '', {}, [iconEl(doc, 'clock', 18), 'Compare visits', iconEl(doc, 'chevron-down', 18)]), body,
  ])
  panel.prepend(fold)
  const refreshActivity = rememberSighting(panel, host.scene, host.highlight)
  const refreshTwin = privateTwin(panel, host.scene)
  let key: string | undefined
  let visits: Visit[] = []
  let dates: Visit[] = []
  let isolated: string | null = null
  let pending: AbortController | undefined
  let review: AbortController | undefined
  let sharing: ReturnType<typeof visitExport> | undefined
  function stopSharing() {
    sharing?.dispose()
    sharing?.container.remove()
    sharing = undefined
  }

  function describe(index: number, action: string) {
    const entry = dates[index]
    if (!entry) return
    const label = date.format(when(entry)) + ' · ' + (index + 1) + ' of ' + dates.length
    currentDate.textContent = action + ' · ' + label
    slider.valueAsNumber = index
    slider.setAttribute('aria-valuetext', label)
    older.disabled = index === 0
    newer.disabled = index === dates.length - 1
  }
  function release() {
    history.clear()
    review?.abort()
    stopSharing()
    pending?.abort()
    pending = undefined
    compare.disabled = false
    const restore = isolated
    isolated = null
    results.querySelectorAll('[aria-pressed="true"]').forEach(b => b.setAttribute('aria-pressed', 'false'))
    all.hidden = true
    describe(dates.length - 1, 'Browse in 3D')
    if (restore) host.preview(null, visits)
  }
  function isolate(id: string) {
    const index = dates.findIndex(s => s.scanId === id)
    // Also hide undated scans and earlier autosaves of the same walk.
    const scene = host.scene()
    if (index < 0 || !scene || scene.key !== key || !host.preview(id, scene.scans)) {
      release()
      message.textContent = 'Finish any edits and check that the visit is loaded.'
      return false
    }
    isolated = id
    describe(index, 'Showing')
    all.hidden = false
    return true
  }
  function scrub() {
    const chosen = dates[slider.valueAsNumber]
    if (!chosen) return
    if (chosen.scanId !== later.value) earlier.value = chosen.scanId
    void read(0, undefined, undefined, chosen.scanId)
  }

  function reset(status = '') {
    release()
    results.replaceChildren()
    message.textContent = status
    compare.disabled = false
  }
  const option = (s: Visit) => h(doc, 'option', '', { value: s.scanId }, [date.format(when(s)) + ' · ' + s.name])
  function previous(b: Visit) {
    return visits.filter(a => when(a) < when(b) && (a.areaId ?? null) === (b.areaId ?? null) &&
      (!a.sessionId || a.sessionId !== b.sessionId))
  }
  function chooseEarlier() {
    reset()
    const end = visits.find(s => s.scanId === later.value)
    const options = end ? previous(end) : []
    const keep = earlier.value
    earlier.replaceChildren(...options.map(option))
    if (options.some(s => s.scanId === keep)) earlier.value = keep
    dates = end ? [...options.reverse(), end] : []
    slider.max = String(Math.max(0, dates.length - 1))
    describe(dates.length - 1, 'Browse in 3D')
  }
  function refresh() {
    const scene = host.scene()
    if (key === scene?.key) return
    key = scene?.key
    reset()
    fold.open = false
    const sessions = new Set<string>()
    visits = (scene?.scans ?? []).filter(s => Number.isFinite(when(s))).sort((a, b) => when(b) - when(a))
      .filter(s => {
        if (!s.sessionId) return true
        if (sessions.has(s.sessionId)) return false
        sessions.add(s.sessionId)
        return true
      })
    refreshActivity(visits.map(option))
    refreshTwin(visits.map(option))
    later.replaceChildren(...visits.filter(b => previous(b).length > 0).map(option))
    earlier.replaceChildren()
    chooseEarlier()
    fold.hidden = !later.length
  }

  function draw(data: Comparison, offset: number) {
    review?.abort()
    review = new AbortController()
    const counts = [data.differenceCount === 1 ? '1 position differs' : data.differenceCount + ' positions differ',
      data.singleCount + ' seen on one visit']
    if (data.reviewCount) counts.push(data.reviewCount + ' to check')
    message.textContent = counts.join(' · ')
    results.replaceChildren(h(doc, 'p', 'ed-say', {}, [
      'Select a visit to see the object in 3D. A missed sighting can mean it was out of view.',
      data.legacyFrame && ' Check alignment first. A scan lacks a frame ID.',
    ]))
    for (const entry of data.rows) {
      const distance = entry.distance && entry.comparison === 'position-differs'
        ? metres.format(entry.distance.value) + ' apart' : ''
      const confidence = entry.distance ? entry.distance.confidence + ' confidence' : ''
      const pair = h(doc, 'div', 'visits-pair')
      const status = entry.distance && movement[entry.displacement?.status ?? 'unverified']
      const info = [distance || description[entry.comparison], status, confidence].filter(Boolean).join(' · ')
      const row = h(doc, 'article', '', { 'data-state': entry.comparison }, [
        h(doc, 'strong', '', {}, [entry.label]), h(doc, 'p', 'ed-say', {}, [info]), pair,
      ])
      for (const side of ['earlier', 'later'] as const) {
        const sighting = entry[side]
        if (!sighting) {
          pair.append(h(doc, 'span', '', {}, ['No sighting']))
          continue
        }
        const button = h(doc, 'button', 'ed-btn is-line', {
          type: 'button', 'aria-pressed': 'false', 'aria-label': sideName[side] + ' · ' + entry.label,
        }, [iconEl(doc, 'locate-fixed', 16), sideName[side]])
        button.addEventListener('click', () => void read(offset, data.revision, { entry, side, button }))
        pair.append(button)
      }
      results.append(row)
    }
    if (offset || data.nextOffset !== null) {
      const nav = h(doc, 'div', 'visits-pair')
      for (const [name, start] of [['Previous', offset > 0 ? Math.max(0, offset - limit) : null], ['Next', data.nextOffset]] as const) {
        const page = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, [name])
        page.disabled = start === null
        if (start !== null) page.addEventListener('click', () => void read(start, data.revision))
        nav.append(page)
      }
      results.append(h(doc, 'p', 'ed-say', {}, [(offset + 1) + '–' + (offset + data.rows.length) + ' of ' + data.total]), nav)
    }
    const scene = host.scene()
    if (scene && !data.legacyFrame) results.append(transferControl(doc, {
      slug: scene.slug, token: scene.token, earlierScan: data.earlier.scan, laterScan: data.later.scan, revision: data.revision,
    }, review.signal))
    if (scene && !data.legacyFrame && data.total > data.singleCount) {
      results.append(history.link({earlierScan: data.earlier.scan, laterScan: data.later.scan, revision: data.revision}))
      stopSharing()
      sharing = visitExport(doc, scene, { earlierScan: data.earlier.scan, laterScan: data.later.scan, revision: data.revision })
      results.append(sharing.container)
    }
  }

  async function read(offset = 0, revision?: string, pick?: { entry: Entry, side: Side, button: HTMLButtonElement }, preview?: string) {
    const scene = host.scene()
    if (!scene || key !== scene.key || !fold.open || !earlier.value || !later.value) return refresh()
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    const current = () => !controller.signal.aborted && fold.open && host.scene()?.key === scene.key
    const query = { earlierScan: earlier.value, laterScan: later.value, offset, limit, revision }
    if (!pick) { history.clear(); review?.abort(); stopSharing(); results.replaceChildren() }
    compare.disabled = true
    message.textContent = pick ? 'Checking sighting…' : 'Comparing visits…'
    try {
      const response = await fetch(apiUrl('/worlds/' + encodeURIComponent(scene.slug) + '/visit-comparison'), {
        method: 'POST', credentials: apiCredentials(), signal: controller.signal, redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json', ...noQueueHeaders(),
          ...(scene.token ? { Authorization: 'Bearer ' + scene.token } : {}) }, body: JSON.stringify(query),
      })
      if (!current()) return
      if (response.status === 403 || response.status === 401) {
        const signIn = await readWhoAmI()
        if (current()) reset(compareRefused(signIn, Boolean(scene.token)))
        return
      }
      if (response.status === 409) return reset(changed)
      if (!response.ok) throw new Error()
      const data: Comparison | { status: 'unknown', notes: string[], needsAlignment?: boolean } = await response.json()
      if (!current()) return
      if (data.status !== 'available') {
        reset(revision ? changed : data.notes[0] ?? 'Check alignment in this room.')
        if (!revision && data.needsAlignment === true) {
          const open = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Review alignment'])
          open.onclick = () => {
            if (host.scene()?.key !== scene.key || query.laterScan !== later.value || query.earlierScan !== earlier.value) return reset(changed)
            if (!host.align(query.laterScan, query.earlierScan)) message.textContent = 'Finish any edits and show both visits on this floor.'
          }
          results.append(h(doc, 'p', 'ed-say', {}, [
            'Line up the later visit with the earlier one. Check overlapping walls and fixed features across the room. ' +
            'Matching names alone cannot identify the same object. Inspect the error before saving. A move changes the Place layout. ' +
            'Comparing distances still requires verified calibration. Run Understand after alignment to match the visits.',
          ]), open)
        }
        return
      }
      if (!data.revision || (revision && data.revision !== revision) ||
        data.earlier.scan !== query.earlierScan || data.later.scan !== query.laterScan) return reset(changed)
      if (!pick) {
        draw(data, offset)
        if (preview) isolate(preview)
        results.querySelector('article')?.scrollIntoView({ block: 'nearest' })
        return
      }
      // A click can come minutes later. Recheck permission, revision and the exact endpoint before selecting.
      const sighting = data.rows.find(r => r.id === pick.entry.id)?.[pick.side]
      if (!sighting?.targetId || sighting.scan !== data[pick.side].scan ||
        sighting.targetId !== pick.entry[pick.side]?.targetId) return reset(changed)
      const found = isolate(sighting.scan) && host.highlight(sighting.scan, sighting.targetId)
      if (!current()) return
      results.querySelectorAll('[aria-pressed]').forEach(b => b.setAttribute('aria-pressed', 'false'))
      pick.button.setAttribute('aria-pressed', String(found))
      message.textContent = found ? sideName[pick.side] + ' sighting selected in 3D.'
        : 'Couldn’t show that sighting. Finish any edits and check that the scan is visible.'
    } catch {
      if (current()) reset('Can’t read the visits. Check the Scan server and try again.')
    } finally {
      if (pending === controller) {
        pending = undefined
        compare.disabled = false
        if (!current()) refresh()
      }
    }
  }

  earlier.addEventListener('change', () => reset())
  later.addEventListener('change', chooseEarlier)
  slider.addEventListener('input', () => {
    history.clear()
    pending?.abort()
    pending = undefined
    compare.disabled = false
    describe(slider.valueAsNumber, 'Preview')
  })
  slider.addEventListener('change', scrub)
  all.onclick = () => {
    release()
    message.textContent = 'Showing all selected visits.'
  }
  compare.addEventListener('click', () => void read())
  fold.addEventListener('toggle', () => { if (!fold.open) reset() })
  refresh()
  return { refresh, release }
}
