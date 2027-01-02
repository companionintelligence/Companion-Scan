import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { companionSession, SIGN_IN_ON, startServer, waitForJob, worldTokens, type RunningServer } from './server_core_harness.ts'
import { rotationAngleDeg } from '../../../src/shared/pose-math.ts'
import { sceneToTracking } from '../../../src/world/scene-vps-pose.ts'
import { transformPoint } from '../../../src/world/geo.ts'
import type { Pose, Query } from '../../../server/vps/position.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import { readScanGlb } from '../../../server/world_export.ts'
import { readScanTags, withSenseNovaContext, type ScanTags } from '../../../server/scan_tags.ts'
import type { ScanManifest, WorldJob } from '../../../src/world/types.ts'
import type { SceneGraph } from '../../../src/world/scene-graph.ts'
import { createHash } from 'node:crypto'

async function upload(server: RunningServer, sessionId: string, bearer: string, fixture?: string, syntheticAnchor=false) {
  const doc = new Document()
  const bin = doc.createBuffer()
  const points = fixture ? new Float32Array(new Uint8Array(await fs.readFile(join(fixture, 'positions'))).buffer)
    : new Float32Array([0,0,0, 0,1,0, 1,0,0])
  const prim = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION',
    doc.createAccessor().setBuffer(bin).setType('VEC3').setArray(points))
  if (fixture) prim.setAttribute('COLOR_0', doc.createAccessor().setBuffer(bin).setType('VEC3')
    .setNormalized(true).setArray(new Uint8Array(await fs.readFile(join(fixture, 'colors')))))
  const scene = doc.createScene('Desk').setExtras({ roomName: 'Desk', geoAddress: 'must stay private', pointCount: points.length/3 })
  doc.getRoot().setDefaultScene(scene)
  scene.addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(prim)))
  const glb = await new NodeIO().writeBinary(doc)
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(glb)], { type: 'model/gltf-binary' }), 'desk.glb')
  form.append('metadata', JSON.stringify({ sessionId, detections: [], pointCount: points.length/3,
    ...(syntheticAnchor ? {geoLat:1,geoLng:1,geoBearing:180,geoBearingReference:'true',geoAccuracy:4} : {}) }))
  const reply = await server.request('POST', '/upload-scan', { body: form, bearer })
  assert.equal(reply.status, 200, reply.text)
  return reply.json<{filename: string}>().filename
}

