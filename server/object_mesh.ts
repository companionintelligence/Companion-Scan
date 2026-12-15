/** A selected RGB-D observation becomes a separate review asset. No write to the scan or its tags. */
import { promises as fs } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { meshRequestProblem, OBJECT_MESH_ENGINES, type ObjectMeshEngine } from '../src/shared/object-mesh.ts'
import { holdSessionFrames, isAssetId, writeCaseSource, CASE_SOURCE_SUFFIX } from './physag3d/asset_files.ts'
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { REPO_ROOT } from './repo-root.ts'
import { budgetFromEnv, KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { REPO_WORKER } from './subprocess.ts'
import type { ScanTags } from './scan_tags.ts'

export class ObjectMeshError extends Error {}

const CONFIG = {
  'sam-3d-objects': ['SAM3D', 'facebook/sam-3d-objects'],
  'direct3d-v3': ['DIRECT3D', 'wushuang98/Direct3D-V3-1.1'],
  'hunyuan3d-2.1': ['HUNYUAN', 'tencent/Hunyuan3D-2.1'],
  trellis2: ['TRELLIS2', 'microsoft/TRELLIS.2-4B'],
} as const
const script = (name: string) => fileURLToPath(new URL('scripts/' + name + '.py', REPO_ROOT))

function runtime(engine: Exclude<ObjectMeshEngine,'observed'>) {
  const [prefix, model] = CONFIG[engine]
  const python = process.env['SCAN_MESH_' + prefix + '_PYTHON']
  const root = process.env['SCAN_MESH_' + prefix + '_ROOT']
  return python && root && isAbsolute(python) && isAbsolute(root) ? { python, root, model } : null
}

export function meshEngines() {
  return (Object.keys(OBJECT_MESH_ENGINES) as ObjectMeshEngine[]).filter(e => e === 'observed' || runtime(e))
}

interface View {
  file: string; index: number; maskSha256: string; imageSha256: string; depthSha256: string
  recordSha256: string; areaPx: number; depthCoverage: number; detectorScore: number
  predictedIoU: number | null; bboxPx: number[]; width: number; height: number
  depthSource: string; depthSamples: number; medianDepthM: number; epoch: number
}

function rank(v: View) {
  // Prefer large, well supported masks, penalizing objects clipped by the frame.
  const [x,y,r,b] = v.bboxPx
  const clipped = x <= 0 || y <= 0 || r >= v.width-1 || b >= v.height-1
  return Math.sqrt(v.areaPx) * v.depthCoverage * v.detectorScore * (v.predictedIoU ?? 1) * (clipped ? 0.5 : 1)
}

export function meshInputs(tags: ScanTags) {
  return tags.candidates.flatMap(c => {
    const e = c.evidence
    if (c.objectId !== e.meshInputId || e.basis !== 'visible-depth' || !Array.isArray(e.observations)) return []
    const views = (e.observations as View[]).filter(v => /^[a-f0-9]{64}$/.test(v.maskSha256) &&
      /^kf-\d{5}\.jpg$/.test(v.file) && Number.isInteger(v.index) && v.index >= 0 && v.index < 12 &&
      Array.isArray(v.bboxPx) && v.bboxPx.length === 4 && Number.isFinite(rank(v)))
    const view = views.sort((a,b) => rank(b)-rank(a))[0]
    return view ? [{ objectId: c.objectId, label: c.label, source: e.source, views: views.length, view,
      visibleSizeM: c.size, scanPositionM: c.worldPos, confidence: c.confidence }] : []
  })
}

async function surface(folder: string) {
  const bytes = async (file: string) => new Uint8Array(await fs.readFile(join(folder,file))).buffer
  const doc = new Document()
  const buffer = doc.createBuffer()
  const attribute = (array: Float32Array<ArrayBuffer>) => doc.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer)
  const prim = doc.createPrimitive().setAttribute('POSITION', attribute(new Float32Array(await bytes('positions'))))
    .setAttribute('COLOR_0', attribute(new Float32Array(await bytes('colors'))))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(await bytes('indices'))).setBuffer(buffer))
    .setMaterial(doc.createMaterial().setDoubleSided(true).setMetallicFactor(0))
  const scene = doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)))
  doc.getRoot().setDefaultScene(scene)
  return doc
}

async function generated(io: NodeIO, path: string, maxBytes: number) {
  const stat = await fs.lstat(path)
  if (!stat.isFile() || stat.size < 28 || stat.size > maxBytes) throw new ObjectMeshError('Invalid generated asset size.')
  const bytes = await fs.readFile(path)
  // No secondary reads from provider-controlled files or URLs.
  if (bytes.toString('ascii',0,4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 ||
      bytes.readUInt32LE(8) !== bytes.length || bytes.readUInt32LE(12) > 16 << 20) throw new ObjectMeshError('Expected a GLB 2 asset.')
  const header = JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)))
  if (header.buffers?.length !== 1 || header.buffers[0].uri != null ||
      header.images?.some((i: {uri?: string}) => i.uri != null)) throw new ObjectMeshError('Expected embedded mesh resources.')
  return io.readBinary(bytes)
}

function checkMesh(doc: Document) {
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]
  let triangles = 0
  scene?.traverse(node => {
    for (const p of node.getMesh()?.listPrimitives() ?? []) {
      const pos = p.getAttribute('POSITION')
      const index = p.getIndices()
      const count = index?.getCount() ?? pos?.getCount() ?? 0
      if (p.getMode() !== Primitive.Mode.TRIANGLES || pos?.getType() !== 'VEC3' || !pos.getArray()?.every(Number.isFinite)
        || count % 3 || index?.getArray()?.some(i => !Number.isInteger(i) || i < 0 || i >= pos.getCount())) {
        throw new ObjectMeshError('Invalid object triangle data.')
      }
      triangles += count/3
    }
  })
  if (!scene || !triangles) throw new ObjectMeshError('No object triangles in the scene.')
  return { scene, triangles }
}

