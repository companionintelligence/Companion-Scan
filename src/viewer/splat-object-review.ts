import { Vector3, type Object3D } from 'three'
import type { DetectLabelMarker, ScanDetectLayer } from './splat-detect-layer.ts'
import { isolateSplatBox, type LoadedSplat } from './splat-viewer.ts'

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
export function boxSupport(loaded: LoadedSplat, box: Object3D): 'present' | 'empty' | 'unknown' {
  const data = loaded.mesh.packedSplats ?? loaded.mesh.extSplats
  if (!data || !data.numSplats || ('packedArray' in data && !data.packedArray)) return 'unknown'
  const count = Math.min(8192, data.numSplats)
  const inverse = box.quaternion.clone().invert()
  const local = new Vector3()
  for (let i = 0; i < count; i++) {
    const { center, opacity } = data.getSplat(Math.floor(i * data.numSplats / count))
    if (!(opacity > 0)) continue
    local.copy(center).sub(box.position).applyQuaternion(inverse)
    if (Math.abs(local.x) < box.scale.x / 2 && Math.abs(local.y) < box.scale.y / 2
      && Math.abs(local.z) < box.scale.z / 2) return 'present'
  }
  return count === data.numSplats ? 'empty' : 'unknown'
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
  const crop = panel.querySelector<HTMLButtonElement>('[data-crop]')!
  const summary = panel.querySelector<HTMLElement>('.ed-row-sub')!
  let layer: ScanDetectLayer | undefined
  let splat: LoadedSplat | undefined
  let isolated: Object3D | undefined
  let release: (() => void) | undefined
  const current = () => layer?.labels[select.selectedIndex]

  function reset(): void {
    release?.()
    release = undefined
    isolated = undefined
  }

  let support: ReturnType<typeof boxSupport> = 'unknown'
  function checkSupport(): void {
    const marker = current()
    support = splat && marker?.canCrop && layer?.manifest.input === 'splat'
      ? boxSupport(splat, marker.object) : 'unknown'
  }

  function show(): void {
    const marker = current()
    if (!marker) return
    evidence.textContent = detectionEvidence(marker)
    crop.textContent = isolated ? 'Full splat' : 'Isolate'
    crop.disabled = !splat || layer?.manifest.input !== 'splat' || !marker.canCrop || support === 'empty'
    summary.textContent = isolated
      ? `Isolated · ${marker.text}`
      : `${layer!.labels.length} detected · Inspect one at a time`
    hint.textContent = isolated
      ? 'Showing the splat inside this estimated box. Other layers and downloads stay unchanged.'
      : support === 'empty' ? 'This box contains no visible splat centers. Try another object.'
      : !splat ? 'Show the trained splat to isolate a box.'
      : crop.disabled ? 'This box has no verified splat coordinates. Use Focus to inspect it.'
      : 'Isolate previews the part of this splat inside the box.'
  }

  function inspect(isolate: boolean): void {
    reset()
    const marker = current()
    checkSupport()
    if (marker && isolate && support !== 'empty' && splat && marker.canCrop && layer?.manifest.input === 'splat') {
      release = isolateSplatBox(splat, marker.object)
      if (release) isolated = marker.object
    }
    show()
    if (isolate && !isolated && support !== 'empty' && !crop.disabled) hint.textContent = 'This box could not be isolated. The full splat is shown.'
    redraw()
    if (marker) focus(marker.object)
  }

  select.addEventListener('change', () => inspect(Boolean(isolated)))
  panel.querySelector('[data-focus]')!.addEventListener('click', () => {
    const marker = current()
    if (marker) focus(marker.object)
  })
  crop.addEventListener('click', () => inspect(!isolated))
  panel.addEventListener('toggle', () => {
    if (!panel.open && isolated) {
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
        panel.hidden = !next?.labels.length
        select.replaceChildren(...(next?.labels ?? []).map((m, i) => new Option(`${i + 1} · ${m.text}`, String(i))))
      }
      layer = next
      splat = loaded
      checkSupport()
      show()
    },
  }
}
