// Run the client GLB and its actual JSON sidecar through the same HTTP handlers
// as a normal upload. A fresh authenticated Place per environment prevents two
// scenes with the same artificial origin from merging. No remote credentials.
import assert from 'node:assert/strict'
import { companionSession, SIGN_IN_ON, startServer, waitForJob, worldTokens } from '../tests/unit/server/server_core_harness.ts'
import { readScanGlb } from '../server/world_export.ts'
import { sceneEarthFrame, earthToScene } from '../src/world/scan-geo.ts'

const xyz = p => [p.x, p.y, p.z]
const distance = (a,b) => Math.hypot(...a.map((v,i) => v - b[i]))
const toleranceM = .002

export async function withServer(run, expectedCount = 15, memory = null) {
  const timeoutMs = process.env.CI ? 120000 : 300000
  const server = await startServer({...SIGN_IN_ON, LISTEN_HOST:'127.0.0.1',
    ...(memory ? {CI_SERVER_URL:'http://127.0.0.1:'+memory.port+'/api',CI_SERVER_TOKEN:'fixture-only'} : {})}, undefined, {requestTimeoutMs: timeoutMs})
  const seen = new Set()
  try {
    const owner = {bearer: await companionSession(), headers:{connection:'close'}}
    async function request(method, path, json, status = 200) {
      const res = await server.request(method, path, { ...owner, ...(json ? {json} : {}) })
      assert.equal(res.status, status, method + ' ' + path + ' ' + res.text.slice(0,240))
      return res.json()
    }
    await run(async ({env,glb,metadata}) => {
      assert.ok(!seen.has(env.name), 'Repeated environment ' + env.name)
      console.log(env.name, 'checking upload, review and Place export')
      assert.equal(metadata.simulated, true)
      const { projectId } = await request('POST','/projects',{name:env.title,placeType:'room'},201)
      const { sessionId } = await request('POST','/sessions',{},201)
      const {lat,lon:lng,altitude} = env.origin
      // All geographic fields live in the temporary server, never in a phone's Place list.
      const georeference = {
        origin:{lat,lng,altitudeM:altitude,accuracyM:4},heightDatum:'ellipsoid',
        bearingDeg:180,bearingAccuracyDeg:5,convention:2,datum:'WGS84',
        source:'map-click',registeredAt:new Date().toISOString(),anchorRef:null,
      }
      await request('PUT','/projects/'+projectId+'/georeference',{georeference,expectedVersion:0})
      const body = new FormData()
      body.append('file',new Blob([glb],{type:'model/gltf-binary'}),env.name+'.glb')
      body.append('metadata',JSON.stringify({
        ...metadata,sessionId,projectId,geoLat:lat,geoLng:lng,geoAltitudeM:altitude,geoBearing:180,
        geoBearingReference:'true',geoAccuracy:4,geoFixedAt:new Date().toISOString(),
      }))
      const response = await server.request('POST','/upload-scan',{...owner,body})
      assert.equal(response.status,200,env.name+' '+response.text.slice(0,200))
      const { filename } = response.json()
      assert.equal(typeof filename, 'string')
      const original = await server.get('/scans/' + encodeURIComponent(filename), owner)
      assert.equal(original.status, 200)
      assert.ok(glb.equals(original.body), env.name + ' uploaded GLB bytes changed')

      const project = await request('GET', '/projects/' + projectId + '/world')
      assert.equal(project.scans.length, 1)
      const [scan] = project.scans
      assert.equal(scan.filename, filename)
      assert.equal(scan.sessionId, sessionId)
      const slug = project.shareSlug
      const path = '/worlds/'+slug
      const graphPath = path+'/scene-graph'
      const anchor = {lat,lng,height:{datum:'ellipsoid',heightM:altitude},headingDeg:0,accuracyM:4,headingAccuracyDeg:5,source:'map-click'}
      await request('PUT',path+'/scans/'+project.scans[0].scanId+'/geo-pose',{expectedRevision:0,anchor})
      const world = await request('GET',path)
      const frame = sceneEarthFrame(world)
      assert.ok(frame.ok)
      const viewer = (await worldTokens(server,slug)).viewer
      assert.ok(viewer)
      // Read the stored sidecar through the normal inventory projection. This is independent
      // of the GLB tags, so a lost or unparseable upload sidecar cannot pass on geometry alone.
      const inventory = await server.get(path + '/inventory', { bearer: viewer })
      assert.equal(inventory.status, 200)
      const { rows, worldId, count } = inventory.json()
      assert.equal(worldId, world.worldId)
      assert.equal(count, env.objects.length)
      assert.equal(rows.length, env.objects.length, env.name + ' inventory count')
      for (const obj of env.objects) {
        const tag = rows.find(row => row.id === scan.scanId + ':' + obj.objectId + ':lod')
        assert.equal(tag?.label, obj.label, env.name + ' missing inventory tag ' + obj.objectId)
        assert.equal(tag.scanId, scan.scanId)
        assert.equal(tag.confidence, env.room ? 1 : obj.confidence)
        assert.ok(tag.position && distance(xyz(tag.position), obj.position) < toleranceM, env.name + ' inventory drift ' + obj.objectId)
      }

      async function projection() {
        const result = await server.get(graphPath+'?projection=compass',{bearer:viewer,headers:{connection:'close'}})
        assert.equal(result.status,200)
        return result.json()
      }
      let graph = await request('GET',graphPath)
      assert.equal(graph.nodes.length,env.objects.length,env.name+' graph')
      assert.equal((await projection()).features.length,0,'Unconfirmed objects leaked to Compass')
      // Background optimization can finish between two requests. On conflict,
      // re-read the graph and check the exact observation before confirming it.
      for (const obj of env.objects) {
        for (let tries = 0; ; tries++) {
          const node = graph.nodes.find(n => n.observations.some(o => o.objectId === obj.objectId))
          assert.equal(node?.label,obj.label,env.name+' '+obj.objectId)
          assert.ok(distance(xyz(node.position),obj.position)<toleranceM,env.name+' graph drift')
          const result = await server.post(graphPath,{
            op:'confirm',id:node.id,expectedVersion:graph.version,expectedRevision:graph.revision,
          },owner)
          if (result.status === 409 && tries < 3) {
            graph = await request('GET',graphPath)
            continue
          }
          assert.equal(result.status,200,result.text.slice(0,200))
          graph = result.json()
          break
        }
      }
      const job = await request('POST', path + '/jobs', { type: 'export-world', payload: { includeGeoPose: true } }, 202)
      const settled = await waitForJob(server, slug, job.jobId, { token: viewer, timeoutMs })
      assert.equal(settled.status, 'completed', settled.error)
      const place = await server.get(path + '/export.glb', { bearer: viewer })
      assert.equal(place.status, 200)
      const root = (await readScanGlb(place.body)).getRoot()
      const scene = root.getDefaultScene().getExtras()
      assert.equal(scene.scanCount, 1)
      assert.deepEqual(scene.missingScans, [])
      const nodes = root.listNodes()
      assert.ok(nodes.some(n => n.getExtras().scanId === scan.scanId && n.getExtras().filename === filename))
      assert.ok(nodes.some(n => n.getExtras().type === 'xr_mesh' && n.getMesh()), env.name + ' missing room surface')
      const tags = nodes.filter(n => n.getExtras().objectId || n.getExtras().thingId)
      assert.equal(tags.length, env.objects.length, env.name + ' exported tag count')
      const actual = await projection()
      const exportedGraph = root.getDefaultScene().getExtras().sceneGraph
      if (env.objects.length) {
        assert.equal(exportedGraph.version,actual.version)
      } else {
        // An empty control has no confirmation edits to persist a scene graph.
        assert.equal(exportedGraph, undefined)
        assert.ok(root.listNodes().some(n => n.getExtras().type === 'xr_mesh'))
        assert.ok(!root.listNodes().some(n => n.getExtras().objectId || n.getExtras().thingId))
      }
      assert.equal(actual.type,'FeatureCollection')
      assert.equal(actual.features.length,env.objects.length)
      const unique = new Set()
      for (const obj of env.objects) {
        // A new world mints a new Thing. Join the original observation to that
        // Thing through the exported GLB, rather than matching by label.
        const node = root.listNodes().find(n => n.getExtras().objectId === obj.objectId)
        assert.ok(node,env.name+' lost object '+obj.objectId)
        const extras = node.getExtras()
        assert.equal(extras.label,obj.label)
        assert.equal(extras.confidence,env.room ? 1 : obj.confidence)
        if (env.room) assert.equal(extras.simulatorAnchor?.key,obj.anchor)
        else assert.equal(extras.mask?.sha256, obj.maskSha256)
        assert.equal(extras.placement,obj.placement)
        assert.ok(extras.thingId && !unique.has(extras.thingId))
        unique.add(extras.thingId)
        const feature = actual.features.find(f => f.id === extras.thingId)
        assert.equal(feature?.properties.thingId,extras.thingId)
        assert.equal(feature.properties.name,obj.label)
        assert.equal(feature.properties.approximate,true)
        assert.equal(feature.geometry.type,'Point')
        const [lng,lat,heightM] = feature.geometry.coordinates
        assert.ok([lng,lat,heightM].every(Number.isFinite))
        const point = earthToScene(frame.frame,{lat,lng,height:{heightM,datum:'ellipsoid'}},0)
        const worldPosition = node.getWorldTranslation()
        assert.ok(distance(worldPosition,obj.position)<toleranceM,env.name+' GLB drift')
        assert.ok(distance(worldPosition,xyz(point))<toleranceM,env.name+' Compass projection drift')
      }
      if (memory) {
        const body = {expectedRevision:graph.revision,expectedVersion:actual.version}
        const route = graphPath+'/publish'
        const denied = await server.post(route,body,{bearer:viewer})
        assert.ok([401,403].includes(denied.status),'Viewer published a Place')
        await request('POST',route,{...body,expectedVersion:'obsolete'},409)
        const receipt = await request('POST',route,body)
        assert.equal(receipt.objects,env.objects.length)
        assert.equal(receipt.simulated,true)
        assert.deepEqual(await request('POST',route,body),receipt,'Retry created a duplicate')
        const thingIds = Object.fromEntries(tags.map(node => {
          const { objectId, thingId } = node.getExtras()
          return [objectId, thingId]
        }))
        await memory.verify(receipt, actual, env, thingIds)
      }
      seen.add(env.name)
    })
    assert.equal(seen.size,expectedCount,'Every simulation environment must reach the server and Place export')
  } finally {
    await server.stop()
  }
}
