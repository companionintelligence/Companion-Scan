import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { inspectCentres, type Vec3 } from '../../../server/splat/inspect_centres.ts'
import { findReferences } from '../../../server/splat/review_catalog.ts'

const cli = resolve(import.meta.dirname,'../../../scripts/inspect-splat.ts')
const samples: Vec3[] = [[0,0,-1],[0.5,0,2],[0,0,2],[0,0,1],[0,0,4],[0.6,0,2],[0,0,2]]
const forward = { origin:[0,0,0] as Vec3, direction:[0,0,3] as Vec3, radius:0.5, maxDistance:2 }
const crop = { min:[0,0,1] as Vec3, max:[0.5,0,2] as Vec3 }
const fields = 'z x y f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3'.split(' ')
function fixture(ascii=false,points=samples) {
  const head = ['ply','format ' + (ascii ? 'ascii' : 'binary_little_endian') + ' 1.0','comment PRIVATE-COMMENT',
    'element vertex ' + points.length, ...fields.map(f => 'property float ' + f),'end_header',''].join('\r\n')
  const rows = points.map(([x,y,z]) => [z,x,y,0,0,0,0,0,0,0,1,0,0,0])
  if (ascii) return Buffer.from(head+rows.map(r => r.join(' ')).join('\n'))
  const body = Buffer.alloc(rows.length * fields.length * 4)
  rows.flat().forEach((x,i) => body.writeFloatLE(x,4*i))
  return Buffer.concat([Buffer.from(head),body])
}
async function selectedFile(t:TestContext, ascii=false) {
  const dir = await mkdtemp(join(tmpdir(),'inspect-ply-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'SELECTED.ply')
  await writeFile(path,fixture(ascii))
  return path
}

test('catalog finds reviewed papers and software by intersecting topic and word filters', () => {
  const all = findReferences('',[],20)
  assert.equal(all.count,all.results.length)
  assert.equal(new Set(all.results.map(r => r.id)).size,all.count)
  assert.ok(all.results.every(r => /^https:\/\/(?:github.com\/|arxiv.org\/abs\/)/.test(r.url)))
  assert.equal(findReferences('gaussian SKILLS',['inspection','agent']).results[0].id,'gaussian-skills')
  assert.equal(findReferences('LichtFeld',['feed-forward','colmap']).results[0].id,'lichtfeld-feedforward')
  assert.equal(findReferences('LichtFeld',['editing']).count,0)
  assert.equal(findReferences('[.*]').count,0)
  assert.ok(findReferences('',[],1).count > 1)
  assert.equal(findReferences('',[],1).results.length,1)
})

for (const ascii of [false,true]) {
  test('reads reordered '+(ascii?'ASCII':'little endian')+' coordinates, clips and ranks without treating centres as surfaces',async t => {
    const path = await selectedFile(t,ascii)
    const scene = await inspectCentres(path)
    const summary = scene.summary()
    assert.equal(summary.count,7)
    assert.equal(summary.shDegreeInFile,0)
    assert.deepEqual(summary.bounds?.min,[0,0,-1])
    assert.equal(summary.bounds?.max[2],4)
    assert.match(summary.limitation,/Scale.*visibility.*identity.*unknown/)
    assert.equal(scene.crop(crop).count,4)
    assert.deepEqual(scene.crop(crop).bounds,crop)
    assert.deepEqual(scene.crop({min:[3,3,3],max:[4,4,4]}).bounds,null)
    const ray = scene.ray(forward)
    assert.equal(ray.count,4)
    assert.deepEqual(ray.matches.map(r => r.index),[3,2,6,1])
    assert.equal(ray.matches[3].distanceToRay,0.5)
    assert.equal(ray.matches[3].distanceAlongRay,2)
    assert.deepEqual(scene.ray({...forward,direction:[0,0,1]}),ray)
    const short = scene.ray({...forward,limit:2})
    assert.equal(short.count,4)
    assert.ok(short.truncated)
    assert.deepEqual(short.matches,ray.matches.slice(0,2))
    assert.deepEqual(scene.ray({...forward,direction:[0,0,-1]}).matches.map(m=>m.index),[0])
    assert.deepEqual(scene.ray({...forward,origin:[9,9,9]}).matches,[])
    assert.deepEqual(await readFile(path),fixture(ascii))
  })
}

test('rejects unsupported data, forged dimensions, non-finite fields and ambiguous layouts',async t => {
  const path = await selectedFile(t)
  const ascii = fixture(true).toString()
  const bad = fixture()
  bad.writeFloatLE(Number.NaN,bad.byteLength-4)
  const broken = [
    bad, fixture().subarray(0,-1), Buffer.concat([fixture(),Buffer.from('x')]), ascii+'\n0 0 0',
    ascii.replace('7\r','7.5\r'),ascii.replace('7\r','1500001\r'),ascii.replace('7\r','0\r'),
    ascii.replace('float y','list uint int y'),ascii.replace('float z','float x'),ascii.replace('f_dc_0','color'),
    ascii.replace('float rot_0','int rot_0'),ascii.replace('ascii','binary_big_endian'),ascii.replace('PRIVATE-COMMENT','café'),
    ascii.replace('PRIVATE-COMMENT','end_header'),ascii.replace('element vertex','element face 1\nelement vertex'),
    ascii.replace('end_header','property float f_rest_2\nend_header'),ascii.replace('-1 0','NaN 0'),
    ascii.replace('-1 0','1e40 0'),ascii.replace('-1 0','1e10 0'),ascii.replace('-1 0','-1'),ascii.replace('-1 0','+1 0 0'),
  ]
  for (const [i,content] of broken.entries()) {
    await writeFile(path,content)
    await assert.rejects(inspectCentres(path), Error, 'unexpectedly accepted sample '+i)
  }
  await truncate(path,128*1024*1024+1)
  await assert.rejects(inspectCentres(path))
  await writeFile(path,fixture())
  if (process.platform !== 'win32') {
    await symlink(path,path+'.ply')
    await assert.rejects(inspectCentres(path+'.ply'))
  }
  await assert.rejects(inspectCentres('https://invalid.example/file.ply'))
  await assert.rejects(inspectCentres('file://'+path))
  await assert.rejects(inspectCentres(path+'/.'))
})

function responseCount(content:unknown) {
  assert.ok(content && typeof content === 'object' && 'count' in content)
  return content.count
}
async function connect(t:TestContext,path?:string) {
  const client = new Client({name:'local-inspection-test',version:'1'})
  const transport = new StdioClientTransport({command:process.execPath,args:path ? [cli,'--ply',path] : [cli]})
  t.after(async () => client.close())
  await client.connect(transport)
  return client
}

test('catalog-only MCP startup has no file capabilities, and a selected file stays fixed for one session',async t => {
  const catalog = await connect(t)
  assert.deepEqual((await catalog.listTools()).tools.map(item=>item.name),['splat_research'])
  const q = await catalog.callTool({name:'splat_research',arguments:{query:'VGGT',tags:['geometry']}})
  assert.equal(responseCount(q.structuredContent),1)
  const path = await selectedFile(t)
  const client = await connect(t,path)
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(item=>item.name).sort(),['splat_crop','splat_ray','splat_research','splat_summary'])
  for (const tool of tools) {
    assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false})
    assert.equal(tool.inputSchema.additionalProperties,false)
    assert.ok(tool.outputSchema)
    assert.doesNotMatch(JSON.stringify(tool),/PRIVATE-COMMENT|SELECTED|filePath|filename/)
  }
  await writeFile(path,'no longer a PLY')
  for (const [name,args,count] of [['splat_summary',{},7],['splat_crop',crop,4],['splat_ray',forward,4]] as const) {
    const r = await client.callTool({name,arguments:args})
    assert.ok(!r.isError)
    assert.equal(responseCount(r.structuredContent),count)
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE-COMMENT|SELECTED/)
    assert.deepEqual(r.content,[{type:'text',text:JSON.stringify(r.structuredContent)}])
  }
  assert.equal(await readFile(path,'utf8'),'no longer a PLY')
})

