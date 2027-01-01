/**
 * What a device may be asked to download and hold for one trained splat, and
 * which load failures must not be answered with another request.
 *
 * Pure on purpose: no Spark, no DOM types. `fetchScanSplatLayer`
 * (./splat-layer.ts) applies it before it hands a URL to SparkJS, from the
 * sizes the splat-train and splat-finish manifests already record.
 */
import type { SplatLayerSource } from './splat-layer.ts'

/** A coarse primary pointer is read as a phone (tablets included); anything else as a desktop. */
export type SplatDeviceClass = 'phone' | 'desktop'

export interface SplatBudget {
  /** Largest artifact to download, in bytes. */
  maxBytes: number
  /** Most gaussians to decode and draw from it. */
  maxSplats: number
}

/**
 * **Provisional: not measured on any device.** The phone splat count sits
 * inside Spark's published guidance for phones (1–2M on Android, 1–3M on
 * iPhone) and above the trainer's 1M default; the other three numbers are
 * judgement. The budget is per artifact, not a total across scans. Replace
 * them with figures measured on named devices.
 */
export const SPLAT_BUDGETS: Readonly<Record<SplatDeviceClass, Readonly<SplatBudget>>> = {
  phone: { maxBytes: 100 * 1024 * 1024, maxSplats: 1_500_000 },
  desktop: { maxBytes: 1024 * 1024 * 1024, maxSplats: 8_000_000 },
}

export type SplatRefusalReason =
  /** The artifact is larger than the device class may download. */
  | 'over-byte-budget'
  /** The artifact holds more gaussians than the device class may draw. */
  | 'over-splat-budget'
  /** A phone's only choice is the raw PLY, and no manifest says how big it is. */
  | 'size-unknown'

/** One artifact the policy did not request, and the numbers that decided it. */
export interface SplatRefusal {
  source: SplatLayerSource
  reason: SplatRefusalReason
  deviceClass: SplatDeviceClass
  bytes: number | null
  /** True when `bytes` was worked out from the gaussian count rather than read from a manifest. */
  bytesEstimated: boolean
  splats: number | null
  maxBytes: number
  maxSplats: number
}

/** What the manifests say about one artifact. `null` means they do not say. */
export interface SplatArtifactSize {
  bytes: number | null
  bytesEstimated: boolean
  splats: number | null
}

export function detectSplatDeviceClass(): SplatDeviceClass {
  const scope = globalThis as { matchMedia?: (query: string) => { matches: boolean } }
  return scope.matchMedia?.('(pointer: coarse)').matches ? 'phone' : 'desktop'
}

/**
 * Size of a raw INRIA 3DGS PLY, for the raw-only scan: the splat-train manifest
 * records a gaussian count and an SH degree but no byte size. Counts 17 float32
 * properties (normals included, so it errs high) plus the higher SH bands. An
 * unrecorded degree is taken as 3, the largest.
 */
export function estimateRawPlyBytes(splats: number, shDegree: number | undefined): number {
  const degree = shDegree === 0 || shDegree === 1 || shDegree === 2 ? shDegree : 3
  return splats * (17 + 3 * ((degree + 1) ** 2 - 1)) * 4
}

/** Null when the artifact may be requested; otherwise why not. */
export function checkSplatBudget(
  source: SplatLayerSource,
  size: SplatArtifactSize,
  deviceClass: SplatDeviceClass,
): SplatRefusal | null {
  const { maxBytes, maxSplats } = SPLAT_BUDGETS[deviceClass]
  let reason: SplatRefusalReason
  if (size.splats !== null && size.splats > maxSplats) reason = 'over-splat-budget'
  else if (size.bytes !== null && size.bytes > maxBytes) reason = 'over-byte-budget'
  // An unrecorded size refuses only the raw PLY, the heavy one, and only on a phone.
  else if (size.bytes === null && source === 'ply' && deviceClass === 'phone') reason = 'size-unknown'
  else return null
  return { source, reason, deviceClass, ...size, maxBytes, maxSplats }
}

/**
 * Whether a SparkJS load failed because the server refused the credential. Every
 * artifact of a scan sits behind the same check, so a heavier one would be
 * refused too. SparkJS reports the status only in the message
 * (`Failed to fetch "<url>": 401 Unauthorized`).
 */
export function isSplatAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /Failed to fetch "[^"]*": (401|403)\b/.test(message)
}

/** Conservative share of the aggregate detail budget. Unknown costs occupy a full slot.
 * These are declared artifact sizes, never a claim about resident GPU memory. */
export function roomCost(size: SplatArtifactSize, budget: SplatBudget): SplatBudget {
  const cost = (n: number | null, limit: number) => n !== null && Number.isSafeInteger(n) && n > 0 ? n : limit
  return { maxBytes: cost(size.bytes, budget.maxBytes), maxSplats: cost(size.splats, budget.maxSplats) }
}

/** Preserve every higher priority room. If the new room cannot fit, leave the cache unchanged. */
export function roomEvictions(priority: string[], resident: ReadonlyMap<string, SplatArtifactSize>, id: string,
  incoming: SplatArtifactSize, budget: SplatBudget): string[] | null {
  const rank = new Map(priority.map((key, i) => [key, i]))
  const weight = (key: string) => rank.get(key) ?? Infinity
  if (!rank.has(id)) return null
  const total = roomCost(incoming, budget)
  for (const [key, size] of resident) {
    if (key === id) continue
    const part = roomCost(size, budget)
    total.maxBytes += part.maxBytes
    total.maxSplats += part.maxSplats
  }
  const evict: string[] = []
  const fits = () => total.maxBytes <= budget.maxBytes && total.maxSplats <= budget.maxSplats
  for (const key of [...resident.keys()].sort((a, b) => weight(b) - weight(a))) {
    if (fits()) break
    if (weight(key) <= weight(id)) return null
    const part = roomCost(resident.get(key)!, budget)
    total.maxBytes -= part.maxBytes
    total.maxSplats -= part.maxSplats
    evict.push(key)
  }
  return fits() ? evict : null
}

/** Let independent manifest requests overlap. Serialize only decode through cache insertion. */
export class RoomDecodeQueue {
  private tail: Promise<void> = Promise.resolve()
  async acquire(): Promise<() => void> {
    const prior = this.tail
    let release!: () => void
    this.tail = new Promise<void>(resolve => { release = resolve })
    await prior
    return release
  }
}
