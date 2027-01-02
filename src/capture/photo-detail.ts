import type { AcceptedView } from './room-photo-views.ts'
import { dot, isUsablePose, length, normalize, rotate, sub } from '../ar/scene-geometry.ts'

const width = 128,
  height = 96,
  tile = 32
export type PatchQuality = 'soft' | 'dark' | 'glare' | 'detail' | 'overlap'
export interface DetailMap {
  tiles: PatchQuality[]
  advice: string
  pairs: number
}
export interface DetailSample {
  luma: Uint8Array
  view: AcceptedView
}

/** This image already went through the user's shutter or consented auto path.
 * Keep one downsampled luminance plane in RAM, never another stored image. */
export async function readDetail(jpeg: Blob, view: AcceptedView): Promise<DetailSample | undefined> {
  if (!isUsablePose(view.pose) || !jpeg.size) return
  const bitmap = await createImageBitmap(jpeg)
  try {
    const luma = detailLuma(bitmap)
    if (!luma) return
    return { luma, view }
  } finally {
    bitmap.close()
  }
}

/** The same bounded thumbnail for retention and the live detail map. */
export function detailLuma(bitmap: ImageBitmap): Uint8Array | undefined {
  const canvas =
    typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(width, height)
      : document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) return
  ctx.drawImage(bitmap, 0, 0, width, height)
  const rgba = ctx.getImageData(0, 0, width, height).data
  const luma = new Uint8Array(width * height)
  for (let i = 0; i < luma.length; i++)
    luma[i] = (77 * rgba[4 * i] + 150 * rgba[4 * i + 1] + 29 * rgba[4 * i + 2]) >> 8
  return luma
}

function quality(luma: Uint8Array, x: number, y: number): PatchQuality {
  let clipped = 0,
    dark = 0,
    edges = 0
  for (let j = y + 1; j < y + tile - 1; j++)
    for (let i = x + 1; i < x + tile - 1; i++) {
      const p = j * width + i
      if (luma[p] < 22) dark++
      if (luma[p] > 244) clipped++
      const d = 4 * luma[p] - luma[p - 1] - luma[p + 1] - luma[p - width] - luma[p + width]
      if (Math.abs(d) > 27) edges++
    }
  if (dark > 405) return 'dark'
  if (clipped > 270) return 'glare'
  return edges < 54 ? 'soft' : 'detail'
}

function sideways(a: AcceptedView, b: AcceptedView) {
  if (
    !a.arRunId ||
    a.arRunId !== b.arRunId ||
    a.epoch !== b.epoch ||
    a.scaleMode !== b.scaleMode ||
    !isUsablePose(a.pose) ||
    !isUsablePose(b.pose)
  )
    return false
  const ray = normalize(rotate(a.pose.rotation, { x: 0, y: 0, z: -1 }))
  const next = normalize(rotate(b.pose.rotation, { x: 0, y: 0, z: -1 }))
  if (!ray || !next || dot(ray, next) < 0.85) return false
  const delta = sub(b.pose.position, a.pose.position)
  const d = length(delta)
  if (!(d > 0) || Math.abs(dot(ray, delta)) > 0.85 * d) return false
  // Without known scale, require motion relative to the optical axis and
  // visual displacement. This only suggests overlap, never a metric fit.
  return a.scaleMode === 'native-metric' || a.scaleMode === 'webxr-metric' ? d >= 0.08 && d <= 1.5 : true
}

/** Search a textured patch in the previous photo. Reject duplicates,
 * repetitive patterns and ambiguous matches, even with a good pose. */
function overlaps(current: Uint8Array, previous: Uint8Array, x: number, y: number) {
  let best = Infinity,
    second = Infinity,
    shift = 0
  for (let dy = -8; dy <= 8; dy++)
    for (let dx = -8; dx <= 8; dx++) {
      let diff = 0
      for (let j = 8; j < 24; j += 2)
        for (let i = 8; i < 24; i += 2) {
          const p = (y + j) * width + x + i
          diff += Math.abs(current[p] - previous[p + dx + dy * width])
        }
      if (diff < best) {
        second = best
        best = diff
        shift = Math.hypot(dx, dy)
      } else second = Math.min(second, diff)
    }
  return shift >= 2 && best < 64 * 14 && best < second * 0.8
}

/**
 * Count clipped pixels across the entire plane as well as the tiles, whose
 * edge detector skips borders. The half-frame limits are conservative
 * heuristics. Three textured tiles matches the existing room pass minimum.
 */
export function photoSignal(luma: Uint8Array) {
  if (luma.length !== width * height) throw Error('Invalid photo sample')
  const tiles: PatchQuality[] = []
  for (let y = 0; y < height; y += tile)
    for (let x = 0; x < width; x += tile) tiles.push(quality(luma, x, y))

  let clipped = 0
  for (const value of luma) if (value > 244) clipped++
  const glare = tiles.filter((t) => t === 'glare').length
  const detail = tiles.filter((t) => t === 'detail').length
  return { tiles, overexposed: clipped * 2 >= luma.length || glare * 2 >= tiles.length, enoughDetail: detail >= 3 }
}

export function photoDetail(current: DetailSample, previous?: DetailSample): DetailMap & { useful: boolean } {
  const { tiles, enoughDetail, overexposed } = photoSignal(current.luma)
  if (previous && sideways(previous.view, current.view) && previous.luma.length === width * height) {
    for (let i = 0; i < tiles.length; i++) {
      const x = i % 4 * tile, y = Math.floor(i / 4) * tile
      if (tiles[i] === 'detail' && overlaps(current.luma, previous.luma, x, y)) tiles[i] = 'overlap'
    }
  }
  const pairs = tiles.filter((v) => v === 'overlap').length
  const glare = tiles.indexOf('glare')
  const problem = glare >= 0 ? glare : tiles.findIndex((v) => v === 'dark' || v === 'soft')
  const spot =
    ['Upper', 'Middle', 'Lower'][Math.floor(problem / 4)] +
    ' ' +
    ['left', 'center left', 'center right', 'right'][problem % 4]
  const advice =
    problem < 0
      ? pairs >= 3
        ? 'Details overlap. Keep a fixed edge in view.'
        : 'If clear, step sideways and keep the same edge in view.'
      : spot +
        ' · ' +
        (tiles[problem] === 'dark'
          ? 'Add light and retake.'
          : tiles[problem] === 'glare'
            ? 'Change angle to reduce glare.'
            : 'Hold steady and include an edge.')
  return { tiles, advice, pairs, useful: enoughDetail && !overexposed }
}
