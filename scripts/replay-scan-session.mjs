/**
 * Replay a generated walk through an isolated Scan HTTP server. This never
 * contacts a production Scan or Hub. Only --pool enables transfer to workers.
 * See docs/testing/SCAN_SESSION_REPLAY.md for examples.
 */
import { readFile, mkdir, copyFile, lstat, open, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs, isDeepStrictEqual } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { startServer, SIGN_IN_ON, companionSession } from '../tests/unit/server/server_core_harness.ts'
import { serveFetch } from '../tests/unit/server/http_server.ts'
import { normalizeDetections } from '../server/prompt.ts'
import { questDigest } from '../server/quest_enrichment.ts'
import { QUEST_RESULTS } from '../server/quest_frame_tags.ts'
import { frameDetections } from '../src/shared/quest-frame-tags.ts'
import { loadPreviewDetector, previewDetections } from '../server/nanodet.ts'
import { validBrushExport } from '../server/compute/stages.ts'

const check = (ok, reason) => { if (!ok) throw Error(reason) }
const bounded = (n, min, max, name) => {
  check(Number.isSafeInteger(n) && n >= min && n <= max, 'Invalid ' + name)
  return n
}
async function regular(path, limit) {
  const stat = await lstat(path)
  check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid replay file')
  return readFile(path)
}

export async function inputs(dir) {
  const lines = (await regular(join(dir, 'keyframes.jsonl'), 16_777_216)).toString().trim().split('\n')
  bounded(lines.length, 1, 2000, 'frame count')
  return lines.map((line, index) => {
    const row = JSON.parse(line)
    check(row.index === index && row.file === 'kf-' + String(index).padStart(5, '0') + '.jpg',
      'Expected an ordered, dense walk with canonical keyframe names')
    const {timestamp, capturedAt, intrinsics, pose, epoch, frameTags} = row
    return { file: row.file, meta: {index, timestamp, capturedAt, intrinsics, pose, epoch, frameTags} }
  })
}

async function glbCheck(path) {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(12)
    await file.read(header, 0, 12, 0)
    check(header.toString('ascii',0,4) === 'glTF' && header.readUInt32LE(4) === 2 &&
      header.readUInt32LE(8) === (await file.stat()).size, 'Missing or truncated GLB')
  } finally { await file.close() }
}