test('solved panoptic anchors need a scan transform and splat boxes need capture poses', async () => {
  const folder = await fs.mkdtemp(join(tmpdir(), 'tag-frame-'))
  const base = join(folder, 'chair')
  const scan = { scanId: 'desk', sessionId: 'desk-session' } as ScanManifest
  const write = (suffix: string, value: unknown) => fs.writeFile(base + suffix, JSON.stringify(value))
  try {
    const panoptic = {
      source: 'panoptic-lift', schemaVersion: 2, ...scan,
      detections: [{ label: 'chair', worldPos: { x: 2, y: 4, z: 6 }, confidence: 0.9,
        file: 'kf-00001.jpg', segmentIndex: 1, cameraSource: 'solved' }],
    }
    await write('.glb', {})
    await write('.panoptic.detections.json', panoptic)
    await write('.splat.ply', {})
    await write('.splat-train.manifest.json', { status: 'ok', poseFrame: 'solver' })
    await write('.splat-detect.manifest.json', { status: 'ok', input: 'splat' })
    await write('.interactions.json', { objects: [{ label: 'bowl', position: { x: 2, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, frames: [{ score: 0.85 }] }] })
    assert.deepEqual((await readScanTags(base, scan, null)).candidates, [])
    await write('.splat-train.manifest.json', { status: 'ok', poseFrame: 'capture' })
    await write('.panoptic.detections.json', { ...panoptic,
      metricFrame: { residualM: 0.02, toScanFrame: [0.5,0,0,-1, 0,0.5,0,2, 0,0,0.5,-3, 0,0,0,1] } })
    const tags = await readScanTags(base, scan, null)
    assert.equal(tags.candidates.length, 2)
    assert.deepEqual(tags.candidates[0]!.worldPos, { x: 0, y: 4, z: 0 })
    assert.equal(tags.candidates[1]!.evidence.frameVotes, 1)
    assert.equal(tags.candidates[1]!.confidence, 0.85)
    await write('.json', { frameEpochs: { mixedEpochs: true } })
    assert.deepEqual((await readScanTags(base, scan, null)).candidates, [])
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
})

const fixture = process.env.SCAN_TAG_TEST_DIR
const queries = process.env.VPS_RGBD_CASES
async function readWithAgent(server: RunningServer, id: string) {
  const token = (await worldTokens(server, 'default')).viewer
  const client = new Client({name:'scene-test',version:'1'})
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+server.port+'/api/mcp'), {
    requestInit:{headers:{Authorization:'Bearer '+token}},
  }))
  try {
    await client.listTools()
    const answer = await client.callTool({name:'query_scene_graph',arguments:{place:'default',id}})
    assert(!answer.isError,JSON.stringify(answer.content).slice(0,200))
    const result = answer.structuredContent as {nodes:{id:string; overlays:{kind:string}[]}[]}
    assert.equal(result.nodes[0]?.id,id)
    assert(!/earthPosition|sourceView|imageSha256|sessionId|keyframes|bboxPx|maskPng/.test(JSON.stringify(answer)))
    return result
  } finally {
    await client.close()
  }
}
test('SenseNova context follows exact keyframe bytes, without assigning labels or new geometry',()=>{
  const input={file:'kf-00000.jpg',sha256:'a'.repeat(64)}
  const evidence={task:'depth',inputs:[input],outputs:[{file:'depth.png',bytes:1024,sha256:'c'.repeat(64)}]}
  const job={jobId:'job-1',scanId:'s',type:'sensenova-vision',status:'completed',artifacts:[
    {type:'sensenova-output',metadata:{evidence}}]} as unknown as WorldJob
  const observations=[{file:input.file,imageSha256:input.sha256},{file:input.file,imageSha256:'b'.repeat(64)}]
  const tags:ScanTags={summary:{},capture:[],warnings:[],candidates:[{
    objectId:'id',label:'chair',worldPos:{x:0,y:1,z:2},confidence:.7,evidence:{observations},
  }]}
  assert.equal(withSenseNovaContext(tags,'other',[job]),tags)
  const result=withSenseNovaContext(tags,'s',[job])
  assert.deepEqual(result.candidates[0],{...tags.candidates[0],evidence:{observations:[
    {...observations[0],frameContextJobs:['job-1']},observations[1]]}})
  assert.deepEqual(result.summary.senseNovaFrames,[{jobId:'job-1',evidence}])
})
test('opted-in WGS84 tags match the GeoJSON download and keep unknown height absent',async()=>{
  const server=await startServer({...SIGN_IN_ON,AGENT_MCP:'1'})
  try {
    const bearer=await companionSession()
    const sessionId=(await server.post('/sessions',{}, {bearer})).json<{sessionId:string}>().sessionId
    const filename=await upload(server,sessionId,bearer,undefined,true)
    const path='/worlds/default/scans/'+scanIdFor(filename)
    const auth={bearer}
    const folder=join(server.sessionsDir,sessionId)
    const line=JSON.stringify({file:'kf-00000.jpg',epoch:0})
    await fs.writeFile(join(folder,'keyframes.jsonl'),line+'\n')
    const scene={sessionId,scanId:scanIdFor(filename),engine:'grounded-sam2',models:{},frames:[{
      file:'kf-00000.jpg',width:640,height:480,recordSha256:createHash('sha256').update(line).digest('hex'),
      sha256:'a'.repeat(64),depthSha256:'b'.repeat(64),instances:[{label:'chair',areaPx:100,bboxPx:[0,0,10,10],
        review:[],predictedIoU:.95,detectorScore:.9,depthCoverage:.9,depthSamples:90}]}],
      objects:[{label:'chair',visibleSizeM:{x:1,y:1,z:1},worldPos:{x:2,y:1,z:-3},confidence:.9,views:{'kf-00000.jpg':0}}]}
    await fs.writeFile(join(folder,'grounded-sam2.json'), JSON.stringify(scene))
    const read = async (suffix:string)=>{
      const r=await server.get(path+'/tagged.glb'+suffix,auth)
      assert.equal(r.status,200)
      return (await readScanGlb(r.body)).getRoot().listNodes().find(n=>n.getExtras().label==='chair')!.getExtras()
    }
    const w=(await server.get('/worlds/default',auth)).json<{scans:ScanManifest[]}>()
    assert.equal(w.scans[0]?.placementSource,'grid')
    assert.equal((await server.get(path+'/objects.geojson',auth)).status,409)
    const placed=await server.request('PUT',path+'/geo-pose',{bearer,json:{expectedRevision:0,
      anchor:{lat:1,lng:1,height:null,headingDeg:0,accuracyM:4,headingAccuracyDeg:5,source:'map-click'}}})
    assert.equal(placed.status,200,placed.text)
    assert.equal((await read('')).earthPosition,undefined)
    assert([401,403].includes((await server.get(path+'/objects.geojson')).status))
    const located=await read('?includeGeoPose=1')
    const res=await server.get(path+'/objects.geojson',auth)
    assert.equal(res.status,200,res.text)
    assert.equal(res.headers.get('cache-control'),'private, no-store')
    // A browser saves under the server's name, so each is the scan's, as the editor's links name them.
    const name=w.scans[0]!.name||w.scans[0]!.scanId
    assert.equal(res.headers.get('content-disposition'),`attachment; filename="${name}.geojson"`)
    for (const [suffix,ending] of [['','tagged.glb'],['?includeGeoPose=1','located.glb']] as const)
      assert.equal((await server.get(path+'/tagged.glb'+suffix,auth)).headers.get('content-disposition'),`attachment; filename="${name}.${ending}"`)
    const geo=JSON.parse(res.text)
    assert.equal(geo.features.length,1)
    const item=geo.features[0]
    assert.equal(item.id,located.objectId)
    assert.deepEqual(item.properties.earthPosition,located.earthPosition)
    const point=item.properties.earthPosition
    assert(point.approximate && point.height===null)
    assert.deepEqual(item.geometry.coordinates,[point.lng,point.lat])
    assert(!/sessionId|maskPng|imageSha256/.test(res.text))
    const url='/worlds/default/scene-graph'
    const map=url+'?projection=compass'
    assert([401,403].includes((await server.get(map)).status))
    const graph=(await server.get(url,auth)).json<SceneGraph>()
    assert.equal(graph.nodes.length,1)
    assert.deepEqual(JSON.parse((await server.get(map,auth)).text).features,[])
    const id=graph.nodes[0]!.id
    const patch={op:'confirm',id,expectedVersion:graph.version,expectedRevision:graph.revision}
    const tokens=await worldTokens(server,'default')
    assert([401,403].includes((await server.post(url,patch,{bearer:tokens.viewer})).status))
    const saved=await server.post(url,patch,auth)
    assert.equal(saved.status,200,saved.text.slice(0,180))
    const edited=saved.json<SceneGraph>()
    assert.equal((await server.post(url,patch,auth)).status,409)
    const overlay=await server.post(url,{op:'annotate',id,kind:'dashboard',title:'Chair',
      offset:{x:0,y:.25,z:0},expectedVersion:edited.version,expectedRevision:edited.revision},auth)
    assert.equal(overlay.status,200,overlay.text.slice(0,180))
    const mapped=await server.get(map,auth)
    const projected=JSON.parse(mapped.text).features[0]
    assert.equal(projected.id,id)
    assert.equal(projected.properties.overlays[0].title,'Chair')
    assert(!/sessionId|maskPng|imageSha256|observations|evidence/.test(mapped.text))
    const exported=await read('')
    assert.equal(exported.thingId,id)
    assert.equal(exported.earthPosition,undefined)
    // An agent's model gets the overlay's kind, never the text typed on it.
    assert.deepEqual((await readWithAgent(server,id)).nodes[0]?.overlays,[{kind:'dashboard'}])
    const snapshot=await server.post('/worlds/default/jobs',{type:'export-world'},auth)
    assert.equal(snapshot.status,202)
    assert.equal((await waitForJob(server,'default',snapshot.json<{jobId:string}>().jobId,auth)).status,'completed')
    assert.equal((await server.get('/worlds/default/export.glb',auth)).status,200)
    const updated=overlay.json<SceneGraph>()
    const removal=await server.post(url,{op:'remove',id:updated.annotations[0]!.id,
      expectedVersion:updated.version,expectedRevision:updated.revision},auth)
    assert.equal(removal.status,200)
    assert.equal((await server.get('/worlds/default/export.glb',auth)).status,409)
    assert.equal(JSON.parse((await server.get('/worlds/default',auth)).text).sceneGraph,undefined)
  } finally {await server.stop()}
})

