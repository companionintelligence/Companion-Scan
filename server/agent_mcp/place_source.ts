/**
 * The agent MCP server's reads (./mcp_server.ts `PlaceSource`), from the same files the editor's routes serve:
 * world files, each scan's upload sidecar and floor plan, and its session's keyframes. One source is built per
 * request with the caller's `canRead`, so a Place the caller's tokens do not open is never read at all.
 *
 * main.ts supplies the directories and its own world and session lookups, so this module repeats none of its rules
 * (ADR 0001) and tests/unit/server/agent_mcp_place_source.test.ts runs it on a temporary directory. A scan or a session
 * whose deletion has been asked for is left out as the routes leave it out (`beingDeleted`).
 */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { sessionFrameTags } from '../quest_frame_tags.ts'
import { KEYFRAME_FILE_RE } from '../wp-a-keyframes.ts'
import { retainedFrameTags } from '../../src/shared/quest-frame-tags.ts'
import sharp from 'sharp'
import { frameIdOf } from '../../src/world/frame-generations.ts'
import { aboutScanName } from '../../src/world/scan-name.ts'
import type { ScaleKind } from '../../src/world/scale-mode.ts'
import type { FloorPlanFile, FloorPlanUnits, PlaceArea, Project, ScanManifest, WorldProject } from '../../src/world/types.ts'
import { redactForAssist } from '../assist/assist_redaction.ts'
import { calibrationScaleFromMeta } from '../calibration_fields.ts'
import { floorPlanScaleKind, isUncalibratedScan, scaleKindOfScan, scenePlanSource, summarizePlan } from '../floor_plan.ts'
import { readScanTags } from '../scan_tags.ts'
import { readKeyframes } from '../splat/splat_train_dataset.ts'
import { withDerivedAreas, withTextNames } from '../wp-a-projects.ts'
import { scanTakesPartInThingMatching } from '../thing_match.ts'
import { belongsToWorldProject, scanProjectId } from '../world/world_membership.ts'
import { findGrant } from '../world/agent_grants.ts'
import { photoSessionMatches } from '../photo_session.ts'
import { receiptReader } from './capture_diagnostics.ts'
import { readPhotoCandidates } from './spatial_candidates.ts'
import { oneLine } from './answer_contract.ts'
import { brightenFrame, type ColorSwatch, dominantColors, type FloorOutlines, scanLabel, scansNamed, type ScanInput } from './place_facts.ts'
import type { ModelLink, PlacePhoto, PlaceSource, StoredModel } from './mcp_server.ts'

export interface FilePlaceSourceDeps {
  worldsDir: string
  scansDir: string
  /** main.ts's world lookup (it also finds the default world before its file is written). */
  findWorld(slug: string): Promise<WorldProject | null>
  /** Whether this request's caller may read `world`. */
  canRead(world: WorldProject): Promise<boolean>
  /** When the key that opens `world` for this caller expires: null for one that does not. None given: null. */
  keyExpiresAt?(world: WorldProject): string | null
  /** The directory of a capture session, when the id is well formed and the directory exists. */
  sessionDir(id: string | null | undefined): Promise<string | null>
  /** The Places registry as it lies (its addresses are cut from every answer), or null when there is none yet. Throws when it cannot be read. */
  readPlaces(): Promise<Project[] | null>
  /** The keys this request presented: cut from every answer wherever they appear. */
  presentedTokens: readonly string[]
  /**
   * What of a scan is being deleted (C-01, server/scan_deletion.ts, server/session_deletion.ts), also while the deletion
   * waits for a job to stop: `scan` when the scan is, and then nothing of it is read or named, the world's export included;
   * `frames` when only the camera frames of its session are, and then the scan is described without them; null when
   * neither. None given: nothing is.
   */
  beingDeleted?(scan: { filename: string; sessionId?: string | null }): 'scan' | 'frames' | null
}

/** The two address strings a geo pose may hold (as the scan assist reads collect them). */
function poseAddresses(pose: unknown): unknown[] {
  if (!pose || typeof pose !== 'object') return []
  const p = pose as { address?: unknown; displayAddress?: unknown }
  return [p.address, p.displayAddress]
}

