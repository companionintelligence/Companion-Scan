#!/usr/bin/env node
/** Private offline replay for the Meta suite. No renderer, blend, interpolation or model calls.
 * node scripts/replay-camera-path.mjs ./rooms ./tracked ./new-directory
 * Open new-directory/index.html directly. #Office/gap and #LivingRoom/return
 * jump to recorded frames. Keep the output private, it contains all left-eye JPEGs.
 */
import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, DoubleSide, Quaternion, Raycaster, Vector3 } from 'three'
import { projectToFrame } from '../src/shared/frame-projection.ts'

const parse = async file => JSON.parse(await readFile(file, 'utf8'))
const save = (file, data) => writeFile(file, data, { flag:'wx', mode:0o600 })
const vec = p => new Vector3(p.x,p.y,p.z)
const xyz = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// This checks a single sample, not the whole surface. Thin or missing geometry
// can still conceal it. Never count a projected point as measured photo coverage.
export function inspectPath(room, report, rows) {
  assert(room.alignedToScan === true && room.units === 'm' && room.coordinates === 'local-stage-right-handed-y-up')
  assert(report.poseSource === 'capture' && Number.isInteger(room.epoch) &&
    report.epoch === room.epoch && room.mesh.epoch === room.epoch)
  assert(rows.length && rows.length === report.cameras && rows.length <= 4096 &&
    new Set(rows.map(r=>r.file)).size===rows.length)
  assert([report.photo,report.estimated,report.missing].every(n => n >= 0 && n <= 1))
  assert(Math.abs(report.photo + report.estimated + report.missing - 1) < 1e-5)
  const next = report.photoGaps?.next
  const surface = next && report.photoGaps.surfaces.find(s => s.id === next.id)
  const plane = next && room.planes[Number(/^quest-plane-(\d+)$/.exec(next.id)?.[1])]
  if (next) assert(surface && plane && xyz(next.aim) && xyz(next.from))
  const geometry = new BufferGeometry()
  const { positions, indices } = room.mesh
  assert(positions.length % 3 === 0 && positions.every(Number.isFinite) && indices.length > 0 &&
    indices.length % 3 === 0 && indices.every(i => Number.isInteger(i) && i >= 0 && i < positions.length/3))
  geometry.setAttribute('position', new Float32BufferAttribute(positions,3))
  geometry.setIndex(indices)
  const mesh = new Mesh(geometry, new MeshBasicMaterial({side:DoubleSide}))
  const aim = next && new Vector3().fromArray(next.aim)
  const from = next && new Vector3().fromArray(next.from)
  let near = Infinity, best = Infinity, suggested = null, candidate = null
  const frames = rows.map((row,i) => {
    const k = row.intrinsics
    assert(row.epoch === room.epoch && !row.poseUnavailable && /^kf-\d+\.jpg$/.test(row.file))
    assert([k.cx,k.cy,k.fx,k.fy].every(Number.isFinite) && k.fx>0 && k.fy>0)
    const origin = vec(row.pose.position)
    const q = row.pose.rotation
    const rot = new Quaternion(q.x,q.y,q.z,q.w)
    assert(Number.isFinite(origin.length()) && Math.abs(rot.length()-1)<.01)
    const view = new Vector3(0,0,-1).applyQuaternion(rot.normalize())
    const frame = { file:row.file, at:origin.toArray(), view:view.toArray(), timestamp:row.timestamp }
    if (!next) return frame
    const nearFrom = origin.distanceTo(from)
    if (nearFrom < near) { suggested=i; near=nearFrom }
    const proj = projectToFrame(row,aim,{farM:80})
    if (!proj) return frame
    const direction = aim.clone().sub(origin)
    const r = new Raycaster(origin,direction.clone().normalize(),.01,direction.length()-.035)
    if (r.intersectObject(mesh,false).length) return {...frame,blocked:true}
    const uv = [proj.u/k.width,proj.v/k.height]
    const cost = Math.hypot(uv[0]-.5,uv[1]-.5)
    if (cost<best) { candidate=i; best=cost }
    return {...frame,uv}
  })
  geometry.dispose()
  mesh.material.dispose()
  const plan = room.planes.filter(p=>/^(wall|floor|door frame|window frame)$/i.test(p.label))
    .map(p => ({label:p.label, points:p.corners.map(([x,,z])=>[x,z])}))
  assert(plan.length)
  return {
    frames, plan, photo:report.photo, estimated:report.estimated, missing:report.missing,
    scale:report.scale, triangles:indices.length/3,
    gap: next && {label:plane.label,id:next.id,aim:next.aim,fraction:surface.fraction,
      suggested:near<.05?suggested:null,candidate,clear:frames.filter(f=>f.uv).length,
      blocked:frames.filter(f=>f.blocked).length},
  }
}

async function pack(input, tracked, out) {
  const suite = await parse(join(input,'suite.json'))
  const rooms = []
  await mkdir(out,{mode:0o700})
  for (const {name,poses,trainingEye} of suite.runs) {
    assert(/^[a-z0-9-]+$/i.test(name) && trainingEye==='left')
    const session = join(input,name,'sess-meta-posed')
    assert(!(await lstat(session)).isSymbolicLink())
    const rows = (await readFile(join(session,'keyframes.jsonl'),'utf8')).trim().split(/\r?\n/).map(s=>JSON.parse(s))
    const report = await parse(join(tracked,name,'report.json'))
    assert(report.verified === true && poses===rows.length)
    const data = inspectPath(await parse(join(input,name,'room.json')),report,rows)
    const dest = join(out,name)
    await mkdir(dest,{mode:0o700})
    for (const [i,row] of rows.entries()) {
      const path = join(session,row.file)
      const stat = await lstat(path)
      assert(stat.isFile() && stat.size===row.bytes && stat.size<=32*1024*1024)
      const bytes = await readFile(path)
      const meta = await sharp(bytes).metadata()
      assert(meta.format==='jpeg' && meta.width===row.intrinsics.width && meta.height===row.intrinsics.height)
      const hash = sha(bytes)
      if (row.imageSha256) assert.equal(hash,row.imageSha256)
      data.frames[i].sha256 = hash
      await save(join(dest,row.file),bytes)
    }
    rooms.push({name,...data})
  }
  const count = rooms.reduce((s,r)=>s+r.frames.length,0)
  assert(rooms.length===suite.rooms && count===suite.poses)
  const summary = {source:'Meta XR Simulator, left eye only', count, rooms:rooms.map(({frames,plan,...r})=>({...r,frames:frames.length}))}
  const template = await readFile(new URL('./lib/camera-path.html',import.meta.url),'utf8')
  const json = JSON.stringify(rooms)
  await save(join(out,'index.html'), template.replace('/*ROOMS*/',()=>json.replaceAll('<','\\u003c')))
  await save(join(out,'sources.json'),json)
  await save(join(out,'summary.json'),JSON.stringify(summary,null,2))
  console.log(count,'unaltered camera frames in',rooms.length,'rooms')
}

if (import.meta.main) {
  assert(process.argv.length===5,'Usage: node scripts/replay-camera-path.mjs ROOMS TRACKED NEW_OUTPUT_DIRECTORY')
  await pack(...process.argv.slice(2).map(s=>resolve(s)))
}