test('MCP rejects file overrides, malformed vectors, reversed crops and excessive output',async t => {
  const client = await connect(t,await selectedFile(t))
  const bad = [
    ['splat_summary',{path:'another.ply'}],
    ['splat_research',{url:'https://invalid.example'}],['splat_research',{tags:['unknown']}],
    ['splat_research',{query:'a'.repeat(121)}],['splat_research',{limit:21}],
    ['splat_crop',{...crop,min:[0,0]}],['splat_crop',{...crop,min:[0,0,3]}],['splat_crop',{...crop,url:'another.ply'}],
    ['splat_ray',{...forward,limit:17}],['splat_ray',{...forward,limit:1.5}],['splat_ray',{...forward,file:'another.ply'}],
    ['splat_ray',{...forward,direction:[0,0,0]}],['splat_ray',{...forward,origin:[1e10,0,0]}],
    ['splat_ray',{...forward,radius:'1'}],['splat_ray',{...forward,radius:0}],['splat_ray',{...forward,maxDistance:-1}],
  ] as const
  for (const [name,args] of bad) {
    const r = await client.callTool({name,arguments:args})
    assert.equal(r.isError,true,JSON.stringify(args))
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE-COMMENT|SELECTED/)
  }
  assert.equal(responseCount((await client.callTool({name:'splat_summary',arguments:{}})).structuredContent),7)
})

