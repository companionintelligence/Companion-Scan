/** Private, read-only view of one verified Companion subject on the Scan host.
 * Re-resolve ownership on each operation. Neither a scan alias nor a session
 * filename supplied by an assistant can grant access or become a path. */
import { cameraBinding, cameraBundle, lens, snapshot, withRenderSlot, type Lens } from './splat_camera.ts'
import { createHash } from 'node:crypto'
import { constants, lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDerivedScanFile } from '../../src/shared/scan-layers.ts'
import { briefKind } from '../../src/shared/scene-tasks.ts'
import { isServerSessionId } from '../../src/shared/session-id.ts'
import { redactForAssist } from '../assist/assist_redaction.ts'
import { scanIdFor } from '../scan_id.ts'
import { ownerFromRecord } from '../scan_owner.ts'
import { floorProjection } from './evidence_geometry.ts'
import { projectScan } from './scan_evidence.ts'
import { projectAccountReviews, type AccountReviews, type PinnedWalk } from './account_reviews.ts'

type Fields = Record<string, unknown>
type Segment = [number, number, number, number]
export interface AccountScanSummary {
  scan: string
  name?: string
  uploadedAt: string
  types: string[]
  reviewedTypes?: string[]
  hasPlan: boolean
  partial: boolean
  frames: number[]
  hasSplatViews?: true
}
export interface AccountObservation {
  id: string
  label: string
  confidence?: number
  u?: number
  v?: number
  up?: number
  aboveFloorM?: number
  insideMappedFloor?: boolean
  floorPatchOffsetM?: number
}
export interface AccountWalk extends AccountScanSummary {
  objects: AccountObservation[]
  reviewed?: ReturnType<typeof projectAccountReviews>
  unaligned: boolean
  areaM2: number | null
  ceilingHeightM: number | null
  outlines: [number, number][][]
  walls: Segment[]
  openings: Segment[]
  missingCoverage: string[]
  possibleMultipleLevels: boolean
}
export interface AccountSourceOptions {
  scansDir: string
  sessionsDir?: string
  /** Never supplied by MCP arguments. The bridge verifies the current account. */
  sub: string
  photos?: boolean
  splats?: boolean
  /** Optional operator-provided byte pins, never a source of account authority. */
  reviews?: AccountReviews
  scanIsBeingDeleted?: (filename: string, glb: boolean) => boolean
  sessionIsBeingDeleted?: (id: string) => boolean
}

function record(v: unknown): Fields | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : undefined
}
const rows = (v: unknown, max: number): Fields[] =>
  Array.isArray(v)
    ? v
        .slice(0, max)
        .map(record)
        .filter((x) => x !== undefined)
    : []

// Only regular files. Check the actual opened handle for type, links and size,
// then check that the same file is still present after reading it.
async function stamp(file: string) {
  const s = await lstat(file, { bigint: true }).catch(() => null)
  return s?.isFile() && s.nlink === 1n ? [s.dev, s.ino, s.ctimeNs, s.size].join(':') : null
}
async function read(file: string, max: number) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = await fd.stat({ bigint: true })
    if (!s.isFile() || s.nlink !== 1n || s.size > BigInt(max)) return null
    const bytes = Buffer.alloc(Number(s.size))
    let pos = 0
    while (pos < bytes.length) {
      const { bytesRead } = await fd.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) return null
      pos += bytesRead
    }
    const version = [s.dev, s.ino, s.ctimeNs, s.size].join(':')
    return (await stamp(file)) === version ? { bytes, version, mtime: Number(s.mtimeMs) } : null
  } finally {
    await fd.close()
  }
}
async function jsonFile(path: string, max = 8 * 1024 * 1024, hash = false) {
  try {
    const file = await read(path, max)
    if (!file) return null
    const data = record(JSON.parse(file.bytes.toString('utf8')))
    return data
      ? {
          data,
          version: file.version,
          mtime: file.mtime,
          digest: hash ? createHash('sha256').update(file.bytes).digest('hex') : undefined,
        }
      : null
  } catch {
    return null
  }
}
async function directory(path: string) {
  return (await lstat(path).catch(() => null))?.isDirectory() === true
}

