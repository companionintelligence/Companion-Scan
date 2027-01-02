/** Read-only checks of a retained metric walk. No supplied paths, network fetches or CAD edits. */
import { createHash } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Node as GLNode } from '@gltf-transform/core'
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Points, Vector3 } from 'three'
import { z } from 'zod'
import { fitSource, type FitRole, type FitScan } from '../../src/viewer/fit-source.ts'
import { evaluateFit, type FitStats } from '../../src/shared/surface-fit.ts'
import { registrationAccuracyM, combinedErrorM } from '../../src/shared/displacement.ts'
import { LIDAR_NODE_TYPE } from '../../src/shared/lidar-glb.ts'
import { readScanGlb } from '../world_export.ts'
import { createIngestSlots } from '../ingest_slots.ts'
import { comparable } from './nearby_memory.ts'
import { scanUnits, type ScanInput } from './place_facts.ts'
import { figure, figureSchema, positionFigureSchema, round } from './answer_contract.ts'
import type { PlaceSource, SpatialToolHelpers, StoredModel } from './mcp_server.ts'

const slots = createIngestSlots(1)
const byteLimit = 32 * 1024 * 1024
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// Feed the editor's sampler only attributes required for distances. Ignore all
// textures, paths, tag proxies, unreferenced meshes and unrecognised primitives.
async function geometry(input: ScanInput, file: StoredModel, role: FitRole) {
  if (!(file.bytes > 0 && file.bytes <= byteLimit)) return
  const bytes = await file.read()
  if (bytes.byteLength !== file.bytes) return
  const doc = await readScanGlb(bytes)
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]
  if (!scene) return
  const root = new Group()
  root.userData = scene.getExtras()
  const manifest = { ...input.scan, scaleKind: input.scan.scaleKind ?? input.scaleKind }
  const scan: FitScan = { root, manifest, layerNodes: new Map(), points: [] }
  let primitives = 0
  scene.traverse(node => {
    const mesh = node.getMesh()
    if (!mesh) return
    let data: Record<string, unknown> | undefined
    for (let ancestor: GLNode | null = node; ancestor; ancestor = ancestor.getParentNode()) {
      const extras = ancestor.getExtras()
      if (extras.label || extras.objectId || extras.type === 'detections') return
      if (!data && (extras.type || extras.source === 'registered depth')) data = extras
    }
    if (!data) return
    const layer = data.type === 'xr_plane' ? 'floor' : data.type === 'xr_mesh' ? 'mesh' :
      data.type === LIDAR_NODE_TYPE ? 'depth' :
      data.type === 'slam_feature_points' || (!data.type && data.source === 'registered depth') ? 'points' : undefined
    if (!layer) return
    for (const primitive of mesh.listPrimitives()) {
      if (++primitives > 2048) throw new Error('Too many primitives')
      const cloud = layer === 'depth' || layer === 'points'
      if (primitive.getMode() !== (cloud ? 0 : 4)) continue
      const g = new BufferGeometry()
      for (const key of ['POSITION', '_CONFIDENCE', '_FRAME_EPOCH']) {
        const a = primitive.getAttribute(key)
        const array = a?.getArray()
        if (!array || !a) continue
        if (!(array instanceof Float32Array || array instanceof Uint16Array || array instanceof Uint8Array ||
          array instanceof Int16Array || array instanceof Int8Array)) throw new Error('Invalid stored geometry')
        if (a.getElementSize() !== (key === 'POSITION' ? 3 : 1)) throw new Error('Invalid attributes')
        g.setAttribute(key.toLowerCase(), new BufferAttribute(array, a.getElementSize(), a.getNormalized()))
      }
      const index = primitive.getIndices()?.getArray()
      if (index && !(index instanceof Uint8Array || index instanceof Uint16Array || index instanceof Uint32Array))
        throw new Error('Invalid indices')
      if (index) g.setIndex(new BufferAttribute(index, 1))
      const object = cloud ? new Points(g) : new Mesh(g)
      object.userData = data
      object.matrixAutoUpdate = false
      object.matrix.fromArray(node.getWorldMatrix())
      root.add(object)
      if (!scan.layerNodes.has(layer)) scan.layerNodes.set(layer, new Set())
      scan.layerNodes.get(layer)!.add(object)
      if (object instanceof Points && layer === 'points') scan.points.push(object)
    }
  })
  const result = fitSource(scan, role)
  if ('reason' in result) return
  return { ...result, hash: digest(bytes) }
}