test('RGB-D localization on held-out TUM query pairs uses owner access and no query files', {
  skip: !fixture || !queries || !process.env.VPS_RGBD_PYTHON ? 'Set the RGB-D replay fixture paths' : false,
}, async () => {
  const server = await startServer({...SIGN_IN_ON, AGENT_MCP:'1', VPS_RGBD_PYTHON:process.env.VPS_RGBD_PYTHON!})
  try {
    const bearer = await companionSession()
    const sessionId = (await server.post('/sessions',{}, {bearer})).json<{sessionId:string}>().sessionId
    const folder = join(server.sessionsDir,sessionId)
    await fs.cp(join(fixture!,'sess-desk'),folder,{recursive:true})
    const masks = process.env.VPS_RGBD_MASKS
    const filename = await upload(server,sessionId,bearer,fixture,!!masks)
    const scanId = scanIdFor(filename)
    const base = '/worlds/default/scans/'+scanId
    const path = base+'/localize'
    await server.get('/worlds/default',{bearer})
    if (masks) {
      // Replay the existing evidence under the temporary server's fresh IDs.
      const evidence = JSON.parse(await fs.readFile(masks,'utf8'))
      // The queue stamps uploads with receivedAt. A second upload cannot
      // reproduce that digest. Direct worker runs use the raw fixture records.
      const records = masks + '.keyframes.jsonl'
      const log = join(folder, 'keyframes.jsonl')
      if (await fs.stat(records).catch(e => { if (e.code !== 'ENOENT') throw e })) {
        await fs.copyFile(records, log)
      }
      const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
      const hashes = new Map((await fs.readFile(log, 'utf8')).split(/\r?\n/).filter(Boolean).map(line =>
        [JSON.parse(line).file as string, digest(line)] as const))
      for (const frame of evidence.frames) {
        assert.match(frame.file, /^kf-\d{5}\.jpg$/)
        const path = join(folder, frame.file)
        assert.equal(digest(await fs.readFile(path)), frame.sha256)
        assert.equal(digest(await fs.readFile(path.replace(/\.jpg$/, '.depth'))), frame.depthSha256)
        assert.equal(hashes.get(frame.file), frame.recordSha256,
          'Use matching masks and the corresponding .keyframes.jsonl for queue evidence.')
      }
      await fs.writeFile(join(folder,'grounded-sam2.json'), JSON.stringify({...evidence,scanId,sessionId}))
      const placed = await server.request('PUT',base+'/geo-pose',{bearer,json:{expectedRevision:0,
        anchor:{lat:1,lng:1,height:null,headingDeg:0,accuracyM:4,headingAccuracyDeg:5,source:'map-click'}}})
      assert.equal(placed.status,200,placed.text)
      let reviewed:SceneGraph|undefined
      if(process.env.SCENE_GRAPH_REPLAY) {
        const url='/worlds/default/scene-graph'
        let graph=(await server.get(url,{bearer})).json<SceneGraph>()
        const edit=async (op:object)=>{
          const result=await server.post(url,{...op,expectedVersion:graph.version,expectedRevision:graph.revision},{bearer})
          assert.equal(result.status,200,result.text.slice(0,180))
          graph=result.json<SceneGraph>()
        }
        // Scripted UI decisions for a disposable example. These are not ground truth labels.
        const pick=(label:string,frame:string)=>graph.nodes.filter(n=>n.label===label&&
          n.observations[0]?.sourceView?.file===frame).sort((a,b)=>
            (b.observations[0]?.confidence??0)-(a.observations[0]?.confidence??0))[0]!
        const monitor=pick('monitor','kf-00000.jpg')
        const desk=pick('desk','kf-00000.jpg')
        const chair=pick('chair','kf-00004.jpg')
        const second=pick('monitor','kf-00004.jpg')
        const id=monitor.id
        const view=monitor.observations[0]!.sourceView!
        const image=await server.get('/sessions/'+sessionId+'/keyframes/'+view.file,{bearer})
        assert.equal(image.status,200)
        assert.equal(createHash('sha256').update(image.body).digest('hex'),view.imageSha256)
        const d=(p:typeof monitor.position)=>Math.hypot(p.x-monitor.position.x,p.y-monitor.position.y,p.z-monitor.position.z)
        const keyboard=graph.nodes.filter(n=>n.label==='keyboard').sort((a,b)=>d(a.position)-d(b.position))[0]!
        await edit({op:'confirm',id})
        await edit({op:'confirm',id:keyboard.id})
        for(const other of [chair,desk,second]) await edit({op:'confirm',id:other.id})
        assert.notEqual(id,second.id)
        await edit({op:'relate',id,to:desk.id,relation:'on',evidence:'The base of the display rests on the white desktop in the first frame.'})
        if(d(keyboard.position)<1) await edit({op:'relate',id,to:keyboard.id,relation:'near',evidence:'Replay example, centres under one metre apart'})
        await edit({op:'state',id,key:'power',value:'unknown',evidence:'Demo only, no telemetry'})
        await edit({op:'annotate',id,kind:'dashboard',title:'Monitor',offset:{x:0,y:.25,z:0}})
        reviewed=(await server.get(url,{bearer})).json<SceneGraph>()
        assert.equal(reviewed.version,graph.version)
        const map=await server.get(url+'?projection=compass',{bearer})
        assert.equal(JSON.parse(map.text).features.length,5)
        const agent=await readWithAgent(server,id)
        assert.deepEqual(agent.nodes[0]?.overlays,[{kind:'dashboard'}])
        const queued=await server.post('/worlds/default/jobs',{type:'export-world',payload:{includeGeoPose:true}},{bearer})
        assert.equal(queued.status,202,queued.text.slice(0,180))
        const settled=await waitForJob(server,'default',queued.json<{jobId:string}>().jobId,{bearer})
        assert.equal(settled.status,'completed',settled.error ?? 'Expected a completed Place export')
        const place=await server.get('/worlds/default/export.glb',{bearer})
        assert.equal(place.status,200)
        const root=(await readScanGlb(place.body)).getRoot()
        assert.equal((root.getDefaultScene()!.getExtras().sceneGraph as SceneGraph).version,reviewed.version)
        assert.deepEqual(root.listNodes().find(n=>n.getExtras().sceneNodeId===id)?.getExtras().sceneState,{power:'unknown'})
        if(process.env.SCAN_TAG_RESULTS) {
          await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'place.glb'),place.body)
          await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'agent.json'),JSON.stringify(agent,null,2))
          await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'graph.json'),JSON.stringify(reviewed,null,2))
          await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'compass.geojson'),map.body)
        }
      }
      const model = await server.get(base+'/tagged.glb?includeGeoPose=1',{bearer})
      const geo = await server.get(base+'/objects.geojson',{bearer})
      assert.equal(model.status,200)
      assert.equal(geo.status,200,geo.text)
      const nodes = (await readScanGlb(model.body)).getRoot().listNodes()
      const tags = nodes.map(n=>n.getExtras()).filter(e=>e.derivedBy)
      if (reviewed) {
        const monitorId=reviewed.annotations[0]!.nodeId
        assert.deepEqual(tags.find(e=>e.thingId===monitorId)?.sceneState,{power:'unknown'})
        const scene=(await readScanGlb(model.body)).getRoot().getDefaultScene()!.getExtras().sceneGraph as SceneGraph
        assert.equal(scene.annotations[0]!.nodeId,monitorId)
        assert.equal(scene.annotations[0]!.stale,false)
        assert.equal(scene.version,reviewed.version)
      }
      if (evidence.objects.some((o:{cells5cm?:number[][]})=>o.cells5cm?.length)) {
        const points = nodes.find(n=>n.getName()==='point-cloud')!.getMesh()!.listPrimitives()[0]!
        const assignments = points.getAttribute('_SCAN_TAG')!
        assert.equal(assignments.getCount(),points.getAttribute('POSITION')!.getCount())
        assert(assignments.getArray()!.some(i=>i!==0))
      }
      const features = geo.json<{features:{id:string;properties:{earthPosition:unknown}}[]}>().features
      assert(tags.length>0)
      assert.equal(tags.length,features.length)
      for (const tag of tags) {
        assert(tag.earthPosition)
        assert.deepEqual(features.find(f=>f.id===tag.objectId)?.properties.earthPosition,tag.earthPosition)
      }
      console.log(tags.length,'tags agree across located GLB and GeoJSON')
      if (process.env.SCAN_TAG_RESULTS) {
        await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'synthetic-anchor.glb'),model.body)
        await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'synthetic-anchor.geojson'),geo.body)
      }
    }
    const tokens = await worldTokens(server,'default')
    const cases = JSON.parse(await fs.readFile(queries!,'utf8')) as {query:Query;truth:Pose[]}[]
    const before = await fs.readdir(folder)
    assert.equal((await server.post(path,{}, {bearer,token:tokens.editor})).status,403)
    assert.equal((await server.post(path,{}, {bearer,token:tokens.owner})).status,400)
    const rows = []
    for (const {query,truth} of cases) {
      const res = await fetch('http://127.0.0.1:'+server.port+path+'?token='+encodeURIComponent(tokens.owner!),{
        method:'POST',headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},body:JSON.stringify(query),
        signal:AbortSignal.timeout(75000),
      })
      const text = await res.text()
      assert.equal(res.status,200,text+' '+server.log().slice(-250))
      assert.equal(res.headers.get('cache-control'),'private, no-store')
      const answer = JSON.parse(text)
      assert(!text.includes('base64'))
      if (answer.outcome==='accepted') {
        assert.equal(!!answer.earthPosition,!!masks)
        if (masks) {
          assert(Math.abs(answer.earthPosition.lat-1)<.0001 && Math.abs(answer.earthPosition.lng-1)<.0001)
          assert.equal(answer.earthPosition.height,null)
          assert.equal(answer.trackingToScene.length,16)
          const request={scanId,requestId:answer.requestId,epoch:query.epoch,scanToScene:answer.provenance.scanToScene,
            timestamps:query.frames.map(f=>f.timestampMs)}
          const inverse=sceneToTracking(answer,request)
          assert(inverse)
          const here=transformPoint(inverse,transformPoint(request.scanToScene,answer.pose.position))
          const at=query.frames.at(-1)!.devicePose.position
          assert(Math.hypot(here.x-at.x,here.y-at.y,here.z-at.z)<1e-5)
          assert.equal(sceneToTracking(answer,{...request,epoch:request.epoch+1}),null)
          assert.equal(sceneToTracking(answer,{...request,scanId:'other'}),null)
        }
        const {position:p,rotation:r} = truth.at(-1)!
        const measured = answer.pose.position
        const errorM = Math.hypot(measured.x-p.x,measured.y-p.y,measured.z-p.z)
        const angleDeg = rotationAngleDeg(answer.pose.rotation,r)
        assert(errorM<0.5 && angleDeg<10)
        rows.push({answer,errorM,angleDeg})
      } else rows.push({answer})
    }
    assert.deepEqual(await fs.readdir(folder),before)
    assert(!server.log().includes(cases[0]!.query.frames[0]!.image.base64.slice(0,100)))
    if (process.env.SCAN_TAG_RESULTS) await fs.writeFile(join(process.env.SCAN_TAG_RESULTS,'localization.json'),JSON.stringify(rows,null,2))
    const passed=rows.filter(r=>r.errorM!==undefined)
    console.log('Accepted',passed.length,'of',cases.length,'RGB-D pairs')
    assert(passed.length>=4)
  } finally { await server.stop() }
})

