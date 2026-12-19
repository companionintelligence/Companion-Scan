import { LineBasicMaterial, LineSegments, Vector3, type Object3D } from 'three'
import type { DetectLabelMarker, ScanDetectLayer } from './splat-detect-layer.ts'
import { isolateSplatBox, type LoadedSplat } from './splat-viewer.ts'
import type { formatPhotoCheck } from './splat-layer.ts'

/** Locate the largest held-out error without implying a pixel-level mask or a complete heatmap. */
export function drawPhotoCheck(stats: HTMLElement, check: ReturnType<typeof formatPhotoCheck>): void {
  if (!check.summary) return
  const summary = document.createElement('div')
  summary.textContent = check.summary
  stats.prepend(summary)
  if (!check.patch) return
  const row = document.createElement('div')
  row.className = 'ed-pair'
  row.style.marginBottom = '8px'
  const grid = document.createElement('span')
  grid.setAttribute('aria-hidden', 'true')
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,10px);grid-auto-rows:10px;gap:2px;align-self:center'
  for (let i = 0; i < 16; i++) {
    const square = document.createElement('span')
    square.style.borderRadius = '2px'
    square.style.background = i === check.patch.cell ? 'var(--warning)' : 'var(--popover)'
    grid.append(square)
  }
  const text = document.createElement('span')
  const title = document.createElement('strong')
  title.textContent = check.patch.title
  text.append(title, document.createElement('br'), check.patch.comparison)
  row.append(grid, text)
  stats.prepend(row)
}

/** Count detector hits, not unique photographs. Multiple hits may come from the same rendered view. */
export function detectionEvidence(marker: DetectLabelMarker): string {
  const parts: string[] = []
  const { frameVotes, score } = marker
  if (frameVotes !== undefined) parts.push(`${frameVotes} detector hit${frameVotes === 1 ? '' : 's'}`)
  if (score !== undefined && Number.isFinite(score)) parts.push(`Peak score ${score.toFixed(2)}`)
  return parts.join(' · ') || 'No detection scores available.'
}

/**
 * An empty box gives a blank crop. Check a bounded set of centres in file coordinates on selection,
 * never on a render tick. Missing CPU data or a miss in a sample cannot establish an empty box.
 */
export function measureBoxSupport(loaded: LoadedSplat, box: Object3D) {
  const data = loaded.mesh.packedSplats ?? loaded.mesh.extSplats
  if (!data || !data.numSplats || ('packedArray' in data && !data.packedArray)) return undefined
  const count = Math.min(8192, data.numSplats)
  const inverse = box.quaternion.clone().invert()
  const local = new Vector3()
  let inside = 0
  for (let i = 0; i < count; i++) {
    const { center, opacity } = data.getSplat(Math.floor(i * data.numSplats / count))
    if (!(opacity > 0)) continue
    local.copy(center).sub(box.position).applyQuaternion(inverse)
    if (Math.abs(local.x) < box.scale.x / 2 && Math.abs(local.y) < box.scale.y / 2
      && Math.abs(local.z) < box.scale.z / 2) inside++
  }
  return { inside, checked: count, sampled: count < data.numSplats }
}

type Support = ReturnType<typeof measureBoxSupport>

export function supportText(result: Support): string {
  if (!result) return ''
  const n = result.inside.toLocaleString()
  if (result.sampled) return `${n} in box · ${result.checked.toLocaleString()} Gaussians sampled`
  return `${n} visible Gaussian${result.inside === 1 ? '' : 's'} in box`
}

function supportStatus(result: Support): 'present' | 'empty' | 'unknown' {
  return result?.inside ? 'present' : result && !result.sampled ? 'empty' : 'unknown'
}

export function boxSupport(loaded: LoadedSplat, box: Object3D): 'present' | 'empty' | 'unknown' {
  return supportStatus(measureBoxSupport(loaded, box))
}

