import type { Appearance } from './surface-splats.ts'
import { createPin, forgetPin, pinScope, savedPin, type PinScope } from './compare-pin.ts'
import { WALK_ACCOUNT_BOUNDARY_KEY } from '../../shared/storage-keys.ts'
import { registerPWA } from '../../pwa.ts'
import { readBundle, type Pair } from './compare-model.ts'
import { compareStage, type Mode } from './compare-stage.ts'
const standalone = import.meta.env.MODE === 'room-offline'
if (!standalone) registerPWA({ flushQueue: false })
const el = (id: string) => document.getElementById(id)!
const files = el('files') as HTMLInputElement
const area = el('area') as HTMLSelectElement
const furniture = el('furniture') as HTMLSelectElement
const appearance = el('appearance') as HTMLSelectElement
appearance.onchange = () => view?.style(appearance.value as Appearance)
const divider = el('divider') as HTMLInputElement
let view: Awaited<ReturnType<typeof compareStage>> | undefined
let pairs: Pair[] = []
let generation = 0
const remember = el('remember') as HTMLInputElement
let scope: PinScope | null = null
let busy = false
let confirmUntil = 0
let confirmed: ReturnType<typeof savedPin>
function accountMarker() {
  try {
    return localStorage.getItem(WALK_ACCOUNT_BOUNDARY_KEY)
  } catch {
    return undefined // Unavailable storage allows session-only review.
  }
}
let owner: string | null | undefined
function valid(run: number) {
  if (generation !== run) return false
  if (!standalone && owner !== accountMarker()) {
    clear()
    return false
  }
  return true
}
function pinActions() {
  const found = !!savedPin(scope)
  el('pin').textContent = found ? 'Restore in AR' : 'Place in AR'
  el('forget').textContent = 'Forget pin'
  el('forget').hidden = !found
  el('remember-option').hidden = found || !scope?.current()
  el('pin-note').hidden = !found && !scope?.current()
  remember.checked = false
  confirmUntil = 0
  confirmed = undefined
  busy = false
}
async function setupAR(current: NonNullable<typeof view>, data: Pair[]) {
  const run = generation
  if (!(await navigator.xr?.isSessionSupported('immersive-ar')) || !valid(run)) return
  let local: PinScope | null = null
  try {
    local = await pinScope(data, localStorage)
  } catch {
    /* session only */
  }
  if (!valid(run) || view !== current) return
  scope = local
  pinActions()
  el('ar-tools').hidden = false
}
function startAR() {
  const current = view
  if (!current || busy || !valid(generation)) return
  if (scope && !scope.current()) {
    clear()
    return
  }
  const existing = !!savedPin(scope)
  if (existing !== (el('forget').hidden === false)) {
    pinActions()
    return
  }
  const report = (text: string) => {
    if (view === current) el('pin-info').textContent = text
  }
  const pin = createPin(existing ? 'restore' : remember.checked && scope ? 'save' : 'place', scope, report)
  busy = true
  const done = () => {
    if (current !== view) return
    pinActions()
    if (savedPin(scope)) report('Pin kept on this headset. Use Restore in AR to locate it again.')
    else report('Session ended without a saved pin.')
  }
  void current.enter(pin, done).catch(() => {
    pin.dispose()
    done()
    report('AR anchors are unavailable. Keep reviewing here or try VR.')
  })
}
async function forget() {
  if (!scope || busy || !valid(generation)) return
  if (!confirmed || performance.now() >= confirmUntil) {
    confirmed = savedPin(scope)
    if (!confirmed) return pinActions()
    confirmUntil = performance.now() + 10000
    el('forget').textContent = 'Confirm removal'
    el('pin-info').textContent = 'Confirm to remove this device pin. The headset may open AR briefly.'
    return
  }
  const current = view
  busy = true
  const ok = await forgetPin(scope, confirmed).catch(() => false)
  if (current === view) {
    pinActions()
    el('pin-info').textContent = ok
      ? 'Pin removed from this headset.'
      : 'Removal incomplete. Retry with headset tracking active.'
  }
}
function clear() {
  generation++
  confirmed = undefined
  owner = undefined
  el('error').textContent = ''
  scope = null
  busy = false
  el('ar-tools').hidden = true
  el('pin-info').textContent = ''
  remember.checked = false
  view?.dispose()
  view = undefined
  pairs = []
  area.replaceChildren()
  furniture.replaceChildren()
  files.value = ''
  appearance.value = 'mesh'
  el('detail-count').textContent = ''
  el('review').hidden = el('clear').hidden = el('vr').hidden = true
  el('start').hidden = false
  el('details').textContent =
    el('selection').textContent =
    el('support').textContent =
    el('regions').textContent =
      ''
}
function show(mode: Mode) {
  for (const name of ['one', 'two', 'split', 'combined'])
    el(name).setAttribute('aria-pressed', String(name === mode))
  el('mix').hidden = mode !== 'combined'
  el('swipe').hidden = mode !== 'split'
  view?.setMode(mode)
}
function select(label: string) {
  furniture.value = label
  view?.highlight(label)
  const pair = pairs[area.selectedIndex]
  const info = [pair.moving, pair.reference].map((visit, i) => {
    const rows = [...visit.labels.values()].filter((x) => x.label === label)
    const support = rows.length
      ? (rows.some((x) => x.editable) ? 'candidate' : 'fixed') +
        ' · ' +
        rows.reduce((n, r) => n + r.triangles, 0) +
        ' triangles'
      : 'unlabeled'
    return (i ? 'B' : 'A') + ' · ' + support
  })
  el('selection').textContent = label
    ? info.join('   /   ') + ' — Similar labels do not confirm identity.'
    : 'Tap a labeled surface or choose a category. Dark areas may be incomplete.'
}
function title(pair: Pair, i: number) {
  const labels = [...pair.moving.labels.values()].map((row) => row.label)
  const anchor = ['Sink', 'Range', 'Island', 'Table', 'Sofa', 'Refrigerator'].find((n) => labels.includes(n))
  return anchor ? 'Section ' + (i + 1) + ' · ' + anchor : 'Section ' + (i + 1)
}
function section() {
  divider.value = '50'
  el('edge').style.left = '50%'
  const pair = pairs[area.selectedIndex]
  view?.section(area.selectedIndex)
  el('title').textContent = 'Visit A and visit B'
  el('support').textContent = pair.inliers + ' / ' + pair.matches
  el('regions').textContent = String(pair.regions)
  el('weak').hidden = pair.held * 2 >= pair.checks
  el('details').textContent =
    pair.held +
    ' of ' +
    pair.checks +
    ' held-out matches agreed. Median fit error was ' +
    (100 * pair.residual).toFixed(2) +
    '% of model span.'
  const labels = new Set(
    [...pair.moving.labels.values(), ...pair.reference.labels.values()].map((r) => r.label),
  )
  furniture.replaceChildren(new Option(labels.size ? 'All surfaces' : 'No labeled furniture', ''))
  for (const label of [...labels].sort()) furniture.add(new Option(label, label))
  furniture.disabled = !labels.size
  select('')
}
async function open(input: Blob[]) {
  clear()
  if (!standalone) owner = accountMarker()
  const run = generation
  el('open').setAttribute('disabled', '')
  el('error').textContent = 'Checking file pair…'
  try {
    const data = await readBundle(input)
    if (!valid(run)) return
    el('start').hidden = true
    el('review').hidden = false
    const current = await compareStage(el('viewport'), data, select, show)
    if (!valid(run)) {
      current.dispose()
      return
    }
    view = current
    pairs = data
    area.replaceChildren(...data.map((_, i) => new Option(title(data[i], i), String(i))))
    el('area-label').hidden = area.hidden = data.length === 1
    section()
    show('split')
    el('clear').hidden = standalone
    if (!standalone && navigator.xr) {
      void setupAR(current, data).catch(() => {})
      void navigator.xr
        .isSessionSupported('immersive-vr')
        .then((ok) => {
          if (ok && view === current) el('vr').hidden = false
        })
        .catch(() => {})
    }
  } catch {
    if (run === generation) {
      clear()
      el('error').textContent =
        'Unable to compare. Use the original GLBs with their accepted alignment and matching labels. Check WebGL support.'
    }
  } finally {
    if (!standalone) el('open').removeAttribute('disabled')
  }
}
for (const mode of ['one', 'two', 'split', 'combined'] as const) el(mode).onclick = () => show(mode)
divider.oninput = () => {
  const f = divider.valueAsNumber / 100
  view?.slide(f)
  el('edge').style.left = divider.value + '%'
}
el('ref').onclick = () => view?.reset('reference')
el('reset').onclick = () => view?.reset('camera')
el('fit').onclick = () => view?.reset('fit')
area.onchange = section
furniture.onchange = () => select(furniture.value)
el('vr').onclick = () =>
  void view?.enter().catch(() => {
    el('selection').textContent = 'Could not start immersive VR.'
  })
window.addEventListener('pageshow', (e) => {
  if (standalone && e.persisted) location.reload()
})
el('clear').onclick = () => {
  clear()
  el('error').textContent = ''
}
if (!standalone) {
  el('pin').onclick = startAR
  el('forget').onclick = () => void forget()
  window.addEventListener('storage', (event) => {
    // Also invalidate an in-flight decode or XR capability probe before a pin exists.
    if (event.key === null || event.key === WALK_ACCOUNT_BOUNDARY_KEY) clear()
  })
  window.addEventListener('pageshow', () => {
    if (view) valid(generation)
  })
  el('open').onclick = () => files.click()
  el('open').removeAttribute('disabled')
  files.onchange = () => {
    if (files.files?.length) void open([...files.files])
  }
} else if (location.protocol === 'file:') {
  el('open').hidden = true
  const items = [...document.querySelectorAll('script[data-part]')].map((tag) => {
    const raw = atob(tag.textContent ?? '')
    tag.remove()
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return new Blob([bytes])
  })
  void open(items)
}
window.addEventListener('pagehide', clear)