export async function runObjectMesh(args: {
  session: string; sessionId: string; scanId: string; tags: ScanTags; payload: Record<string,unknown>
  jobId: string; assetDir: string; maxBytes: number; signal?: AbortSignal
}) {
  const { payload, tags, jobId, sessionId, scanId, signal } = args
  const problem = meshRequestProblem(payload)
  if (problem || !isAssetId(jobId)) throw new ObjectMeshError(problem ?? 'Invalid asset ID.')
  const input = meshInputs(tags).find(c => c.objectId === payload.objectId)
  if (!input) throw new ObjectMeshError('No current RGB-D evidence for this object. Refresh the scan tags.')
  const { view, objectId, source, label, views } = input
  const engine = payload.engine as ObjectMeshEngine
  const observed = engine === 'observed'
  const provider = observed ? null : runtime(engine)
  if (!observed && !provider) throw new ObjectMeshError(OBJECT_MESH_ENGINES[engine] + ' is not configured on this server.')
  const python = await locateTool(runnerToolLookup('grounded-sam2-python'))
  if (!python.found || !python.path) throw new ObjectMeshError('Run npm run setup:grounded-sam2 on the Scan server.')
  const parent = resolve(args.assetDir)
  const folder = join(parent, jobId)
  const release = holdSessionFrames(sessionId)
  const env: Record<string,string|undefined> = {
    HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', GRADIO_ANALYTICS_ENABLED: 'False', PYTHONNOUSERSITE: '1',
  }
  for (const key of ['PATH','HOME','TMPDIR','USERPROFILE','SystemRoot','TEMP','HF_HOME','TORCH_HOME','CUDA_HOME',
    'CUDA_VISIBLE_DEVICES','LD_LIBRARY_PATH','OMP_NUM_THREADS']) env[key] = process.env[key]
  const run = async (bin: string, cwd: string, argv: string[], duration: number, failure: string) => {
    const res = await runWithDeadline(bin, {
      ...REPO_WORKER, args: argv, cwd, clearEnv: true, env, stdout: 'null', stderr: 'inherit',
    }, duration, KILL_GRACE_MS, signal)
    if (res.timeoutReason || res.code !== 0) throw new ObjectMeshError(res.timeoutReason ?? failure)
    signal?.throwIfAborted()
  }
  let owned = false
  try {
    await fs.mkdir(parent, {recursive:true})
    if (!(await fs.lstat(parent)).isDirectory()) throw new ObjectMeshError('Invalid asset folder.')
    await fs.mkdir(folder, {mode:0o700})
    owned = true
    await writeCaseSource(parent, jobId, {sessionId, keyframe: view.file})
    await run(python.path, folder, [script('object_mesh'), '--session', resolve(args.session), '--out', folder,
      '--view', JSON.stringify({...view, source, scanId}), ...(observed ? ['--observed'] : [])],
    120000, 'Cannot extract this object. Check the current mask, pose and registered depth.')
    const output = join(folder, 'generated.glb')
    if (provider) {
      await run(provider.python, provider.root, [script('generate_object_mesh'), engine, join(folder, 'object.png'), output],
        budgetFromEnv('OBJECT_MESH_TIMEOUT_MS', 20*60_000), 'Object generation failed. Check the configured environment and local checkpoints.')
    }
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    const doc = observed ? await surface(folder) : await generated(io, output, args.maxBytes)
    const {scene, triangles} = checkMesh(doc)
    const evidence = {
      schemaVersion: 1, objectId, scanId, label, engine, maskEngine: source, supportingViews: views,
      observation: {
        keyframe:view.file, instance:view.index, epoch:view.epoch, width:view.width, height:view.height,
        areaPx:view.areaPx, depthSource:view.depthSource, depthSamples:view.depthSamples, medianDepthM:view.medianDepthM,
        visibleSizeM:input.visibleSizeM, scanPositionM:input.scanPositionM, confidence:input.confidence,
      },
      imageSha256: view.imageSha256, maskSha256: view.maskSha256, recordSha256: view.recordSha256,
      depthSha256: view.depthSha256, detectorScore: view.detectorScore, predictedIoU: view.predictedIoU,
      depthCoverage: view.depthCoverage, bboxPx: view.bboxPx, triangles, collision: false, reviewRequired: true,
      ...(source === 'megadetector-sam2' ? {temporalScope:'sighting'} : {}),
      ...(provider ? {basis:'generated', model:provider.model, seed:42, frame:'object', scaleKind:'unknown'}
        : {basis:'visible-depth', frame:'scan', upAxis:'y', units:'m', partial:true}),
    }
    scene.setExtras({...scene.getExtras(), companionScan:evidence})
    const glb = await io.writeBinary(doc)
    if (glb.length > args.maxBytes) throw new ObjectMeshError('Object GLB exceeds the scan upload limit.')
    await fs.writeFile(join(folder,'review.glb'), glb, {flag:'wx'})
    signal?.throwIfAborted()
    await fs.rename(join(folder,'review.glb'), join(parent, jobId+'.glb'))
    return {engine, objectId, triangles, bytes:glb.length, basis:evidence.basis}
  } finally {
    try {
      if (owned) {
        await fs.rm(folder, {recursive:true, force:true})
        await fs.rm(join(parent,jobId+CASE_SOURCE_SUFFIX), {force:true})
      }
    } finally { release() }
  }
}
