import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Document, NodeIO } from '@gltf-transform/core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { handleAgentMcpRequest, type PlaceSource } from '../../../server/agent_mcp/mcp_server.ts'
import { identityMatrix } from '../../../src/world/geo.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'

async function model(offset = .05, shifted = false, registered = false, only?: 'planes' | 'points') {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene().setExtras({frameEpochs:{mixedEpochs:shifted}})
  doc.getRoot().setDefaultScene(scene)
  function layer(type: string, xyz: number[], mode: 0 | 4) {
    const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array(xyz)).setBuffer(buffer)
    const mesh = doc.createMesh().addPrimitive(doc.createPrimitive().setMode(mode).setAttribute('POSITION', pos))
    scene.addChild(doc.createNode('private-name').setExtras(registered && mode === 0 ? {source:'registered depth'} : {type, semanticLabel:'ceiling', planeId:'private-id'}).setMesh(mesh))
  }
  if (only !== 'points') layer('xr_plane', [0,2,0, 1,2,0, 1,2,1, 0,2,0, 1,2,1, 0,2,1], 4)
  if (only !== 'planes') layer('lidar_depth_points', [.2,2+offset,.2, .9,2,.9, .8,2,.8], 0)
  return new NodeIO().writeBinary(doc)
}

async function setup() {
  const data = { bytes: await model(), previous: await model(.09), grant: true, current: true, changed: false, reads: 0 }
  const walks = ['old','new'].map((scanId,i) => ({scanId, filename: scanId+'.glb', scaleKind:'metric',
    calibrationMethod:'two-point-ground', calibrationFrameId:'room', calibrationStatus:'verified', calibrationToleranceM:.01,
    sessionId:'session-'+scanId, calibratedLocalToWorld:identityMatrix(),
    calibrationCheckedBy:'constellation', calibrationFitPointsUsed:3, calibrationFitRmsM:.002, calibrationFitMaxM:.003,
    localToWorld:identityMatrix(), areaId:'office', capturedAt:'2026-12-0'+(1+i)+'T00:00:00Z'} as ScanManifest))
  const world = {shareSlug:'lab', scans:walks} as WorldProject
  const source: PlaceSource = {
    places: async () => [world], keyExpiresAt: () => null, areas: async () => [], palette:async () => null,
    photo: async () => null, modelLinks: async () => [], scans: async () => walks.map(scan => ({scan, meta:{}})),
    hasSpatialGrant: w => w === world && data.grant,
    observationsCurrent: async (w, _, required) => w === world && !!required && data.current,
    scanModels: async () => walks.map((scan,i) => {
      const bytes = i === 0 ? data.previous : data.bytes
      return { scan, bytes:bytes.length, read: async () => {
        data.reads++
        return data.changed && data.reads > 1 ? new Uint8Array(bytes.length) : bytes
      }}
    }), redact:async v=>v,
  }
  async function connect(factsOnly = false, scoped = true) {
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
      fetch: (url, init) => handleAgentMcpRequest(new Request(url,init),{source, scoped, factsOnly, photos:false, version:'test'}),
    })
    const client = new Client({name:'surface-check',version:'1'})
    await client.connect(transport)
    return client
  }
  const client = await connect()
  const call = (name: string, args = {}) => client.callTool({name, arguments: {place:'lab', scan:'new', ...args}})
  return {data, client, call, connect, walks}
}

test('MCP reports both directions, pages the exact revision and never sends raw labels, nodes or media', async t => {
  const {client,call,data} = await setup()
  t.after(() => client.close())
  const listed = (await client.listTools()).tools
  for (const name of ['evaluate_fit','inspect_deviation','next_best_view']) {
    const tool = listed.find(x => x.name === name)!
    assert.ok(tool.outputSchema && tool.annotations?.readOnlyHint)
  }
  const result = await call('evaluate_fit')
  assert.ok(!result.isError,JSON.stringify(result.content))
  const summary = result.structuredContent as {observation:{count:number,within:number,p95:{value:number}},revision:string,target:{state:string}}
  assert.equal(summary.observation.count,3)
  assert.equal(summary.observation.within,2)
  assert.equal(summary.observation.p95.value,.05)
  assert.equal(summary.target.state,'unsupported')
  const next = await call('next_best_view',{revision:summary.revision})
  assert.deepEqual((next.structuredContent as typeof summary).target,summary.target)
  const first = await call('inspect_deviation',{direction:'observation',limit:1,revision:summary.revision})
  assert.match(JSON.stringify(first.structuredContent),/"state":"deviation"/)
  assert.doesNotMatch(JSON.stringify([first,result,next]), /private-|\.glb|image\/jpeg/)
  assert.ok((await call('inspect_deviation',{offset:1})).isError)
  assert.ok(!(await call('inspect_deviation',{offset:1,revision:summary.revision})).isError)
  assert.ok((await call('evaluate_fit',{toleranceMm:40,revision:summary.revision})).isError)
  data.bytes = await model(.04)
  assert.ok((await call('next_best_view',{revision:summary.revision})).isError)
})

