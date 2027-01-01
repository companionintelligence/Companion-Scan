/** Replay simulator-fit-glb fixtures through the actual scoped MCP request handler.
 * No credentials, listeners, models, network connections or live Places are used.
 * node tests/support/simulator-fit-mcp.mjs /path/to/fixtures > fit-replay.json */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { handleAgentMcpRequest } from '../../server/agent_mcp/mcp_server.ts'
import { identityMatrix } from '../../src/world/geo.ts'

const dir = process.argv[2]
assert(dir, 'Supply the directory of nine simulator-fit-glb files')
const rooms = ['Bedroom','Corridor','Furniture-filledRoom','GameRoom','High-ceilingRoom','L-shapeRoom','LivingRoom','Office','TrapezoidalRoom']
const rows = []
for (const name of rooms) {
  const filename = name + '.glb'
  const bytes = await readFile(join(dir,filename))
  const scan = {scanId:'visit', filename, scaleKind:'metric', localToWorld:identityMatrix()}
  const world = {shareSlug:'lab',scans:[scan]}
  const source = {
    places:async()=>[world], keyExpiresAt:()=>null, areas:async()=>[], palette:async()=>null,
    photo:async()=>null, modelLinks:async()=>[], scans:async()=>[{scan,meta:{}}],
    hasSpatialGrant:w=>w===world, observationsCurrent:async(w,_,spatial)=>w===world && !!spatial,
    scanModels:async()=>[{scan, bytes:bytes.length, read:async()=>bytes}], redact:async v=>v,
  }
  const client = new Client({name:'simulator-fit-replay',version:'1'})
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
    fetch:(url, init)=>handleAgentMcpRequest(new Request(url,init), {source, scoped:true, factsOnly:false, photos:false, version:'test'}),
  })
  await client.connect(transport)
  try {
    await client.listTools()
    const request = async (tool,args={})=>{
      const reply = await client.callTool({name:tool,arguments:{place:'lab',scan:'visit',...args}})
      assert(!reply.isError, name+' '+tool+' '+JSON.stringify(reply.content))
      assert.doesNotMatch(JSON.stringify(reply.structuredContent),/\.glb|data:image/)
      return reply.structuredContent
    }
    const start = performance.now()
    const report = await request('evaluate_fit')
    const ms = Math.round(performance.now()-start)
    const {revision,source:layer,observation,model,target} = report
    assert.match(layer,/Registered depth/)
    for (const distribution of [observation,model]) {
      assert(distribution.count > 0 && distribution.count <= 6000)
      assert(distribution.within > 0 && distribution.within < distribution.count)
    }
    const samples = await request('inspect_deviation',{revision,limit:4})
    assert.equal(samples.samples.length,4)
    assert(samples.samples.every(s=>s.distance.value >= .03 && s.position.frame === 'scan'))
    assert(target && target.position.frame === 'scan')
    assert.deepEqual((await request('next_best_view',{revision})).target,target)
    rows.push({room:name,ms,layer,observation,model,target})
  } finally { await client.close() }
}
console.log(JSON.stringify(rows,null,2))