test('one-shot mode returns validated JSON and redacts startup errors',async t => {
  const path = await selectedFile(t)
  const run = (...args:string[]) => spawnSync(process.execPath,[cli,...args],{encoding:'utf8'})
  const ok = run('--ply',path,'splat_ray',JSON.stringify({...forward,limit:1}))
  assert.equal(ok.status,0)
  assert.equal(JSON.parse(ok.stdout).matches[0].index,3)
  for (const bad of [run('--ply',path+'.missing.ply','splat_summary'),run('splat_summary'),
      run('splat_research','{'),run('--ply',path,'splat_summary','{"path":"SELECTED.ply"}')]) {
    assert.notEqual(bad.status,0)
    assert.equal(bad.stdout,'')
    assert.doesNotMatch(bad.stderr,/PRIVATE-COMMENT|SELECTED/)
  }
})

test('an oblique ray matches exhaustive cross-product distances and keeps only the nearest results', async t => {
  const path = await selectedFile(t)
  const points:Vec3[] = Array.from({length:2048},(_,i) => [i%11, i%17, i%13])
  await writeFile(path,fixture(false,points))
  const scene = await inspectCentres(path)
  const ray = scene.ray({ origin:[1,2,-3], direction:[2,3,4], radius:2.25, maxDistance:11.1, limit:12 })
  const expected = points.map(([x,y,z],index) => {
    x -= 1
    y -= 2
    z += 3
    const t = (2*x + 3*y + 4*z) / Math.sqrt(29)
    const d = Math.hypot(y*4-z*3, z*2-x*4, x*3-y*2) / Math.sqrt(29)
    return { index,t,d }
  }).filter(c => c.t >= 0 && c.t <= 11.1 && c.d <= 2.25)
    .sort((a,b) => a.t - b.t || a.d - b.d || a.index - b.index)
  assert.ok(expected.length > 12)
  assert.equal(ray.count,expected.length)
  assert.deepEqual(ray.matches.map(c => c.index),expected.slice(0,12).map(c => c.index))
  assert.equal(scene.crop({min:[1,2,3],max:[7,8,9]}).count,
    points.filter(([x,y,z]) => x>=1 && y>=2 && z>=3 && x<=7 && y<=8 && z<=9).length)
})