/** Frames sampled for a palette: enough to see every wall of a walk, few enough to answer in well under a second. */
const PALETTE_FRAMES = 16
const PALETTE_SIDE_PX = 48
/** Longest side of a photo handed to an agent. */
const PHOTO_MAX_PX = 1024

const UNITS: ReadonlySet<string> = new Set<FloorPlanUnits>(['m', 'm-estimated', 'session', 'cloud'])

/**
 * A plan's rooms as floor outlines in the scan's frame: plan (u, v) is the scan's (x, −z) (FloorPlanFile). Undefined for
 * a plan drawn in another frame, or with no outline to read.
 */
function roomOutlines(plan: Partial<FloorPlanFile>): FloorOutlines | undefined {
  if (plan.frame !== 'scan' || plan.upAxis !== 'y' || !Array.isArray(plan.rooms)) return undefined
  const outlines: Array<Array<[number, number]>> = []
  for (const room of plan.rooms) {
    const points = Array.isArray(room?.polygon) ? room.polygon : []
    if (points.length < 3 || !points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return undefined
    outlines.push(points.map(([u, v]): [number, number] => [u, -v]))
  }
  return outlines.length > 0 ? outlines : undefined
}

/** Keep the units with each area. An uncalibrated plan cannot supply square metres. */
function floorPlanOf(text: string | null): ScanInput['floorPlan'] {
  if (!text) return null
  try {
    const summary = summarizePlan(text)
    if (summary?.areaM2 === undefined) return null
    const plan = JSON.parse(text) as Partial<FloorPlanFile>
    const outlines = roomOutlines(plan)
    return {
      areaM2: summary.areaM2,
      roomCount: summary.roomCount,
      ...(summary.disclaimer ? { disclaimer: summary.disclaimer } : {}),
      ...(typeof plan.units === 'string' && UNITS.has(plan.units) ? { units: plan.units } : {}),
      ...(outlines ? { outlines, plan } : {}),
    }
  } catch { return null }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/** A Place's Areas from the registry as it lies, its names read as text, as loadProjects (server/main.ts) serves them. */
function areasIn(registered: readonly Project[], projectId: string): PlaceArea[] {
  const project = registered.find((place) => place?.projectId === projectId)
  return project ? withDerivedAreas(withTextNames(project)).areas ?? [] : []
}

function baseOf(filename: string): string {
  return filename.replace(/\.glb$/i, '')
}

// Floor plans and pose logs change independently of the scan sidecar, even if
// all original image filenames survive. Keep only a digest for revalidation.
async function snapshot(file: string | null) {
  const text = file ? await fs.readFile(file, 'utf8').catch(() => null) : null
  return { text, revision: text === null ? null : createHash('sha256').update(text).digest('hex') }
}

/** Keyframe files of a session, in frame order. */
async function keyframeFiles(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && KEYFRAME_FILE_RE.test(entry.name)).map(entry => entry.name).sort()
  } catch {
    return []
  }
}

// Match the capture session limit and the original kf-00000.jpg index. A gap after
// frame retention must never attach an older box to the next photo's ordinal.
async function retainedTags(dir: string | null, meta: Record<string, unknown>, scan: ScanManifest, files: string[]) {
  const fromScan = retainedFrameTags(meta, scan.sessionId, files)
  if (!dir || !fromScan.length) return []
  // GET /sessions/:id powers the viewer. A stale sidecar must not cite a different box there.
  const record = await readJson(path.join(dir, 'session.json')) as Record<string, unknown> | null
  if (!record || record['sessionId'] !== scan.sessionId) return []
  const visible = new Map((await sessionFrameTags(dir, record, 2000)).map(frame => [frame.index, JSON.stringify(frame)]))
  return fromScan.filter(frame => visible.get(frame.index) === JSON.stringify(frame))
}

/** Where the camera stood, frame by frame, from the session's keyframe log (`keyframes.jsonl`, each a pose). */
function cameraPathOf(text: string | null, files: string[], meta: Record<string, unknown>): Pick<ScanInput, 'cameraPath' | 'minimumCameraY' | 'receipts'> {
  if (!text) return { cameraPath: [] }
  const receipts = receiptReader(files, meta)
  let minimumCameraY = Infinity
  const out: Array<{ x: number; z: number }> = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (!row || typeof row !== 'object') continue
      receipts.add(row)
      const p = row.pose?.position
      if (p && typeof p.x === 'number' && typeof p.z === 'number' && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        out.push({ x: p.x, z: p.z })
        if (typeof p.y === 'number' && Number.isFinite(p.y)) minimumCameraY = Math.min(minimumCameraY, p.y)
      }
    } catch { /* one bad line */ }
  }
  return { cameraPath: out, receipts: receipts.summary(), ...(Number.isFinite(minimumCameraY) ? { minimumCameraY } : {}) }
}