// Legacy 'verified' pairs checked spacing alone. A recorded multi-mark
// fit, original placement and independent session are needed across visits.
function registeredVisit({ scan }: ScanInput) {
  const { calibrationFitRmsM: rms, calibrationFitMaxM: maximum, calibrationFitPointsUsed: count } = scan
  return !!scan.sessionId?.trim() && !!scan.calibratedLocalToWorld &&
    scan.calibrationCheckedBy === 'constellation' && Number.isInteger(count) && (count ?? 0) >= 3 &&
    rms !== undefined && Number.isFinite(rms) && rms >= 0 &&
    maximum !== undefined && Number.isFinite(maximum) && maximum >= rms
}

const id = z.string().min(1).max(256)
const query = z.strictObject({
  place: id.describe('Exact Place key from list_places.'),
  scan: id.describe('Metric scan ID from describe_place.'),
  earlierScan: id.optional().describe('Optional verified prior walk in the same Area. Use its planes with the newer observations.'),
  toleranceMm: z.number().int().min(5).max(250).default(30),
  revision: z.string().regex(/^[0-9a-f]{32}$/).optional().describe('Revision returned by evaluate_fit. Required when paging.'),
})
const count = z.number().int().nonnegative()
const stats = z.object({ count, within: count, median: figureSchema.nullable(), p95: figureSchema.nullable() })
const point = z.object({
  surface: id, label: id, position: positionFigureSchema, state: z.enum(['deviation','unsupported']),
})
const output = {
  notice: id, place: id, scan: id, reference: id, revision: id, source: id,
  toleranceMm: count, observation: stats, model: stats,
  target: point.extend({ guidance: z.string() }).nullable(),
  samples: z.array(point.extend({ direction: z.enum(['observation','model']), distance: figureSchema.nullable() })),
  nextOffset: count.nullable(), notes: z.array(z.string()),
}
const definitions = {
  evaluate_fit: 'Check metric room planes against retained observations. Returns sampled support both ways, tolerance and a revision.',
  inspect_deviation: 'Inspect mismatched returns and unsupported surface samples in scan coordinates. Page with revision and offset.',
  next_best_view: 'Suggest a scan-local patch to recheck. A target is historical. Relocalize before showing it in AR. Never infer a safe path.',
}

