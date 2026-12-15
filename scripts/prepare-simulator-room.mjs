// Convert *local* simulator assets to a self-contained room. No device, runtime,
// account or network is used. Keep generated rooms out of public and source control.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Box3, BoxGeometry, Quaternion, Vector3 } from 'three'
import sharp from 'sharp'
import { enuFromScene, enuToGeodetic } from '../src/world/enu.ts'

const [kind, path, out] = process.argv.slice(2)
if (!['quest', 'openxr', 'pico'].includes(kind) || !path || !out?.endsWith('.room.json')) {
  throw new Error('node scripts/prepare-simulator-room.mjs quest|openxr|pico INPUT OUTPUT.room.json')
}
const pico = kind === 'pico'
const source = await readFile(pico ? join(path, 'Toren1BD.obj') : path)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fingerprint = hash(source)
const positions = [], uv = [], indices = [], objects = [], features = []
const room = pico ? 'pico' : 'quest'
const origin = { lat: 1, lon: 1, altitude: 10 }
const camera = new Vector3()
const identity = new Quaternion()
const structural = new Set(['FLOOR', 'CEILING', 'WALL_FACE', 'WALL', 'DOOR_FRAME', 'WINDOW_FRAME', 'OTHER'])
const titleCase = key => key.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())

function anchor(key, label, center, size, rotation) {
  const h = hash(room + '/' + key + '/' + fingerprint)
  const objectId = [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20,32)].join('-')
  const id = 'sim-' + room + '-' + objectId
  const position = center.clone().sub(camera)
  const { lat, lng, altitudeM } = enuToGeodetic(
    { lat: origin.lat, lng: origin.lon, altitudeM: origin.altitude }, enuFromScene(position))
  objects.push({ id, objectId, label, position: position.toArray(), size: size.toArray(),
    quaternion: rotation.toArray(), anchor: key, placement: size.z === 0 ? 'scene-plane' : 'scene-volume' })
  features.push({ type: 'Feature', id, properties: { thingId: id, name: label, approximate: true },
    geometry: { type: 'Point', coordinates: [lng, lat, altitudeM] } })
}

// Meta JSON and the Scan OpenXR probe both describe bounds in the local
// anchor frame. A rect offset is its minimum, not its centre.
function metaBounds() {
  if (kind === 'openxr') {
    return source.toString().trim().split(/\r?\n/).map((line, i) => {
      const [label, values] = line.split(';')
      const v = values.split(',').map(Number)
      if (!/^[A-Z_]+$/.test(label) || v.length !== 13 || !v.every(Number.isFinite)) throw new Error('Invalid OpenXR bounds row ' + i)
      return { label, key: label + '-' + i, v }
    })
  }
  const { components: c } = JSON.parse(source)
  const labels = new Map(c.SemanticLabels.map(a => [a.anchor, a.labels[0]]))
  const poses = new Map(c.Locatable.map(a => [a.anchor, a.pose]))
  // Prefer the actual volume where an anchor also has a planar boundary.
  const bounds = new Map()
  for (const a of [...(c.Bounded2D || []), ...(c.Bounded3D || [])]) {
    if (a.enabled === false) continue
    const { position: p, orientation: q } = poses.get(a.anchor)
    const { extent: e, offset: o } = a.rect3D || a.rect2D
    bounds.set(a.anchor, { label: labels.get(a.anchor) || 'OTHER', key: a.anchor,
      v: [p.x,p.y,p.z,q.x,q.y,q.z,q.w,o.x,o.y,o.z ?? 0,e.width,e.height,e.depth ?? 0] })
  }
  return Array.from(bounds.values())
}

async function questMesh() {
  const rows = metaBounds()
  if (!rows.length || rows.length > 128) throw new Error('Unexpected anchor count')
  const floor = rows.find(r => r.label === 'FLOOR')
  if (!floor) throw new Error('No floor anchor')
  // OpenXR recordings use STAGE. The bundled JSON files have a room-local floor.
  camera.set(0, floor.v[1] + 1.55, 0)
  const palette = { FLOOR: [96,119,117], CEILING: [232,231,218], WALL_FACE: [180,195,191],
    DOOR_FRAME: [106,145,148], WINDOW_FRAME: [164,215,220], OTHER: [139,141,133],
    COUCH: [64,142,138], TABLE: [189,138,95], SCREEN: [42,64,75], STORAGE: [128,98,78] }
  // Flat colours identify geometry when the room supplies no camera image.
  const side = 16, atlas = Buffer.alloc(side*side*3*rows.length*6)
  for (const [i, {label, key, v}] of rows.entries()) {
    const rotation = new Quaternion().fromArray(v,3)
    if (!v.every(Number.isFinite) || rotation.length() < .01 || v.slice(10).some(x => x < 0)) throw new Error('Invalid anchor ' + key)
    rotation.normalize()
    const extent = new Vector3().fromArray(v,10)
    const center = extent.clone().multiplyScalar(.5).add(new Vector3().fromArray(v,7)).applyQuaternion(rotation).add(new Vector3().fromArray(v))
    // Draw panel faces with a thin shell. Preserve zero depth on planar tags.
    const size = extent.clone().max(new Vector3(.012,.012,.012))
    if (!structural.has(label) && extent.x > 0 && extent.y > 0) anchor(key, titleCase(label), center, extent, rotation)
    const box = new BoxGeometry(size.x, size.y, size.z)
    const start = positions.length / 3
    const color = palette[label] ?? [210,170,99]
    for (let j=0; j<24; j++) {
      const p = new Vector3().fromBufferAttribute(box.attributes.position,j).applyQuaternion(rotation).add(center).sub(camera)
      const n = new Vector3().fromBufferAttribute(box.attributes.normal,j).applyQuaternion(rotation)
      positions.push(...p.toArray())
      const cell = 6*i + Math.floor(j / 4)
      const gain = .82 + .13*n.x + .13*n.y + .09*n.z
      if (j%4===0) atlas.fill(Buffer.from(color.map(c => Math.min(255,Math.round(c*gain)))), cell*side*side*3, (cell+1)*side*side*3)
      uv.push(.5, 1-(cell+.5)/(rows.length*6))
    }
    for (const j of box.index.array) indices.push(start + j)
    box.dispose()
  }
  // A room may contain only structural planes. Keep it empty instead of
  // inventing a detection for each wall.
  return sharp(atlas,{raw:{width:side,height:side*rows.length*6,channels:3}}).webp({lossless:true}).toBuffer()
}