/** The review owns one temporary crop. A layer swap, fold close or change of selection releases it. */
export function createSplatObjectReview(
  panel: HTMLDetailsElement,
  focus: (box: Object3D) => void,
  redraw: () => void,
) {
  const select = panel.querySelector('select')!
  const evidence = panel.querySelector<HTMLElement>('[data-evidence]')!
  const hint = panel.querySelector<HTMLElement>('[data-hint]')!
  const focusButton = panel.querySelector<HTMLButtonElement>('[data-focus]')!
  const crop = panel.querySelector<HTMLButtonElement>('[data-crop]')!
  const summary = panel.querySelector<HTMLElement>('.ed-row-sub')!
  const material = new LineBasicMaterial({ color: 0x5ffada, transparent: true, opacity: 0.78, depthWrite: false })
  let outline: LineSegments | undefined
  let layer: ScanDetectLayer | undefined
  let splat: LoadedSplat | undefined
  let isolated: Object3D | undefined
  let release: (() => void) | undefined
  const current = () => layer?.labels[select.selectedIndex]

  function reset(): void {
    release?.()
    release = undefined
    isolated = undefined
    outline?.removeFromParent()
    outline = undefined
  }

  let support: Support
  function checkSupport(): void {
    const marker = current()
    support = panel.open && splat && marker?.canCrop && layer?.manifest.input === 'splat'
      ? measureBoxSupport(splat, marker.object) : undefined
  }

  const empty = () => supportStatus(support) === 'empty'
  const canIsolate = () => layer?.manifest.input === 'splat' && current()?.canCrop && splat && !empty()

  // The selection stays visible even with the all-boxes overlay off. Share the box
  // geometry but never mutate its material or the visibility of other scans.
  function showOutline(): void {
    const marker = current()
    if (outline || !panel.open || !splat || !marker?.canCrop ||
        layer?.manifest.input !== 'splat' || !(marker.object instanceof LineSegments)) return
    outline = marker.object.clone(false)
    outline.material = material
    outline.name = 'splat-selection'
    outline.userData = { overlay: true }
    outline.visible = true
    outline.raycast = () => {}
    splat.mesh.add(outline)
  }

  function show(): void {
    const marker = current()
    const unavailable = layer?.unavailable
    select.hidden = evidence.hidden = focusButton.hidden = crop.hidden = Boolean(unavailable)
    if (!marker) {
      evidence.textContent = ''
      summary.textContent = unavailable ? 'Boxes unavailable' : ''
      hint.textContent = unavailable ?? ''
      return
    }
    showOutline()
    evidence.textContent = [detectionEvidence(marker), supportText(support)].filter(Boolean).join(' · ')
    crop.textContent = isolated ? 'Full splat' : 'Isolate'
    crop.disabled = !canIsolate()
    summary.textContent = isolated
      ? `Isolated · ${marker.text}`
      : `${layer!.labels.length} detected · Inspect one at a time`
    hint.textContent = isolated
      ? 'Box preview only. Nearby surfaces may be included. The saved splat stays unchanged.'
      : empty() ? 'This box contains no visible splat centers. Try another object.'
      : !splat ? 'Show the trained splat to isolate a box.'
      : crop.disabled ? 'This box has no verified splat coordinates. Use Focus to inspect it.'
      : support?.sampled && !support.inside ? 'No centers found in the sample. The full splat may still have points here.'
      : 'Isolate previews the part of this splat inside the box.'
  }

  function inspect(isolate: boolean): void {
    reset()
    const marker = current()
    if (marker && isolate && canIsolate() && splat) {
      release = isolateSplatBox(splat, marker.object)
      if (release) isolated = marker.object
    }
    show()
    if (isolate && !isolated && !crop.disabled) hint.textContent = 'This box could not be isolated. The full splat is shown.'
    redraw()
    if (marker) focus(marker.object)
  }

  select.addEventListener('change', () => {
    checkSupport()
    inspect(Boolean(isolated))
  })
  focusButton.addEventListener('click', () => {
    const marker = current()
    if (marker) focus(marker.object)
  })
  crop.addEventListener('click', () => inspect(!isolated))
  panel.addEventListener('toggle', () => {
    if (panel.open) {
      checkSupport()
      show()
    } else if (isolated || outline) {
      reset()
      show()
      redraw()
    }
  })

  return {
    /** Other detections on this scan follow the preview. Other scans and unrelated layers do not. */
    excludes: (node: Object3D) => Boolean(isolated && node !== isolated && node.parent === isolated.parent),
    sync(next?: ScanDetectLayer, loaded?: LoadedSplat): void {
      if (layer === next && splat === loaded) return
      reset()
      if (layer !== next) {
        panel.open = false
        panel.hidden = !next?.labels.length && !next?.unavailable
        select.replaceChildren(...(next?.labels ?? []).map((m, i) => new Option(`${i + 1} · ${m.text}`, String(i))))
      }
      layer = next
      splat = loaded
      checkSupport()
      show()
    },
  }
}