function displayName(meta: Fields, sub: string, base: string) {
  const candidate = meta.scanName ?? meta.title ?? meta.name
  if (typeof candidate !== 'string' || !/^[\p{L}\p{N} ()'_’-]{1,80}$/u.test(candidate)) return
  const name = candidate.trim()
  // Uploads often use the export filename as scanName. Do not return it.
  if (
    !name ||
    base === name ||
    base.endsWith('_' + name) ||
    /[\w-]{25,}|(?:^| )(?:sess-|viewer-|owner-|editor-)/i.test(name)
  )
    return
  const address = typeof meta.geoDisplayAddress === 'string' ? [meta.geoDisplayAddress] : []
  return redactForAssist(name, [sub], address) === name ? name : undefined
}

function kind(label: unknown) {
  const value = typeof label === 'string' ? briefKind(label) : 'object'
  return value !== 'object' && /^[a-z][a-z0-9 -]{0,39}$/.test(value) ? value : undefined
}

function metric(meta: Fields, plan?: Fields) {
  if (meta.simulated === true || (meta.scaleKind != null && meta.scaleKind !== 'metric')) return false
  if (meta.scaleMode != null && meta.scaleMode !== 'webxr-metric' && meta.scaleMode !== 'native-metric') return false
  const graph = record(meta.sceneGraph)
  // Native scene plans may predate upload calibration. Accept their measured
  // planes only when the plan also identifies the same native runtime. Its
  // metre units and scan coordinate frame are checked by projectScan.
  const native =
    (graph?.source === 'arkit' || graph?.source === 'arcore') &&
    graph.source === plan?.source &&
    rows(graph.planes, 4096).length > 0
  return (
    meta.scaleKind === 'metric' ||
    meta.scaleMode != null ||
    (meta.source === 'quest-passthrough' && graph?.source === 'meta-openxr') ||
    native
  )
}

function project(meta: Fields, plan: Fields | undefined) {
  const detections = rows(meta.detections, 4096)
  const types = new Set<string>()
  const addType = (value: unknown) => {
    const label = kind(value)
    // The closed vocabulary already bounds this set. A prefix limit makes
    // late detections visible to tag lookup but invisible to library search.
    if (label) types.add(label)
    return label
  }
  const selected: Fields[] = []
  const ids = new Set<string>()
  const duplicate = new Set<string>()
  for (const d of detections) {
    if (typeof d.objectId === 'string') {
      if (ids.has(d.objectId)) duplicate.add(d.objectId)
      ids.add(d.objectId)
    }
    if (addType(d.label)) selected.push(d)
  }
  // Image-only sightings carry no spatial point or identity.
  if (Array.isArray(meta.labels)) meta.labels.slice(0, 1000).forEach(addType)
  for (const frame of rows(meta.frameTags, 2000)) for (const d of rows(frame.detections, 100)) addType(d.label)

  const epochs = new Set<unknown>([
    record(meta.sceneGraph)?.epoch,
    record(meta.frameEpochs)?.floorEpoch,
    plan?.measuredEpoch,
  ])
  for (const plane of rows(record(meta.sceneGraph)?.planes, 4096)) epochs.add(plane.epoch)
  for (const d of detections) epochs.add(d.epoch)
  epochs.delete(undefined)
  epochs.delete(null)
  const shifts = record(meta.qualitySummary)?.frameShifts
  const mixed =
    epochs.size > 1 ||
    [...epochs].some((e) => !Number.isSafeInteger(e) || Number(e) < 0) ||
    !!record(meta.frameEpochs)?.mixedEpochs
  const metres = metric(meta, plan)
  // Use the reviewed-export parser for units, axes, coordinate bounds and
  // plan limits. Never pass through arbitrary stored plan or detection fields.
  let floor: ReturnType<typeof projectScan> | undefined
  if (metres && plan && (!Array.isArray(plan.objects) || plan.objects.length <= 4096)) {
    try {
      floor = projectScan('A', { scaleKind: 'metric' }, plan, [], [])
    } catch {
      /* No valid plan. A label remains useful on its own. */
    }
  }
  const unaligned = mixed || (shifts != null && shifts !== 0) || !metres || (!!plan && !floor)
  const inPlan = rows(plan?.objects, 4096)
  const byId = new Map<string, Fields | null>()
  for (const item of inPlan) {
    if (typeof item.objectId === 'string' && item.objectId)
      byId.set(item.objectId, byId.has(item.objectId) ? null : item)
  }
  const objects = selected.map((d, i): AccountObservation => {
    const tag: AccountObservation = { id: 'T' + (i + 1), label: kind(d.label)! }
    if (typeof d.confidence === 'number' && d.confidence >= 0 && d.confidence <= 1) tag.confidence = d.confidence
    if (unaligned || (d.positionFrame != null && d.positionFrame !== 'scan')) return tag
    const p = record(d.worldPos)
    if (!p || ![p.x, p.y, p.z].every((x) => typeof x === 'number' && Math.abs(x) <= 10_000)) return tag
    const { x, y, z } = p as { x: number; y: number; z: number }
    if (typeof d.objectId === 'string' && duplicate.has(d.objectId)) return tag
    if (floor && inPlan.length) {
      const h = typeof d.objectId === 'string' && byId.get(d.objectId)
      if (
        !h ||
        h.label !== d.label ||
        Math.abs(Number(h.u) - x) > 0.001 ||
        Math.abs(Number(h.v) + z) > 0.001 ||
        (h.z != null && Math.abs(Number(h.z) - y) > 0.001)
      )
        return tag
    }
    const round = (n: number) => Math.round(n * 1000) / 1000
    tag.u = round(x)
    tag.v = round(-z)
    tag.up = round(y)
    if (floor && typeof plan?.floorZ === 'number') tag.aboveFloorM = round(y - plan.floorZ)
    const patch = floor && floorProjection(x, -z, floor.outlines)
    if (patch) {
      tag.insideMappedFloor = patch.inside
      tag.floorPatchOffsetM = patch.edgeOffsetM
    }
    return tag
  })
  // An interruption with explicitly single-epoch saved geometry still hides raw
  // positions. Reviewed points independently verify that epoch against every plane.
  const reviewEpoch =
    !mixed && record(meta.frameEpochs)?.mixedEpochs === false ? record(meta.frameEpochs)?.floorEpoch : undefined
  return { types: [...types].sort(), objects, unaligned, floor, selected, reviewEpoch }
}

async function jpeg(file: string) {
  const input = await read(file, 16 * 1024 * 1024)
  if (!input || input.bytes[0] !== 255 || input.bytes[1] !== 216) return null
  const { default: sharp } = await import('sharp')
  const source = sharp(input.bytes, { limitInputPixels: 32_000_000, failOn: 'warning' })
  if ((await source.metadata()).format !== 'jpeg') return null
  // Sharp drops EXIF (including GPS), embedded thumbnails and XMP by default.
  const image = await source
    .autoOrient()
    .resize(960, 960, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 76 })
    .toBuffer()
  if (image.length > 525000 || (await stamp(file)) !== input.version) return null
  return image.toString('base64')
}

type Entry = { filename: string; scan: string; glb: boolean }
const imageFile = /^kf-(\d{5})\.jpg$/
const ingests = new Set(['photo-ingest', 'video-ingest', 'station-dome'])

export function createAccountSource(options: AccountSourceOptions) {
  const { scansDir, sessionsDir = join(scansDir, 'sessions'), sub, photos = false } = options
  if (!scansDir || !sessionsDir || !sub.trim()) throw Error('Missing account source')
  const deleting = options.scanIsBeingDeleted ?? (() => false)
  const withdrawing = options.sessionIsBeingDeleted ?? (() => false)

  async function entries(): Promise<Entry[]> {
    if (!(await directory(scansDir))) return []
    const files = await readdir(scansDir, { withFileTypes: true })
    const names = new Set(files.map((e) => e.name))
    const scans: Entry[] = []
    for (const entry of files) {
      const name = entry.name
      if (!entry.isFile() || name.startsWith('.') || /[\\/\u0000-\u001f\u007f]/.test(name)) continue
      // registerSessionScan writes a session-named sidecar before (and
      // sometimes instead of) a reconstructed GLB.
      const glb = name.endsWith('.glb')
      const base = name.slice(0, -5)
      if (!glb && (!name.endsWith('.json') || !isServerSessionId(base) || names.has(base + '.glb'))) continue
      const filename = glb ? name : base + '.glb'
      if (isDerivedScanFile(filename, (f) => names.has(f)) || deleting(filename, glb)) continue
      const id = createHash('sha256')
        .update(JSON.stringify([sub, filename]))
        .digest('hex')
        .slice(0, 24)
      scans.push({ filename, scan: 'S' + id.toUpperCase(), glb })
    }
    return scans
  }

  async function openWalk(entry: Entry, reviewMode?: 'target' | 'peer') {
    const { filename, scan, glb } = entry
    const base = filename.slice(0, -4)
    const file = join(scansDir, filename)
    const sidecar = join(scansDir, base + '.json')
    const registry = glb && reviewMode ? options.reviews : undefined
    const data = await jsonFile(sidecar, 32 * 1024 * 1024, !!registry)
    if (!data || deleting(filename, glb)) return null
    const meta = data.data
    const owner = ownerFromRecord(meta)
    if (Object.hasOwn(meta, 'owner') && owner?.sub !== sub) return null
    // An account review only applies to directly owned, active GLB uploads.
    // Session-only entries can still use the normal unreviewed path below.
    const pin = owner?.sub === sub ? registry?.scans.find((p) => p.metadataSha256 === data.digest) : undefined
    if (reviewMode === 'peer' && !pin) return null
    const id = meta.sessionId
    const synthetic = typeof id === 'string' && isServerSessionId(id) && id === base
    if ((!owner || !glb) && !synthetic) return null
    const stat = glb ? await lstat(file).catch(() => null) : null
    if (glb && (!stat?.isFile() || stat.nlink !== 1)) return null

    // Never follow an arbitrary glbFilename from finalize. A photo requires
    // an independently owned session AND a two-way association. Older
    // Quest registrations and ingests can lack the sidecar's owner.
    const dir =
      typeof id === 'string' &&
      isServerSessionId(id) &&
      !withdrawing(id) &&
      (await directory(sessionsDir)) &&
      (await directory(join(sessionsDir, id)))
        ? join(sessionsDir, id)
        : null
    const session = dir ? await jsonFile(join(dir, 'session.json')) : null
    const record = session?.data
    if (record && Object.hasOwn(record, 'owner') && ownerFromRecord(record)?.sub !== sub) return null
    const registered = record?.registeredScanId === scanIdFor(filename)
    const reverse = record?.glbFilename === filename
    const ingest =
      synthetic && typeof meta.source === 'string' && ingests.has(meta.source) && record?.source === meta.source
    const linked =
      !!record &&
      record.sessionId === id &&
      ownerFromRecord(record)?.sub === sub &&
      (!record.projectId || record.projectId === meta.projectId) &&
      (record.glbFilename == null || reverse) &&
      (record.registeredScanId == null || registered) &&
      !record.followsGlbFilename &&
      (reverse || ingest)
    if ((!owner && !(linked && (ingest || (registered && reverse)))) || (!glb && !linked)) return null

    const frames: number[] = []
    if (photos && dir && linked && reviewMode !== 'peer') {
      for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const match = imageFile.exec(item.name)
        if (match && item.isFile()) frames.push(Number(match[1]))
      }
      frames.sort((a, b) => a - b)
      frames.splice(2000)
    }

    async function current() {
      if (!(await directory(scansDir)) || (await stamp(sidecar)) !== data!.version) return false
      if (stat) {
        const fresh = await lstat(file).catch(() => null)
        if (!fresh?.isFile() || fresh.ino !== stat.ino || fresh.dev !== stat.dev || fresh.ctimeMs !== stat.ctimeMs)
          return false
      }
      if (linked && dir && session && typeof id === 'string') {
        if (
          !(await directory(sessionsDir)) ||
          !(await directory(dir)) ||
          (await stamp(join(dir, 'session.json'))) !== session.version ||
          withdrawing(id)
        )
          return false
      }
      return !deleting(filename, glb)
    }
    const name = displayName(meta, sub, base)
    const uploadedAt = new Date(stat?.mtimeMs ?? data.mtime).toISOString()
    const planPath = join(scansDir, base + '.floor-plan.json')
    const plan = await jsonFile(planPath, undefined, !!pin)
    const { types, objects, floor, unaligned, selected, reviewEpoch } = project(meta, plan?.data)
    // An optional, operator-registered model belongs to this exact owner, session
    // and scan. Uploaded JSON fields never choose the model or the file path.
    const bundlePath =
      dir && linked && reverse && owner?.sub === sub && glb && options.splats && reviewMode !== 'peer'
        ? join(dir, 'mcp-cameras.json')
        : null
    const descriptor = bundlePath ? await jsonFile(bundlePath, 65536) : null
    const parsed = descriptor && cameraBundle.safeParse(descriptor.data)
    const bundle =
      parsed?.success &&
      parsed.data.sessionId === id &&
      parsed.data.binding === cameraBinding(sub, filename, parsed.data.sessionId) &&
      parsed.data.scanId === scanIdFor(filename) &&
      parsed.data.simulated === (meta.simulated === true)
        ? parsed.data
        : null
    const modelPath = bundle && dir ? join(dir, 'mcp-splat.ply') : null
    const modelStamp = modelPath ? await stamp(modelPath) : null
    async function modelCurrent() {
      return !!(
        bundle &&
        bundlePath &&
        descriptor &&
        modelStamp &&
        modelPath &&
        (await current()) &&
        (await stamp(bundlePath)) === descriptor.version &&
        (await stamp(modelPath)) === modelStamp
      )
    }
    const summary: AccountScanSummary = {
      ...(modelStamp ? { hasSplatViews: true as const } : {}),
      scan,
      ...(name ? { name } : {}),
      uploadedAt,
      types,
      hasPlan: !!floor,
      partial: true,
      frames,
    }
    const walk: AccountWalk = {
      ...summary,
      objects,
      unaligned,
      areaM2: floor?.areaM2 ?? null,
      ceilingHeightM: floor?.ceilingHeightM ?? null,
      outlines: floor?.outlines ?? [],
      walls: floor?.walls ?? [],
      openings: floor?.openings ?? [],
      missingCoverage: floor?.missingCoverage ?? [],
      possibleMultipleLevels: floor?.possibleMultipleLevels ?? false,
    }
    let pinned: PinnedWalk | undefined
    if (
      pin &&
      plan &&
      floor &&
      pin.planSha256 === plan.digest &&
      (pin.review.reference !== pin.scan || !unaligned || reviewEpoch === pin.review.referenceEpoch)
    ) {
      const tags: PinnedWalk['tags'] = new Map()
      selected.forEach((item, index) => {
        if (typeof item.objectId === 'string') tags.set(item.objectId, objects[index]!)
      })
      pinned = { alias: scan, pin, metadata: meta, plan: plan.data, tags }
    }
    async function reviewCurrent() {
      return (
        !!pinned &&
        !!plan &&
        (await stamp(planPath)) === plan.version &&
        !(typeof id === 'string' && withdrawing(id)) &&
        (await current())
      )
    }
    return {
      summary,
      walk,
      dir: linked ? dir : null,
      current,
      pinned,
      reviewCurrent,
      bundle,
      modelPath,
      modelStamp,
      modelCurrent,
    }
  }

  async function find(scan: string, includeReview = false) {
    if (typeof scan !== 'string' || !/^S[A-F0-9]{24}$/.test(scan)) return null
    const matches = (await entries()).filter((entry) => entry.scan === scan)
    return matches.length === 1 ? openWalk(matches[0]!, includeReview ? 'target' : undefined) : null
  }

  async function list(offset = 0, limit = 25, label?: string) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50)
      throw Error('Invalid scan page')
    const entriesNow = await entries()
    const all: AccountScanSummary[] = []
    const pins: NonNullable<Awaited<ReturnType<typeof openWalk>>>[] = []
    // Bound open handles and decoded sidecars, without caching account state.
    for (let i = 0; i < entriesNow.length; i += 4) {
      const batch = await Promise.all(entriesNow.slice(i, i + 4).map((entry) => openWalk(entry, 'target')))
      for (const result of batch) {
        if (!result || !(await result.current())) continue
        // Resolve the pair before filtering/paging. A third match makes it ambiguous.
        if (result.pinned && pins.length < 3) pins.push(result)
        if (!label || result.summary.types.includes(label)) all.push(result.summary)
      }
    }
    const [a, b] = pins
    if (pins.length === 2 && a?.pinned && b?.pinned) {
      try {
        const left = projectAccountReviews(a.pinned, b.pinned)
        const right = projectAccountReviews(b.pinned, a.pinned)
        if (left && right && (await a.reviewCurrent()) && (await b.reviewCurrent())) {
          a.summary.reviewedTypes = [...new Set(left.landmarks.map((p) => p.label))]
          b.summary.reviewedTypes = [...new Set(right.landmarks.map((p) => p.label))]
        }
      } catch {
        // A bad review cannot remove an otherwise readable walk.
      }
    }
    all.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.scan.localeCompare(b.scan))
    const scans = all.slice(offset, offset + limit)
    const next = offset + scans.length
    return {
      scans,
      offset,
      total: all.length,
      withFloorPlan: all.filter((s) => s.hasPlan).length,
      nextOffset: next < all.length ? next : null,
    }
  }
  async function reviewPair(target: NonNullable<Awaited<ReturnType<typeof openWalk>>>) {
    if (!target.pinned) return
    const others = (await entries()).filter((e) => e.glb && e.scan !== target.walk.scan)
    let other: Awaited<ReturnType<typeof openWalk>> = null
    // Detect duplicate copies of either pin, not just the first possible peer.
    for (let i = 0; i < others.length; i += 4) {
      const batch = await Promise.all(others.slice(i, i + 4).map((e) => openWalk(e, 'peer')))
      for (const match of batch) {
        if (!match?.pinned) continue
        if (other || match.pinned.pin.scan === target.pinned.pin.scan) return
        other = match
      }
    }
    if (!other?.pinned) return
    const reviewed = projectAccountReviews(target.pinned, other.pinned, options.reviews?.matches)
    if ((await target.reviewCurrent()) && (await other.reviewCurrent())) return reviewed
  }
  async function get(scan: string, includeReview = false) {
    const result = await find(scan, includeReview)
    if (!result) return null
    // A missing or stale pair must never hide an otherwise readable walk.
    const reviewed = result.pinned ? await reviewPair(result).catch(() => undefined) : undefined
    if (!(await result.current())) return null
    return reviewed ? { ...result.walk, reviewed } : result.walk
  }
  async function photo(scan: string, frame: number) {
    if (!photos || !Number.isInteger(frame) || frame < 0 || frame > 99999) return null
    const result = await find(scan)
    if (!result?.dir || !result.summary.frames.includes(frame) || !(await result.current())) return null
    const file = join(result.dir, 'kf-' + String(frame).padStart(5, '0') + '.jpg')
    const data = await jpeg(file).catch(() => null)
    return data && (await result.current()) ? data : null
  }
  async function cameras(scan: string) {
    if (!options.splats) return null
    const result = await find(scan)
    if (!result?.bundle || !(await result.modelCurrent())) return null
    return {
      simulated: result.bundle.simulated,
      cameras: result.bundle.cameras.map(({ frame, description }) => ({ frame, description })),
    }
  }
  async function render(scan: string, view: Lens) {
    if (!options.splats || !lens.safeParse(view).success) return null
    const result = await find(scan)
    if (!result?.bundle || !result.modelPath || !result.bundle.cameras.some((c) => c.frame === view.frame)) return null
    const { modelPath, bundle } = result
    return withRenderSlot(async () => {
      if (!(await result.modelCurrent())) return null
      const file = await read(modelPath, 128 * 1024 * 1024).catch(() => null)
      if (
        !file ||
        file.version !== result.modelStamp ||
        createHash('sha256').update(file.bytes).digest('hex') !== bundle.sha256
      )
        return null
      const image = await snapshot({ bytes: file.bytes, bundle, view })
      return image && (await result.modelCurrent()) ? { ...image, simulated: bundle.simulated } : null
    })
  }
  return { list, get, photo, cameras, render }
}
