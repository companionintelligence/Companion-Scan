// Run the client GLB and its actual JSON sidecar through the same HTTP handlers
// as a normal upload. A fresh authenticated Place per environment prevents two
// scenes with the same artificial origin from merging. No remote credentials.
import assert from 'node:assert/strict'
import { companionSession, SIGN_IN_ON, startServer, waitForJob, worldTokens } from '../tests/unit/server/server_core_harness.ts'
import { readScanGlb } from '../server/world_export.ts'
import { sceneEarthFrame } from '../src/world/scan-geo.ts'

const xyz = p => [p.x, p.y, p.z]
const distance = (a,b) => Math.hypot(...a.map((v,i) => v - b[i]))
const toleranceM = .002

export async function withServer(run, expectedCount = 15) {
  const timeoutMs = process.env.CI ? 120000 : 300000
  const server = await startServer({ ...SIGN_IN_ON, LISTEN_HOST: '127.0.0.1' })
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
      console.log(env.name, 'checking upload, inventory and Place export')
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
      const path = '/worlds/' + slug
      const anchor = { lat, lng, height: { datum: 'ellipsoid', heightM: altitude }, headingDeg: 0, accuracyM: 4, headingAccuracyDeg: 5, source: 'map-click' }
      await request('PUT', path + '/scans/' + scan.scanId + '/geo-pose', { expectedRevision: 0, anchor })
      const world = await request('GET', path)
      assert.ok(sceneEarthFrame(world).ok, env.name + ' missing synthetic reference frame')

      // Read the stored sidecar through the normal inventory projection. This is independent
      // of the GLB tags, so a lost or unparseable upload sidecar cannot pass on geometry alone.
      const { viewer } = await worldTokens(server, slug)
      assert.ok(viewer)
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
      for (const obj of env.objects) {
        const node = tags.find(n => n.getExtras().objectId === obj.objectId)
        assert.ok(node, env.name + ' lost object ' + obj.objectId)
        const extras = node.getExtras()
        assert.equal(extras.thingId, obj.id)
        assert.equal(extras.label, obj.label)
        assert.equal(extras.confidence, env.room ? 1 : obj.confidence)
        if (env.room) assert.equal(extras.simulatorAnchor?.key, obj.anchor)
        else assert.equal(extras.mask?.sha256, obj.maskSha256)
        assert.equal(extras.placement, obj.placement)
        assert.ok(distance(node.getWorldTranslation(), obj.position) < toleranceM, env.name + ' GLB drift ' + obj.objectId)
      }
      seen.add(env.name)
    })
    assert.equal(seen.size,expectedCount,'Every simulation environment must reach the server and Place export')
  } finally {
    await server.stop()
  }
}