export function createFilePlaceSource(deps: FilePlaceSourceDeps): PlaceSource {
  let placesCache: Promise<WorldProject[]> | null = null
  const worldFiles = new WeakMap<WorldProject, string>()
  // Ask narrows a copy of the world for loading, then checks the original. Bind
  // both to the same request-local identity without ever broadening the scan list.
  const registrations = new Map<string, string>()
  const placeKey = (world: WorldProject) => JSON.stringify([world.worldId, world.shareSlug, world.projectId])
  const retainedFiles = new WeakMap<ScanInput, { files: string[]; floor: string | null; poses: string | null }>()
  const scansCache = new Map<string, Promise<ScanInput[]>>()
  const readFloor = (base: string) => snapshot(path.join(deps.scansDir, `${base}.floor-plan.json`))
  const readPoses = (dir: string | null) => snapshot(dir ? path.join(dir, 'keyframes.jsonl') : null)

  /**
   * What one unit of a scan's session is worth: as the floor plan job resolves it (its calibration's, or for a scan with
   * none the one its keyframes were posed in), and a metre where the runtime's own planes stand, which that job also
   * draws in metres. Undefined when nothing says.
   */
  async function scaleKindFor(scan: ScanManifest, sidecar: Record<string, unknown> | null, session: string | null): Promise<ScaleKind | undefined> {
    const fields = sidecar ?? {}
    const kind = floorPlanScaleKind(
      { scaleKind: scaleKindOfScan(scan) ?? scaleKindOfScan(calibrationScaleFromMeta(fields)), uncalibrated: sidecar !== null && isUncalibratedScan(sidecar) },
      session ? await readKeyframes(session) : [],
    )
    return kind ?? (scenePlanSource(fields) ? 'metric' : undefined)
  }

  async function readablePlaces(): Promise<WorldProject[]> {
    const worlds: WorldProject[] = []
    try {
      for (const entry of await fs.readdir(deps.worldsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const world = await readJson(path.join(deps.worldsDir, entry.name)) as WorldProject | null
        if (world && typeof world.shareSlug === 'string' && Array.isArray(world.scans)) {
          worldFiles.set(world, path.join(deps.worldsDir, entry.name))
          worlds.push(world)
        }
      }
    } catch { /* no worlds directory yet */ }
    if (worlds.length === 0) {
      const fallback = await deps.findWorld('default')
      if (fallback) worlds.push(fallback)
    }
    const readable: WorldProject[] = []
    for (const world of worlds) if (await deps.canRead(world)) readable.push(world)
    return readable.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  }

  async function evidenceDir(scan: ScanManifest, fields: Record<string, unknown>): Promise<string | null> {
    if (fields['sessionId'] && fields['sessionId'] !== scan.sessionId) return null
    const dir = await deps.sessionDir(scan.sessionId)
    if (dir && fields['source'] === 'quest-passthrough' && !await photoSessionMatches(dir, scan, fields)) return null
    return dir
  }

  // A world file can lag the Place registry, even for a Place never registered onto a map.
  // Capture just the generation and version numbers. Never copy a Place's reference photos.
  function registration(projectId: string, projects: readonly Project[]) {
    const matches = projects.filter(project => project?.projectId === projectId)
    if (matches.length !== 1) return null
    const place = matches[0]!
    return { frame: frameIdOf(place.spatialFrame), revision: place.spatialFrameRevision ?? 0,
      anchor: place.georeference?.anchorRef, version: place.georefVersion ?? 0 }
  }

  async function scanInputs(world: WorldProject): Promise<ScanInput[]> {
    const inputs: ScanInput[] = []
    const current = world.projectId ? registration(world.projectId, await places()) : null
    // A scan with no name of its own is named after its room in every answer (scanLabel).
    const areas = world.projectId ? areasIn(await places(), world.projectId) : []
    registrations.set(placeKey(world), JSON.stringify(current))
    for (const scan of world.scans) {
      if (typeof scan?.filename !== 'string' || /[\\/]/.test(scan.filename) || scan.filename.startsWith('.')) continue
      const deleting = deps.beingDeleted?.(scan) ?? null
      if (deleting === 'scan') continue
      const base = baseOf(scan.filename)
      const meta = await readJson(path.join(deps.scansDir, `${base}.json`))
      // A Place's world answers only for scans still filed under that Place, and a world that is no Place's (the default
      // world) only for scans filed under none. A world's file can list others: a scan moved to another Place stays in
      // the old world's file until something refreshes it, and the refresh keeps every scan a world with no Place lists
      // (`belongsToWorldProject` given the listing), which is how a default world an older build made while every scan
      // was filed still holds them. Without the listing, the rule is the scan's own filing alone.
      const fields = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : {}
      if (!belongsToWorldProject(world.projectId ?? null, scanProjectId(fields))) continue
      const floor = await readFloor(base)
      const session = deleting === 'frames' ? null : await evidenceDir(scan, fields)
      const sidecar = meta && typeof meta === 'object' && !Array.isArray(meta) ? fields : null
      const poses = await readPoses(session)
      const scaleKind = await scaleKindFor(scan, sidecar, session)
      const files = session ? await keyframeFiles(session) : []
      const photoTags = await retainedTags(session, fields, scan, files)
      const input: ScanInput = {
        scan,
        ...(world.projectId && (!current || current.version !== (world.georefVersion ?? 0) ||
          current.anchor !== world.georeference?.anchorRef || (current.frame && current.frame !== scan.calibrationFrameId))
          ? { registrationStale: true } : {}),
        meta: fields,
        floorPlan: floorPlanOf(floor.text),
        ...cameraPathOf(poses.text, files, fields),
        frameCount: files.length,
        ...(photoTags.length ? { photoTags } : {}),
        ...(session && photoTags.length >= 3 ? { loadPhotoCandidates: () => readPhotoCandidates(session, scan, fields) } : {}),
        ...(scaleKind ? { scaleKind } : {}),
        nameAbout: aboutScanName(scan, world.editPatches, areas),
      }
      retainedFiles.set(input, { files, floor: floor.revision, poses: poses.revision })
      inputs.push(input)
    }
    return inputs
  }

  function scanInputsCached(world: WorldProject): Promise<ScanInput[]> {
    let cached = scansCache.get(placeKey(world))
    if (!cached) {
      cached = scanInputs(world)
      scansCache.set(placeKey(world), cached)
    }
    return cached
  }

  let registry: Promise<Project[]> | null = null
  /** The Places registry; a failure is kept, so every answer of this request is refused alike. */
  function places(): Promise<Project[]> {
    registry ??= deps.readPlaces().then((list) => list ?? [])
    return registry
  }

  /** The GLB each of this Place's scans is drawn from: the optimized copy when there is one, as the world export reads it. */
  async function scanModels(world: WorldProject): Promise<StoredModel[]> {
    const models: StoredModel[] = []
    for (const { scan } of await scanInputsCached(world)) {
      const manifest = await readJson(path.join(deps.scansDir, `${baseOf(scan.filename)}.manifest.json`)) as { artifacts?: { optimized?: { filename?: unknown } } } | null
      const optimized = manifest?.artifacts?.optimized?.filename
      // A sidecar may refer only to this scan's own optimized copy.
      const names = optimized === `${baseOf(scan.filename)}.opt.glb` ? [optimized, scan.filename] : [scan.filename]
      for (const name of names) {
        const file = path.join(deps.scansDir, name)
        try {
          const stat = await fs.stat(file)
          models.push({
            scan, bytes: stat.size, read: () => fs.readFile(file),
            async tags() {
              if (deps.beingDeleted?.(scan)) return undefined
              const session = await deps.sessionDir(scan.sessionId)
              return readScanTags(path.join(deps.scansDir, baseOf(scan.filename)), scan, session).catch(() => undefined)
            },
          })
          break
        } catch { /* a session-backed scan with no GLB */ }
      }
    }
    return models
  }

  // A legacy viewer link may still open this Place after its spatial grant is revoked.
  const hasSpatialGrant = (world: WorldProject) =>
    Array.isArray(world.members) && findGrant(world, deps.presentedTokens)?.agentScope === 'spatial'

  // Re-read the original world file without refreshing or rewriting the world.
  // Do this last to catch grant revocation and edits during image or geometry work.
  async function observationsCurrent(world: WorldProject, inputs: readonly ScanInput[], requireSpatialGrant = false) {
    for (const input of inputs) {
      const { scan } = input
      const original = retainedFiles.get(input)
      if (!original) return false
      const base = baseOf(scan.filename)
      const meta = await readJson(path.join(deps.scansDir, `${base}.json`)) as Record<string,unknown> | null
      if (JSON.stringify(meta ?? {}) !== JSON.stringify(input.meta)) return false
      if (!belongsToWorldProject(world.projectId ?? null, scanProjectId(meta ?? {}))) return false
      if ((await readFloor(base)).revision !== original.floor) return false
      const dir = deps.beingDeleted?.(scan) === 'frames' ? null : await evidenceDir(scan, meta ?? {})
      if ((await readPoses(dir)).revision !== original.poses) return false
      const files = dir ? await keyframeFiles(dir) : []
      if (JSON.stringify(files) !== JSON.stringify(original.files)) return false
      if (JSON.stringify(await retainedTags(dir, meta ?? {}, scan, files)) !== JSON.stringify(input.photoTags ?? [])) return false
    }
    if (world.projectId) {
      const registry = await deps.readPlaces().catch(() => undefined)
      if (registry === undefined || registrations.get(placeKey(world)) !== JSON.stringify(registration(world.projectId, registry ?? []))) return false
    }
    const file = worldFiles.get(world)
    const fresh = file ? await readJson(file) as WorldProject | null : await deps.findWorld(world.shareSlug)
    if (!fresh || fresh.worldId !== world.worldId || fresh.shareSlug !== world.shareSlug || fresh.projectId !== world.projectId ||
      fresh.georefVersion !== world.georefVersion || fresh.georeference?.anchorRef !== world.georeference?.anchorRef ||
      !Array.isArray(fresh.scans) || JSON.stringify(fresh.editPatches) !== JSON.stringify(world.editPatches) ||
      JSON.stringify(fresh.sceneGraph) !== JSON.stringify(world.sceneGraph) ||
      JSON.stringify(fresh.things) !== JSON.stringify(world.things) ||
      JSON.stringify(fresh.thingObservations) !== JSON.stringify(world.thingObservations) || !await deps.canRead(fresh)) return false
    if (requireSpatialGrant && !hasSpatialGrant(fresh)) return false
    const byId = new Map(fresh.scans.map(scan => [scan.scanId, scan]))
    return inputs.every(({ scan, frameCount, cameraPath }) => {
      const deleting = deps.beingDeleted?.(scan)
      if (deleting === 'scan' || (deleting === 'frames' && (frameCount || cameraPath?.length))) return false
      return JSON.stringify(byId.get(scan.scanId)) === JSON.stringify(scan)
    })
  }

  /** The named scan, else the newest with readable keyframes. */
  async function framesFor(world: WorldProject, scanId?: string) {
    const own = await scanInputsCached(world)
    const candidates = scanId
      ? scansNamed(own, scanId)
      : [...own].sort((a, b) => (b.scan.capturedAt ?? '').localeCompare(a.scan.capturedAt ?? ''))
    for (const input of candidates) {
      const {scan, meta} = input
      if (deps.beingDeleted?.(scan)) continue
      const files = retainedFiles.get(input)?.files
      if (!files?.length) continue
      const dir = await evidenceDir(scan, meta)
      if (dir) return { input, scanId: scan.scanId, name: scanLabel(input), dir, files }
    }
    return null
  }

  return {
    places() {
      placesCache ??= readablePlaces()
      return placesCache
    },

    keyExpiresAt(world) {
      return deps.keyExpiresAt?.(world) ?? null
    },

    async areas(world): Promise<PlaceArea[]> {
      if (!world.projectId) return []
      let registered: Project[]
      try {
        registered = await places()
      } catch {
        // The answer is refused anyway: redaction needs the same registry.
        return []
      }
      return areasIn(registered, world.projectId)
    },

    scans(world) {
      return scanInputsCached(world)
    },

    observationsCurrent,
    hasSpatialGrant,

    async palette(world, scanId) {
      const frames = await framesFor(world, scanId)
      if (!frames) return null
      const step = Math.max(1, frames.files.length / PALETTE_FRAMES)
      const picked: string[] = []
      for (let i = 0; i < frames.files.length && picked.length < PALETTE_FRAMES; i += step) picked.push(frames.files[Math.floor(i)]!)
      const all: number[] = [], upper: number[] = [], lower: number[] = []
      let sampled = 0
      const side = PALETTE_SIDE_PX
      for (const file of picked) {
        let rgb: Uint8Array
        try {
          rgb = brightenFrame(new Uint8Array(await sharp(path.join(frames.dir, file)).resize(side, side, { fit: 'fill' }).removeAlpha().raw().toBuffer()))
        } catch {
          continue // an unreadable frame
        }
        sampled += 1
        for (let y = 0; y < side; y++) {
          // A headset or phone held upright: the top of the frame is mostly wall and ceiling, the bottom floor and furniture.
          const band = y < side * 0.4 ? upper : y >= side * 0.6 ? lower : null
          for (let x = 0; x < side; x++) {
            const i = (y * side + x) * 3
            all.push(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!)
            band?.push(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!)
          }
        }
      }
      if (sampled === 0 || !await observationsCurrent(world, [frames.input])) return null
      const swatches: ColorSwatch[] = dominantColors(new Uint8Array(all), 6)
      return {
        swatches,
        upper: dominantColors(new Uint8Array(upper), 5),
        lower: dominantColors(new Uint8Array(lower), 5),
        frames: sampled,
        scanId: frames.scanId,
      }
    },

    async photo(world, scanId, frame): Promise<PlacePhoto | null> {
      const frames = await framesFor(world, scanId)
      if (!frames) return null
      // By its place among the frames kept, as describe_place counts them: a purge can leave gaps in the file numbers.
      const index = frame ?? Math.floor(frames.files.length / 2)
      const file = frames.files[index]
      if (!file) return null
      const jpeg = await sharp(path.join(frames.dir, file))
        .resize(PHOTO_MAX_PX, PHOTO_MAX_PX, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer()
      if (!await observationsCurrent(world, [frames.input])) return null
      return {
        mimeType: 'image/jpeg',
        base64: jpeg.toString('base64'),
        caption: `Frame ${index} (of 0 to ${frames.files.length - 1}) from scan "${frames.name}" (${frames.scanId}).`,
        scanId: frames.scanId,
        frame: index,
        frames: frames.files.length,
      }
    },

    async redact<T>(value: T, worlds: readonly WorldProject[]): Promise<T> {
      const registered = await places()
      const secrets: string[] = [...deps.presentedTokens]
      const addresses: unknown[] = registered.flatMap((place) => [place?.address, ...poseAddresses(place?.geoPose)])
      for (const world of worlds) {
        for (const member of world.members ?? []) if (typeof member.token === 'string') secrets.push(member.token)
        addresses.push(...poseAddresses(world.originGeoPose))
        for (const input of await scanInputsCached(world)) addresses.push(input.meta['geoAddress'], ...poseAddresses(input.scan.geoPose))
      }
      return redactForAssist(value, secrets, [...new Set(addresses.filter((a): a is string => typeof a === 'string'))])
    },

    scanModels,

    async modelLinks(world): Promise<ModelLink[]> {
      // Files of the agent's own, written from an allowlist when they are fetched (./model_export.ts): the stored ones
      // hold where a scan was taken, values, descriptions and crops.
      const base = `/api/mcp/models/${encodeURIComponent(world.shareSlug)}`
      const models = await scanModels(world)
      const inputs = new Map((await scanInputsCached(world)).map((input) => [input.scan.scanId, input]))
      const links: ModelLink[] = models.map(({ scan }) => ({ label: scanLabel(inputs.get(scan.scanId) ?? { scan }), path: `${base}/scans/${encodeURIComponent(scan.filename)}`, format: 'scan-glb' }))
      if (models.some(({ scan }) => scanTakesPartInThingMatching(scan))) links.unshift({ label: `${oneLine(world.name)} (whole Place)`, path: `${base}/place.glb`, format: 'world-glb' })
      return links
    },
  }
}