export async function replay(args) {
  const {values: o} = parseArgs({ args, options: {
    session: {type:'string'}, room: {type:'string'}, out: {type:'string'},
    geometry: {type:'string', default:'solve'}, iterations: {type:'string', default:'200'},
    pool: {type:'boolean'}, detector: {type:'string',default:'nanodet'},
    expect: {type:'string', default:'ready'}, timeout: {type:'string',default:'600'},
    retry: {type:'boolean'}, reference: {type:'string'},
  }})
  check(o.session && o.out, 'Pass --session DIR --out NEW_DIRECTORY')
  check(['transport','solve','train'].includes(o.geometry), 'Invalid --geometry')
  check(['nanodet','empty'].includes(o.detector), 'Invalid --detector')
  check(['ready','rescan'].includes(o.expect), 'Invalid --expect')
  const train = o.geometry === 'train'
  const solve = o.geometry !== 'transport'
  check(solve || (!o.pool && o.expect === 'ready'), 'Transport does not test a solver or pool')
  check(!o.pool || o.expect === 'ready', 'Rejection tests require a local solver')
  check(!o.pool || process.env.SCAN_COMPUTE_DIR, 'Set SCAN_COMPUTE_DIR for --pool')
  const timeout = bounded(Number(o.timeout), 1, 10800, 'timeout') * 1000
  const iters = bounded(Number(o.iterations), 1, 100000, 'iterations')
  const dir = resolve(o.session)
  const rows = await inputs(dir)
  const room = o.room ? JSON.parse((await regular(o.room, 16_777_216)).toString()) : undefined
  const reference = o.reference ? JSON.parse((await regular(o.reference, 1_048_576)).toString()) : undefined
  if (reference) check(room && reference.simulated === true && reference.poses === rows.length &&
    reference.planes === room.planes?.length && reference.areaM2 > 0 && reference.ceilingHeightM > 0,
    'Expected a matching simulated room reference')
  const out = resolve(o.out)
  await mkdir(out, {mode: 0o700})
  const report = { geometry:o.geometry, pooled:!!o.pool, detector:o.detector, frames:rows.length, expected:o.expect,
    ...(train ? {trainIters:iters} : {}), timingsMs:{}, workers:{}, passed:false }
  const timings = report.timingsMs
  let server, model
  try {
    // Real NanoDet on re-encoded bytes by default. The empty model is an
    // explicit transport fixture that cannot fabricate object detections.
    if (o.detector === 'nanodet') await loadPreviewDetector()
    let transfers = 0
    model = await serveFetch(async req => {
      if (req.url.endsWith('/api/tags')) return Response.json({ models:[{ name:'gemma4:e4b' }] })
      const { images } = await req.json()
      if (!Array.isArray(images) || images.length !== 1) return new Response(null, {status:400})
      transfers++
      const detections = o.detector === 'empty' ? [] : await previewDetections(Buffer.from(images[0], 'base64'))
      // NanoDet can produce only tentative proposals. Apply Scan's normal
      // threshold before encoding the response. A valid empty result is [].
      return Response.json({ response:JSON.stringify(normalizeDetections(detections)) })
    })
    server = await startServer({
      ...SIGN_IN_ON, LISTEN_HOST:'127.0.0.1', SCAN_HUB_LINK:'0', INFERENCE_MODE:'ollama',
      OLLAMA_HOST:model.url, OLLAMA_MODEL:'gemma4:e4b', SCAN_QUEST_ENRICH:'1',
      SCAN_QUEST_ENRICH_MAX_FRAMES:String(rows.length), SCAN_INFERENCE_CONCURRENCY:'4',
      SCAN_QUEST_SPLAT_AUTO:train?'1':'0', SPLAT_FINISH_AUTO:'0', BRUSH_TRAIN_ITERS:String(iters),
      SPLAT_BACKEND:'brush',
      ...(solve ? {COLMAP_BIN:process.env.COLMAP_BIN || 'colmap'} : {}),
      ...(train ? {BRUSH_BIN:process.env.BRUSH_BIN || 'brush-cli'} : {}),
      ...(o.pool ? {SCAN_COMPUTE_DIR:resolve(process.env.SCAN_COMPUTE_DIR)} : {}),
    })
    const auth = {bearer:await companionSession()}
    const session = await server.post('/sessions', {}, auth)
    check(session.status === 201, 'Session creation failed')
    const {sessionId:id} = session.json()
    const url = '/sessions/' + id
    const scan = join(server.scansDir,id)
    const work = join(server.sessionsDir,id)
    const start = Date.now()
    const digests = new Set()
    for (const {file,meta} of rows) {
      const image = await regular(join(dir,file), 12_000_000)
      check(image[0]===255 && image[1]===216, 'Invalid JPEG at frame ' + meta.index)
      digests.add(questDigest(image))
      const form = new FormData()
      form.set('image', new Blob([image],{type:'image/jpeg'}),file)
      form.set('meta', JSON.stringify(meta))
      const reply = await server.request('POST',url+'/keyframes',{ ...auth, body:form })
      check(reply.status === 200 && reply.json().index === meta.index, 'Frame failed at ' + meta.index)
    }
    const savedAt = Date.now()
    timings.upload = savedAt-start
    const save = () => server.post(url+'/finalize',{source:'quest-passthrough',registerScan:true,room},auth)
    const result = await save()
    timings.save = Date.now()-savedAt
    check(result.status === 200 && result.json().keyframeCount === rows.length, 'Save failed')
    if (room) {
      const r = result.json()
      report.room = {planes:r.roomPlaneCount, status:r.roomPlaneStatus, mesh:r.roomMeshStatus}
      check(r.roomPlaneStatus === 'saved' && r.roomPlaneCount === room.planes.length, 'Room rejected')
      if (room.mesh) check(r.roomMeshStatus === 'saved', 'Mesh rejected')
    }
    if (o.retry) check((await save()).status === 200, 'Save retry failed')
    const json = async path => JSON.parse(await readFile(path,'utf8'))
    let done = false
    while (Date.now()-savedAt < timeout) {
      const saved = await json(scan+'.json')
      const e = saved.questEnrichment
      const reply = await server.get('/worlds/default/jobs',auth)
      check(reply.status === 200, 'World jobs unavailable')
      const jobs = reply.json()
      const elapsed = Date.now()-savedAt
      report.jobs = Object.fromEntries(jobs.map(j=>[j.type, j.status]))
      for (const job of jobs) {
        if (['completed','failed'].includes(job.status)) timings[job.type] ??= elapsed
      }
      // Keep the transport log until worker results have been accepted.
      for (const m of server.log().matchAll(/\[compute\] (colmap|brush) served by ([\w-]+) in (\d+) ms/g)) {
        report.workers[m[1]] = {name:m[2],ms:Number(m[3])}
      }
      if (e?.status === 'partial') throw Error('Recognition did not finish all images')
      if (e?.status === 'complete') timings.recognition ??= elapsed
      const pending = jobs.some(j=>['queued','processing'].includes(j.status))
      if (!pending && e?.status === 'complete' && jobs.some(j=>j.type==='colmap-poses') &&
          (await json(join(work,QUEST_RESULTS))).pending === false) {
        check(jobs.filter(j=>j.type==='colmap-poses').length === 1, 'Duplicate solve')
        check(jobs.filter(j=>j.type==='splat-train').length <= 1, 'Duplicate training')
        check(e.processed === transfers && transfers === digests.size && !e.failed, 'Enrichment counts disagree')
        const tags = saved.frameTags || []
        const walk = (await server.get(url,auth)).json()
        check(isDeepStrictEqual(tags,walk.frameTags || []),'Session and scan detections disagree')
        const byIndex = new Map(tags.map(t=>[t.index,t.detections]))
        let native = 0
        for (const {meta} of rows) {
          const original = frameDetections(meta.frameTags)
          native += original.length
          check(isDeepStrictEqual(original,(byIndex.get(meta.index)||[]).slice(0,original.length)), 'Native observation changed')
        }
        report.recognition = { transfers, native, saved:tags.reduce((n,t)=>n+t.detections.length,0) }
        done = true
        break
      }
      await sleep(150)
    }
    check(done,'Replay exceeded its time limit')
    const keep = (file,name) => copyFile(file,join(out,name))
    if (room) {
      const path = scan+'.floor-plan.json'
      const plan = await json(path)
      report.floorPlan = {areaM2:plan.areaM2,wallCount:plan.wallCount,ceilingHeightM:plan.ceilingHeightM}
      check(plan.areaM2>0 && report.jobs['floor-plan']==='completed','No measured floor plan')
      await keep(path,'floor-plan.json')
      if (reference) {
        report.planDelta = {areaM2:plan.areaM2-reference.areaM2, ceilingHeightM:plan.ceilingHeightM-reference.ceilingHeightM}
        check(Math.abs(report.planDelta.areaM2) <= 0.011 && Math.abs(report.planDelta.ceilingHeightM) <= 0.002,
          'Saved plan disagrees with simulator reference')
      }
    }
    if (solve) {
      const path = join(work,'colmap-poses.manifest.json')
      const m = await json(path)
      report.solve = {status:m.status,registered:m.registeredImages,points:m.pointCount,quality:m.quality?.status,reasons:m.quality?.reasons}
      if (o.expect === 'rescan') {
        check(m.status==='ok' && m.quality?.degenerate === true ||
          m.status==='error' && /failed to create any sparse model|registered no images|no registered images|rotation-only/i.test(m.error || ''), 'Expected a geometric rejection')
        check(!report.jobs['splat-train'],'A rejected walk trained')
      } else {
        check(m.status==='ok' && m.quality?.status==='ready' && m.pointCount>0,'Solve did not pass quality checks')
        await glbCheck(scan+'.glb')
        await keep(scan+'.glb','reconstruction.glb')
        for (const name of ['colmap.poses.json','colmap.point-cloud.ply']) await keep(join(work,name),name)
        if (o.pool) check(report.workers.colmap, 'Solve fell back to local')
        if (train) {
          check(report.jobs['splat-train']==='completed','No completed training job')
          const fit = await json(scan+'.splat-train.manifest.json')
          report.splat = {status:fit.status,gaussians:fit.gaussianCount,quality:fit.quality?.status}
          check(fit.status==='ok' && fit.quality?.status==='ready' && fit.gaussianCount>0 &&
            await validBrushExport(scan+'.splat.ply'),'Invalid splat')
          if (o.pool) check(report.workers.brush, 'Training fell back to local')
          await keep(scan+'.splat.ply','model.splat.ply')
        }
      }
    }
    report.passed = true
    return report
  } catch (err) {
    report.error = err.message.split('\n')[0].slice(0,180)
    throw err
  } finally {
    try { await server?.stop() } finally {
      await model?.close()
      await writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\n')
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  process.umask(0o077)
  replay(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result))).catch(err=>{
    console.error('Replay failed.',err.message.split('\n')[0].slice(0,180))
    process.exitCode=1
  })
}