for (const real of [false, true]) {
  test(real ? 'TUM RGB-D through queue, tagged scan and Place GLBs' : 'tagged GLB checks access, transfers sidecar evidence, and excludes stale poses', {
    skip: real && !fixture && 'Set SCAN_TAG_TEST_DIR to prepared TUM evidence',
  }, async () => {
    const generator = real && process.env.SCAN_MESH_TEST_ENGINE
    const workers: Record<string, string> = {}
    if (generator) {
      for (const [key, value] of Object.entries(process.env)) {
        if (value && /^(SCAN_MESH_(SAM3D|HUNYUAN|TRELLIS2|DIRECT3D)_(ROOT|PYTHON)|HF_HOME|TORCH_HOME|CUDA_VISIBLE_DEVICES|CUDA_HOME|LD_LIBRARY_PATH)$/.test(key)) workers[key] = value
      }
    }
    const server = await startServer({
      ...SIGN_IN_ON, ...workers, OMP_NUM_THREADS: '4',
      ...(real ? { GROUNDED_SAM2_PYTHON: process.env.GROUNDED_SAM2_PYTHON ?? '', SCAN_TAGS_PYTHON: process.env.SCAN_TAGS_PYTHON ?? '' } : {}),
    })
    try {
      const auth = { bearer: await companionSession() }
      const opened = await server.post('/sessions', {}, auth)
      assert.equal(opened.status, 201, opened.text)
      const { sessionId } = opened.json<{sessionId: string}>()
      const folder = join(server.sessionsDir, sessionId)
      const filename = await upload(server, sessionId, auth.bearer, real ? fixture : undefined)
      const scanId = scanIdFor(filename)
      const path = '/worlds/default/scans/' + scanId + '/tagged.glb'
      const world = (await server.get('/worlds/default', auth)).json<{scans: ScanManifest[]}>()
      const scan = world.scans.find(s => s.scanId === scanId)!
      assert.equal(scan?.sessionId, sessionId)
      assert([401,403].includes((await server.get(path)).status))
      assert.equal((await server.get('/worlds/default/scans/nonexistent/tagged.glb', auth)).status, 404)
      assert.equal((await server.get('/scans/' + filename + '/floor-plan.ifc')).status, 401)
      const masks = join(folder, 'grounded-sam2.json')
      async function job(type: string, payload: Record<string,unknown>) {
        const reply = await server.post('/worlds/default/jobs', { type, scanId, payload }, auth)
        assert.equal(reply.status, 202, reply.text)
        const task = await waitForJob(server, 'default', reply.json<{jobId:string}>().jobId,
          { ...auth, timeoutMs: type === 'object-mesh' && generator ? 1500000 : 600000 })
        assert.equal(task.status, 'completed', JSON.stringify(task) + server.log())
        return task
      }
      if (real) {
        const dir = join(fixture!, 'sess-desk')
        const records = (await fs.readFile(join(dir, 'keyframes.jsonl'), 'utf8')).trim().split('\n')
        for (const [index, line] of records.entries()) {
          const { file, depth, ...meta } = JSON.parse(line)
          const form = new FormData()
          form.append('image', new Blob([new Uint8Array(await fs.readFile(join(dir, file)))], {type:'image/jpeg'}), file)
          form.append('meta', JSON.stringify({ ...meta, timestamp: index*3000, index }))
          form.append('depth', new Blob([new Uint8Array(await fs.readFile(join(dir, depth.file)))]), 'samples.depth')
          form.append('depthMeta', JSON.stringify({ ...depth, schema: 1, invalid: 0 }))
          const sent = await server.request('POST', '/sessions/' + sessionId + '/keyframes', { ...auth, body: form })
          assert.equal(sent.status, 200, sent.text)
          assert(!sent.json<{depthDropped?:string}>().depthDropped, sent.text)
        }
        const task = await job('grounded-sam2', { maxFrames: 7, threshold: 0.3, prompt: 'monitor, keyboard, mouse, chair, bottle, cup, desk, plant' })
        assert.equal(task.artifacts?.[0]?.type, 'grounded-sam2-output', JSON.stringify(task))
      } else {
        const file = 'kf-00000.jpg'
        const line = JSON.stringify({ file, epoch: 0, timestamp: 435 })
        const recordSha256 = createHash('sha256').update(line).digest('hex')
        await fs.writeFile(join(folder, 'keyframes.jsonl'), line + '\n')
        await fs.writeFile(masks, JSON.stringify({
          scanId, sessionId, engine: 'grounded-sam2', models: { example: '1' },
          frames: [{ file, recordSha256, sha256: 'a'.repeat(64), depthSha256: 'b'.repeat(64), width: 640, height: 480, epoch: 0,
            instances: [{ label: 'plant', areaPx: 100, bboxPx: [0,0,9,9], review: [], predictedIoU: 0.94,
              detectorScore: 0.8, depthCoverage: 0.7, depthSamples: 70, medianDepthM: 1.2, maskPng: 'NO_MASK_IN_GLB',
              biology: { candidates: [{ label: 'aloe vera', cosine: 0.72, privateData: 'unsafe' }] } }] }],
          objects: [{ label: 'plant', worldPos: { x: 1, y: 0, z: -2 }, visibleSizeM: { x: 0.3, y: 0.2, z: 0 },
            views: { [file]: 0 }, confidence: 0.8 }],
        }))
      }
      const evidence = JSON.parse(await fs.readFile(masks, 'utf8'))
      if (!real) {
        const wildlife = structuredClone(evidence)
        wildlife.engine = 'megadetector-sam2'
        wildlife.threshold = 0.35
        wildlife.frames[0].instances[0].detectorBoxPxXYWH = [1,2,12,14]
        wildlife.frames[0].instances[0].label = 'animal'
        wildlife.frames[0].instances[0].biology.candidates[0].label = 'squirrel'
        wildlife.objects[0].label = 'animal'
        await fs.writeFile(join(folder, 'megadetector-sam2.json'), JSON.stringify(wildlife))
        const url = '/sessions/' + sessionId + '/megadetector-sam2.json'
        assert.equal((await server.get(url)).status, 401)
        assert.equal((await server.get(url, { token: 'a-place-link' })).status, 401)
        const result = await server.get(url, auth)
        assert.equal(result.status, 200)
        assert.equal(result.headers.get('cache-control'), 'private, no-store')
        assert.deepEqual(JSON.parse(result.text), wildlife)
      }
      const count = evidence.objects.length + (real ? 0 : 1)
      assert(count > 0)
      const list = path.replace('tagged.glb', 'mesh-inputs')
      assert([401,403].includes((await server.get(list)).status))
      const response = await server.get(list, auth)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      const inputs = response.json<{engines: string[]; inputs: {objectId:string; label:string; views:number}[]}>()
      assert(inputs.engines.includes('observed'))
      assert(!/maskPng|sessionId|imageSha256|must stay private/.test(response.text))
      if (!real) {
        const payload = {engine:'observed', objectId:'rgbd-' + '0'.repeat(24)}
        const submit = (fields: Record<string,unknown>) =>
          server.post('/worlds/default/jobs', {type:'object-mesh', scanId, payload:fields}, auth)
        assert.equal((await submit({...payload, root:'/tmp'})).status, 400)
        const reply = await submit(payload)
        assert.equal(reply.status, 202, reply.text)
        const task = await waitForJob(server, 'default', reply.json<{jobId:string}>().jobId, auth)
        assert.equal(task.status, 'failed')
        assert.match(task.error ?? '', /No current RGB-D evidence/)
        assert(!task.artifacts?.length)
      }
      if (real) {
        const monitor = inputs.inputs.find(x => x.views > 1 && x.label === 'monitor')
        assert(monitor)
        const task = await job('object-mesh', {objectId:monitor.objectId, engine:'observed'})
        const url = task.artifacts?.[0]?.url
        assert(url && task.artifacts?.[0]?.type === 'object-mesh-glb')
        assert.equal((await server.get(url)).status, 401)
        const file = await server.get(url, auth)
        assert.equal(file.status, 200)
        const doc = (await readScanGlb(file.body)).getRoot()
        const meta = doc.getDefaultScene()!.getExtras().companionScan as Record<string, unknown>
        assert.equal(meta.objectId, monitor.objectId)
        assert.equal(meta.basis, 'visible-depth')
        assert.equal(meta.partial, true)
        assert.equal(meta.collision, false)
        assert.equal(meta.frame, 'scan')
        assert.equal(meta.supportingViews, monitor.views)
        const view = meta.observation as {keyframe:string; depthSamples:number; visibleSizeM:{x:number}}
        assert.match(view.keyframe, /^kf-\d{5}\.jpg$/)
        assert(view.depthSamples >= 24 && view.visibleSizeM.x > 0)
        assert(!JSON.stringify(meta).includes('maskPng'))
        assert.equal(doc.listMeshes()[0]!.listPrimitives()[0]!.getIndices()!.getCount(), Number(meta.triangles)*3)
        assert(Number(meta.triangles) > 0)
        assert.equal(doc.listTextures().length, 0)
        assert.deepEqual(JSON.parse(await fs.readFile(masks,'utf8')), evidence)
        if (process.env.SCAN_TAG_RESULTS) await fs.writeFile(join(process.env.SCAN_TAG_RESULTS, 'monitor.glb'), file.body)
        // Explicit opt-in for an operator with the upstream environment and authorized weights.
        if (generator) {
          assert(generator !== 'observed' && inputs.engines.includes(generator), 'Requested generator must be configured')
          const generated = await job('object-mesh', {objectId:monitor.objectId, engine:generator})
          const asset = generated.artifacts?.[0]?.url
          assert(asset && asset !== url)
          const download = await server.get(asset, auth)
          assert.equal(download.status, 200)
          const mesh = (await readScanGlb(download.body)).getRoot()
          const info = (mesh.getDefaultScene() ?? mesh.listScenes()[0])!.getExtras().companionScan as Record<string,unknown>
          assert.equal(info.objectId, monitor.objectId)
          assert.equal(info.maskSha256, meta.maskSha256)
          assert.equal(info.engine, generator)
          assert.equal(info.basis, 'generated')
          const placed = (info.placement as {accepted: boolean}).accepted
          assert.deepEqual([info.frame, info.scaleKind], placed ? ['scan','estimated-metric'] : ['object','unknown'])
          assert.equal(info.collision, false)
          assert.equal(info.reviewRequired, true)
          assert(Number(info.triangles) > 0)
          assert.deepEqual(JSON.parse(await fs.readFile(masks, 'utf8')), evidence)
          if (process.env.SCAN_TAG_RESULTS) await fs.writeFile(join(process.env.SCAN_TAG_RESULTS, generator + '.glb'), download.body)
        }
      }
      const single = await server.get(path, auth)
      assert.equal(single.status, 200, single.text.slice(0, 200))
      assert.equal(single.headers.get('cache-control'), 'private, no-store')
      await job('export-world', {})
      const place = await server.get('/worlds/default/export.glb', auth)
      assert.equal(place.status, 200)
      const ids = new Set()
      for (const [mode, reply] of [['scan', single], ['place', place]] as const) {
        const model = (await readScanGlb(reply.body)).getRoot()
        const tags = model.listNodes().filter(n => n.getExtras().derivedBy)
        assert.equal(tags.length, count, JSON.stringify(model.listNodes().map(n=>n.getExtras().scanTags)))
        assert.equal(model.getDefaultScene()?.getExtras().frame, mode)
        assert.equal(new Set(tags.map(n=>n.getExtras().objectId)).size, count)
        for (const node of tags) {
          const extras = node.getExtras()
          assert.equal(node.getMesh()?.getExtras().collision, false)
          assert.equal(extras.collision, false)
          assert.equal(extras.scanId, scanId)
          assert.deepEqual(extras.sourceScanIds, [scanId])
          assert.equal(extras.reviewRequired, true)
          if (mode === 'scan') ids.add(extras.objectId)
          else assert(ids.has(extras.objectId))
        }
        const text = JSON.stringify(model.listNodes().map(n=>n.getExtras()))
        assert(!/maskPng|NO_MASK_IN_GLB|unsafe|must stay private/.test(text))
        assert(text.includes('"roomName":"Desk"'))
        if (!real) {
          assert(text.includes('aloe vera'))
          const animal = tags.find(n => n.getExtras().temporalScope === 'sighting')!.getExtras()
          assert.equal(animal.derivedBy, 'megadetector-sam2')
          assert(text.includes('"threshold":0.35') && text.includes('"detectorBoxPxXYWH":[1,2,12,14]'))
          assert(text.includes('squirrel') && text.includes('"timestamp":435'))
          assert(text.includes('"wildlife":') && text.includes('"masks":'))
          assert.deepEqual(tags[0]!.getTranslation(), [1,0,-2])
        } else {
          const root = model.listNodes().find(n => n.getExtras().scanTags)!
          const summary = root.getExtras().scanTags as { masks: { placed: number; total: number; cameraToScan: Record<string, unknown> } }
          assert(summary.masks.total > summary.masks.placed && summary.masks.placed >= tags.length)
          assert(Object.keys(summary.masks.cameraToScan).length >= 2)
          const cloud = model.listNodes().find(n => n.getName() === 'point-cloud')!.getMesh()!.listPrimitives()[0]!
          const indices = cloud.getAttribute('_SCAN_TAG')!
          assert.equal(indices.getCount(), cloud.getAttribute('POSITION')!.getCount())
          const table = model.listNodes().find(n => n.getExtras().pointTags)!.getExtras().pointTags as {
            assigned: number; total: number; objectIds: string[]
          }
          assert(table.assigned > 0 && table.assigned < table.total)
          const owners = Array.from(indices.getArray()!).filter(i => i !== 0)
          assert.equal(owners.length, table.assigned)
          for (const i of new Set(owners)) assert(ids.has(table.objectIds[i]))
          console.log(mode, table.assigned, 'of', table.total, 'points matched')
          if (process.env.SCAN_TAG_RESULTS) await fs.writeFile(join(process.env.SCAN_TAG_RESULTS, mode + '.glb'), reply.body)
        }
      }
      if (real) {
        console.log('Round-tripped ' + count + ' candidate tags on seven TUM frames')
        if (process.env.SCAN_TAG_RESULTS) {
          const dest = join(process.env.SCAN_TAG_RESULTS, 'masks.json')
          await fs.copyFile(join(folder, 'keyframes.jsonl'), dest + '.keyframes.jsonl')
          await fs.copyFile(masks, dest)
        }
      }
      await fs.writeFile(join(folder, 'keyframes.jsonl'), '{}\n')
      const stale = await readScanTags(join(server.scansDir, filename.slice(0,-4)), scan, folder)
      assert.equal(stale.candidates.length, 0)
      assert(stale.warnings.length)
    } finally { await server.stop() }
  })
}