async function picoMesh() {
  // Toren1BD is the virtual camera apartment included in this emulator.
  // Its console and decor share an atlas. No arbitrary .mtl file paths are followed.
  camera.set(0,.55,0)
  const points = [], coords = [], bounds = new Map(), seen = new Map()
  let material = '', group
  for (const line of source.toString().split(/\r?\n/)) {
    const [op, ...parts] = line.trim().split(/\s+/)
    if (op === 'v') points.push(new Vector3(...parts.map(Number)))
    if (op === 'vt') coords.push(parts.map(Number))
    if (op === 'g') group = parts.map(x => x.split(':').pop()).find(x => /^Toren1BD_(?!Decor$|GRP$)/.test(x))
    if (op === 'usemtl') material = parts[0]
    if (op !== 'f' || material === 'lambert3SG') continue // dynamic TV poster
    if (!['initialShadingGroup','lambert2SG'].includes(material) || parts.length < 3 || parts.length > 64) throw new Error('Unsupported apartment mesh')
    const face = parts.map(token => {
      const [vi,ti] = token.split('/').map(Number)
      const point = points[vi-1]
      if (group) {
        if (!bounds.has(group)) bounds.set(group,new Box3())
        bounds.get(group).expandByPoint(point)
      }
      const key = material + '/' + token
      if (!seen.has(key)) {
        const [u,v] = coords[ti-1]
        seen.set(key,positions.length/3)
        positions.push(...point.clone().sub(camera).toArray())
        uv.push((u + Number(material === 'lambert2SG'))/2,v)
      }
      return seen.get(key)
    })
    for (let i=1; i+1<face.length; i++) indices.push(face[0],face[i],face[i+1])
  }
  // Keep whole props. A group of chairs is one named group, not one chair per face.
  for (const name of ['Couch','Cat','Beagle','DiningTable','DiningChairs','SideTable','MediaConsole','EntrywayTable','Television','Mug','AreaRug','Doormat','Kitchen']) {
    const key = 'Toren1BD_' + name, box = bounds.get(key)
    if (box) anchor(key,name.replace(/([a-z])([A-Z])/g, '$1 $2'),box.getCenter(new Vector3()),box.getSize(new Vector3()),identity)
  }
  if (!objects.length) throw new Error('Expected the named Toren1BD object groups')
  const side = 1536
  const images = await Promise.all(['Main','Decor'].map(async (name,i) => ({
    input: await sharp(join(path,'Toren1BD_' + name + '.png')).resize(side,side).png().toBuffer(), top:0,left:i*side,
  })))
  return sharp({create:{width:side*2,height:side,channels:3,background:'#242e32'}}).composite(images).webp({quality:90}).toBuffer()
}

const texture = await (pico ? picoMesh() : questMesh())
if (!positions.length || !positions.every(Number.isFinite) || !uv.every(Number.isFinite)) throw new Error('Invalid geometry')
const bytes = a => Buffer.from(a.buffer).toString('base64')
const name = room + '_' + fingerprint.slice(0,12)
const title = pico ? 'PICO apartment' : kind === 'openxr' ? 'Quest OpenXR room' : objects.length ? 'Quest room' : 'Quest empty room'
const data = { format:'companion-room/1', name, title, room, sourceSha256:fingerprint, origin,
  yaw:pico ? -30 : 0, reachM:pico ? .32 : .22, cameraOrigin:camera.toArray(), objects,
  projection:{type:'FeatureCollection',version:fingerprint,features},
  positions:bytes(new Float32Array(positions)), uv:bytes(new Float32Array(uv)),
  indices:bytes(new Uint32Array(indices)), texture:texture.toString('base64') }
await writeFile(out, JSON.stringify(data), { flag:'wx', mode:0o600 })
console.log(name, positions.length/3, 'vertices,', indices.length/3, 'triangles,', objects.length, 'simulator objects')