export function registerFitTools(server: McpServer, source: PlaceSource, { answer, refusal, READ_ONLY }: SpatialToolHelpers) {
  for (const [name, description] of Object.entries(definitions)) {
    const inspect = name === 'inspect_deviation'
    const schema = inspect ? query.extend({ offset: count.optional(), limit: z.number().int().min(1).max(24).optional(),
      direction: z.enum(['observation','model']).optional() }) : query
    server.registerTool(name, { title: name.replaceAll('_',' '), description, annotations: READ_ONLY,
      inputSchema: schema, outputSchema: output }, async args => {
      const unavailable = () => refusal('Choose retained metric scans without tracking resets. Use room planes from this or an earlier walk and depth, mesh or feature points from this walk. Check spatial access and alignment.')
      const world = (await source.places()).find(w => w.shareSlug === args.place)
      if (!world || !source.hasSpatialGrant?.(world) || !source.observationsCurrent) return unavailable()
      const release = slots.take()
      if (!release) return refusal('Another surface check is running. Retry shortly.')
      try {
        const scans = await source.scans(world)
        const latest = scans.find(s => s.scan.scanId === args.scan)
        const earlier = args.earlierScan ? scans.find(s => s.scan.scanId === args.earlierScan) : undefined
        if (!latest || (args.earlierScan && !earlier)) return unavailable()
        const selected = earlier ? [latest, earlier] : [latest]
        if (selected.some(s => s.scan.source === 'person-capture' || s.registrationStale || scanUnits(s) !== 'm' || s.meta.frameEpochs &&
            (s.meta.frameEpochs as {mixedEpochs?:boolean}).mixedEpochs)) return unavailable()
        const a = earlier?.scan, b = latest.scan
        if (earlier && a) {
          const error = combinedErrorM(registrationAccuracyM(a),registrationAccuracyM(b))
          if (!a.areaId?.trim() || a.areaId !== b.areaId || !a.calibrationFrameId?.trim() || a.calibrationFrameId !== b.calibrationFrameId ||
              !selected.every(registeredVisit) || !comparable(earlier, world) || !comparable(latest, world) ||
              !(Date.parse(a.capturedAt ?? '') < Date.parse(b.capturedAt ?? '')) ||
              a.sessionId?.trim() === b.sessionId?.trim() || error === null || error > args.toleranceMm / 1000)
            return refusal('Use distinct dated sessions aligned to the same Area and frame with at least three verified marks. Check the combined registration uncertainty against the requested tolerance.')
        }
        const files = await source.scanModels(world)
        const load = async (s: ScanInput, role: FitRole) => {
          const file = files.find(f => f.scan.scanId === s.scan.scanId && f.scan.filename === s.scan.filename)
          return file && geometry(s, file, role)
        }
        const current = await load(latest, earlier ? 'observations' : 'both')
        const reference = earlier ? await load(earlier, 'reference') : current
        if (!current || !reference || (earlier && current.hash === reference.hash)) return unavailable()
        const revision = createHash('sha256').update(JSON.stringify([world.worldId, selected.map(s => s.scan),
          current.hash, reference.hash, args.toleranceMm])).digest('hex').slice(0,32)
        const page = args as typeof args & { offset?: number, limit?: number, direction?: string }
        const offset = page.offset ?? 0
        if ((offset && !args.revision) || (args.revision && args.revision !== revision))
          return refusal('The fit revision is missing or changed. Start with evaluate_fit again.')
        if (a) {
          const matrix = new Matrix4().fromArray(b.localToWorld).invert().multiply(new Matrix4().fromArray(a.localToWorld))
          for (const face of reference.surfaces) for (const triangle of face.triangles)
            for (let i = 0; i < 3; i++) triangle[i] = new Vector3(...triangle[i]!).applyMatrix4(matrix).toArray()
        }
        const report = evaluateFit({ surfaces: reference.surfaces, points: current.points, toleranceM: args.toleranceMm / 1000 })
        const evidence = selected.map(s => s.scan.scanId)
        const measure = (v: number | null) => v === null ? null :
          figure(round(v, 4), 'm', 'estimated', 'surface-fit', 'low', evidence)
        const summary = (s: FitStats) => ({ count: s.count, within: s.within, median: measure(s.medianM), p95: measure(s.p95M) })
        const describe = ({surfaceId, point: [x,y,z], state}: {surfaceId: string, point: number[], state: string}) => ({
          surface: surfaceId, label: reference.surfaces.find(s => s.id === surfaceId)!.label, state,
          position: { ...figure({x:round(x!,4),y:round(y!,4),z:round(z!,4)}, 'm', 'estimated', 'surface-fit', 'low', evidence), frame: 'scan' },
        })
        const rows = inspect ? report.samples.filter(s => s.state !== 'within' && (!page.direction || s.direction === page.direction)) : []
        const samples = rows.slice(offset, offset + (page.limit ?? 12)).map(s => ({
          ...describe(s), direction: s.direction, distance: measure(s.distanceM),
        }))
        const reply = await answer(source, [world], {
          place: world.shareSlug, scan: args.scan, reference: a?.scanId ?? args.scan, revision, toleranceMm: args.toleranceMm,
          source: current.source, observation: summary(report.observation), model: summary(report.model),
          target: report.next && { ...describe(report.next), guidance: report.next.guidance }, samples,
          nextOffset: offset + samples.length < rows.length ? offset + samples.length : null,
          notes: [...(earlier ? ['Reference geometry from the earlier visit · ' + reference.source] : []),
            'Positions are local to the requested scan. Sparse coverage or occlusion can leave correct geometry unsupported.',
            'A deviation may be clutter or a misaligned plane. Sample counts do not certify accuracy or a change in the room.'],
        })
        const fresh = await source.scanModels(world)
        for (const s of selected) {
          const f = fresh.find(f => f.scan.scanId === s.scan.scanId && f.scan.filename === s.scan.filename)
          if (!f || f.bytes > byteLimit || digest(await f.read()) !== (s === latest ? current : reference).hash) return unavailable()
        }
        return await source.observationsCurrent(world, selected, true) ? reply : unavailable()
      } catch { return unavailable() }
      finally { release() }
    })
  }
}