test('no access for facts, unscoped keys, revoked grants, mixed epochs, changed files or unconfirmed scale', async t => {
  const {client,call,connect,data,walks} = await setup()
  t.after(() => client.close())
  for (const c of [await connect(true),await connect(false,false)]) {
    assert.ok(!(await c.listTools()).tools.some(tool => tool.name === 'evaluate_fit'))
    await c.close()
  }
  data.grant = false
  assert.ok((await call('evaluate_fit')).isError)
  data.grant = true
  assert.ok((await call('evaluate_fit',{place:'other'})).isError)
  walks[1]!.scaleKind = 'arbitrary'
  assert.ok((await call('evaluate_fit')).isError)
  assert.equal(data.reads,0)
  walks[1]!.scaleKind = 'metric'
  data.changed = true
  assert.ok((await call('evaluate_fit')).isError)
  data.changed = false
  data.current = false
  assert.ok((await call('evaluate_fit')).isError)
  data.current = true
  data.bytes = await model(.05,true)
  assert.ok((await call('evaluate_fit')).isError)
})

test('cross-visit check transforms previous planes into the latest scan and gates alignment', async t => {
  const {client,call,walks} = await setup()
  t.after(() => client.close())
  await client.listTools()
  const compare = () => call('evaluate_fit',{earlierScan:'old'})
  walks[0]!.localToWorld[13]=.05
  walks[0]!.calibratedLocalToWorld![13]=.05
  const answer = await compare()
  assert.ok(!answer.isError,JSON.stringify(answer.content))
  assert.equal((answer.structuredContent as {observation:{within:number}}).observation.within,1)
  walks[0]!.calibrationToleranceM = .04
  assert.ok((await compare()).isError)
  walks[0]!.calibrationToleranceM = .01
  walks[0]!.calibrationFrameId = 'other'
  assert.ok((await compare()).isError)
  walks[0]!.calibrationFrameId = 'room'
  walks[0]!.placementStale = true
  assert.ok((await compare()).isError)
})

test('registered depth only is usable while a person capture is excluded', async t => {
  const {client,call,data,walks} = await setup()
  t.after(() => client.close())
  data.bytes = await model(.05,false,true)
  walks[1]!.source = 'person-capture'
  assert.ok((await call('evaluate_fit')).isError)
  assert.equal(data.reads,0)
  walks[1]!.source = 'session-stream'
  const result = await call('evaluate_fit')
  assert.ok(!result.isError,JSON.stringify(result.content))
  assert.equal((result.structuredContent as {observation:{within:number}}).observation.within,2)
})

test('fit compares a planes-only reference to a depth-only return without weakening same-visit checks', async t => {
  const { client, call, data } = await setup()
  t.after(() => client.close())
  data.previous = await model(.05, false, false, 'planes')
  data.bytes = await model(.05, false, true, 'points')
  assert.ok((await call('evaluate_fit')).isError)
  assert.ok((await call('evaluate_fit', {scan:'old'})).isError)
  const result = await call('evaluate_fit', {earlierScan:'old'})
  assert.ok(!result.isError, JSON.stringify(result.content))
  const fit = result.structuredContent as {source:string, observation:{within:number}, revision:string}
  assert.equal(fit.source, 'Registered depth')
  assert.equal(fit.observation.within, 2)
  data.previous = await model(.05, true, false, 'planes')
  assert.ok((await call('inspect_deviation', {earlierScan:'old', revision:fit.revision})).isError)
})

test('cross-visit checks require distinct walks and position evidence for both before reading geometry', async t => {
  const { client, call, data, walks } = await setup()
  t.after(() => client.close())
  const compare = () => call('evaluate_fit', {earlierScan:'old'})
  for (const scan of walks) {
    for (const invalid of [
      {sessionId:null}, {sessionId:' '}, {calibratedLocalToWorld:undefined},
      {calibrationCheckedBy:undefined}, {calibrationCheckedBy:'separation'},
      {calibrationFitPointsUsed:2}, {calibrationFitPointsUsed:3.5},
      {calibrationFitRmsM:undefined}, {calibrationFitRmsM:-.01}, {calibrationFitRmsM:NaN},
      {calibrationFitRmsM:.25}, {calibrationFitMaxM:undefined}, {calibrationFitMaxM:.001},
      {calibrationOutsidePlaceFrame:true},
    ]) {
      const previous = {...scan}
      Object.assign(scan, invalid)
      assert.ok((await compare()).isError, JSON.stringify(invalid))
      Object.assign(scan, previous)
      delete scan.calibrationOutsidePlaceFrame
    }
  }
  walks[0]!.sessionId = walks[1]!.sessionId
  assert.ok((await compare()).isError)
  assert.equal(data.reads, 0)
  walks[0]!.sessionId = 'another-session'
  data.previous = data.bytes
  assert.ok((await compare()).isError)
})
