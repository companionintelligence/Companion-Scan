/**
 * A splat made on this phone (the iOS app's on-device splat solve, mobile/ios/SplatKit), shown in the editor:
 * /viewer.html?solvedSplat=<id>. The file stays on the phone: it is read from the app's own folder through
 * Capacitor.convertFileSrc and drawn with the same Spark loader as any splat (./splat-viewer.ts). The editor shows
 * the splat alone, with a bar to go back or share it (viewer.html, body.solved-splat).
 */
import type { NativeSplat, ScanARPlugin } from '../ar/native-bridge.ts'

export const SOLVED_SPLAT_PARAM = 'solvedSplat'

/** One folder name under Documents/splats, as SplatStore.isValidID accepts it. */
const SPLAT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/** The editor page that shows splat `id`. */
export function solvedSplatPage(id: string): string {
  return `/viewer.html?${SOLVED_SPLAT_PARAM}=${encodeURIComponent(id)}`
}

/** The splat the page was opened for, or null (an ordinary editor, or a value that is not a splat id). */
export function solvedSplatIdFrom(search: string): string | null {
  const id = new URLSearchParams(search).get(SOLVED_SPLAT_PARAM)
  return id !== null && SPLAT_ID.test(id) ? id : null
}

type Vec3 = [number, number, number]

function vec3(value: number[] | undefined): Vec3 | null {
  return Array.isArray(value) && value.length === 3 && value.every((v) => Number.isFinite(v))
    ? [value[0]!, value[1]!, value[2]!]
    : null
}

/**
 * Where the camera starts: looking at the foreground's centre, from a place that saw it during the capture. Without
 * one, or with one too close or too far to mean anything, from above and in front at twice the radius.
 */
export function solvedSplatCamera(splat: Pick<NativeSplat, 'center' | 'radius' | 'viewFrom'>): { position: Vec3, target: Vec3 } {
  const target = vec3(splat.center) ?? [0, 0, 0]
  const radius = Number.isFinite(splat.radius) && splat.radius > 0 ? splat.radius : 1
  const from = vec3(splat.viewFrom)
  if (from) {
    const distance = Math.hypot(from[0] - target[0], from[1] - target[1], from[2] - target[2])
    if (distance > 0.2 && distance < radius * 20) return { position: from, target }
  }
  const back = Math.max(radius * 2, 1)
  return { position: [target[0] + back * 0.26, target[1] + back * 0.43, target[2] + back * 0.86], target }
}

/** One line about the splat for the bar. */
export function solvedSplatSummary(splat: Pick<NativeSplat, 'gaussianCount' | 'frameCount' | 'sizeBytes'>): string {
  const size = `${(splat.sizeBytes / 1e6).toFixed(splat.sizeBytes < 1e7 ? 1 : 0)} MB on this iPhone`
  return `${splat.gaussianCount.toLocaleString('en-US')} Gaussians from ${splat.frameCount} frames · ${size}`
}

/** The splat `id` from the phone's list. */
export async function findSolvedSplat(plugin: ScanARPlugin | null, id: string): Promise<NativeSplat> {
  if (!plugin?.listSplats) throw new Error('This splat is on an iPhone. Open it in the Scan app there.')
  const { splats } = await plugin.listSplats()
  const splat = splats.find((candidate) => candidate.id === id)
  if (!splat) throw new Error('This splat is no longer on the phone.')
  return splat
}

type ConvertFileSrc = (path: string) => string

/** Capacitor.convertFileSrc, which gives the web view a URL for a file in the app's folders. */
function capacitorConvertFileSrc(): ConvertFileSrc | undefined {
  return (globalThis as unknown as { Capacitor?: { convertFileSrc?: ConvertFileSrc } }).Capacitor?.convertFileSrc
}

/** The splat's SPZ bytes, read from the app's own folder. */
export async function readSolvedSplat(
  splat: Pick<NativeSplat, 'id' | 'spzPath'>,
  convert: ConvertFileSrc | undefined = capacitorConvertFileSrc(),
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<{ fileBytes: ArrayBuffer, fileName: string }> {
  if (!convert) throw new Error('This page cannot read files from the phone.')
  const response = await fetcher(convert(splat.spzPath))
  if (!response.ok) throw new Error(`The splat file could not be read (HTTP ${response.status}).`)
  return { fileBytes: await response.arrayBuffer(), fileName: `${splat.id}.spz` }
}
