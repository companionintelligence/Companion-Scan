// Rebuild the portable corpus from the approved HDRI test run. No caches or absolute paths in the output.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import assert from 'node:assert/strict'
import { reviewAnchors } from './review-simulation-anchors.mjs'

const [, , lab, panos, out = 'public/simulation'] = process.argv
assert(lab && panos, 'node scripts/pack-simulation.mjs WALK_DIRECTORY PANORAMA_DIRECTORY [OUTPUT]')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const catalog = [
  ['relax_inn_seaview_suite','Seaview suite'],
  ['suburban_garden','Suburban garden'],
  ['warm_restaurant','Warm restaurant'],
  ['buikslotermeerplein','Buikslotermeerplein'],
  ['cayley_interior','Cayley interior'],
  ['church_meeting_room','Church meeting room'],
  ['cowboy_town_hall','Cowboy town hall'],
  ['empty_play_room','Play room'],
  ['glasshouse_interior','Glasshouse interior'],
  ['glasshouse_sunset','Glasshouse at sunset'],
  ['ladybrand_heritage_house','Ladybrand heritage house'],
  ['newman_lobby','Newman lobby'],
  ['penguin_museum','Penguin museum'],
  ['symmetrical_garden_02','Symmetrical garden'],
  ['warm_reception_dinner','Reception dinner'],
]
const W = 512, H = 256, stride = W + 1
mkdirSync(out, {recursive: true})
const result = []
for (const [slug, title] of catalog) {
  const name = slug + '_4k'
  const folder = join(lab, 'runs', name)
  const input = read(join(folder, 'input.json'))
  const scene = read(join(folder, 'scene.json'))
  const resolved = read(join(folder, 'resolved.json')).report
  const projection = read(join(folder, 'projection.json'))
  assert.equal(projection.version, scene.version)
  assert.equal(scene.excluded.length, 0)
  const vertices = readFileSync(join(folder, 'vertices.f32'))
  const faces = readFileSync(join(folder, 'faces.u32'))
  const count = stride * (H + 1)
  assert.equal(vertices.length, 12 * count)
  // Little-endian uint16 radial range at half-millimetre resolution, then two visibility bits per cell.
  const grid = Buffer.alloc(count * 2 + W * H / 4)
  for (let i=0; i<count; i++) {
    const r = Math.hypot(...[0,4,8].map(b => vertices.readFloatLE(12*i+b)))
    grid.writeUInt16LE(Math.round(2000*r), 2*i)
  }
  for (let k=0; k<faces.length; k+=12) {
    const i = faces.readUInt32LE(k), j = faces.readUInt32LE(k+4), l = faces.readUInt32LE(k+8)
    const second = j === i+1
    const base = second ? i-stride : i
    assert.equal(j, second ? base+stride+1 : base+stride)
    assert.equal(l, base+1)
    const cell = Math.floor(base / stride)*W + base % stride
    grid[count*2 + (cell >> 2)] |= (second ? 2 : 1) << (2*(cell % 4))
  }
  writeFileSync(join(out,name+'.bin'),grid)
  const image = join(out,name+'.webp')
  execFileSync('cwebp',['-quiet','-resize','1920','960','-q','87',join(panos,name+'.jpg'),'-o',image])
  const objects = scene.objects.map(({id,objectId,maskId,position,label,confidence,placement,rangeM})=>{
    const b = input.objects.find(o => o.id === maskId)
    const row = resolved.find(o => o.objectId === objectId)
    assert.equal(row.id, maskId)
    const pixel = row.pixel ?? [b.anchorX,b.anchorY]
    const ray = pixel[0]===b.anchorX && pixel[1]===b.anchorY ? b.ray :
      b.candidates.find(c => c.pixel[0]===pixel[0] && c.pixel[1]===pixel[1]).ray
    const bbox = [b.x1/960,b.y1/720,b.x2/960,b.y2/720]
    return {id,objectId,maskId,position,label,confidence,placement,rangeM,ray,bbox,pixel,maskIoU:b.maskIoU,maskSha256:b.maskSha256}
  })
  result.push({name,title,yaw:input.yaw,origin:input.origin,reachM:input.reachM,model:input.depth.model,
    models:input.models,depthRevision:input.depth.revision,frameSha256:input.frameSha256,source:input.source.href,
    exrSha256:input.source.sha256,gridSha256:digest(grid),textureSha256:digest(readFileSync(image)),objects,projection})
  console.log(name,objects.length)
}
reviewAnchors(result, out)
const json = JSON.stringify(result,null,2)+'\n'
writeFileSync(join(out,'environments.json'),json)
console.log('Manifest SHA-256',digest(json))
