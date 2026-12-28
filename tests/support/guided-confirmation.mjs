/** Keep the virtual mesh and pixel support outside of the scanner.
 * A two-angle projection can still land behind furniture or on a texture hole. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Vector3, Quaternion } from 'three'
import { projectToFrame } from '../../src/shared/frame-projection.ts'
import { rescanPatches } from '../../src/capture/rescan-patches.ts'
import { captureRow, openRoomRenderer } from './render-continuous-walk.mjs'

const vec = ({ x, y, z }) => ({ x, y, z })

// Fix both virtual camera poses before looking at any return depth or image.
export function oppositeView(start, shifted, aim) {
  const position = start.clone().multiplyScalar(2).sub(shifted)
  const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(position, aim, new Vector3(0, 1, 0)))
  return { position, rotation }
}

export function inspectTarget(hit, depth, mask, width) {
  const counts = { missing: 0, foreground: 0, behind: 0, noTexture: 0, matched: 0 }
  const u = Math.floor(hit.u),
    v = Math.floor(hit.v)
  assert(u >= 2 && u < width - 2 && v >= 2 && v < depth.length / width - 2)
  for (let y = -2; y <= 2; y++)
    for (let x = -2; x <= 2; x++) {
      const index = (v + y) * width + u + x
      const z = depth[index]
      if (!Number.isFinite(z) || z <= 0) counts.missing++
      else if (z < hit.depthM - 0.1) counts.foreground++
      else if (z > hit.depthM + 0.1) counts.behind++
      else if (!mask[index]) counts.noTexture++
      else counts.matched++
    }
  return counts
}

// The rendered RGB and camera-Z buffers share the same transform, lens,
// resolution and pixel centres. Drop untextured samples everywhere, without
// consulting the target or its expected distance.
export function registeredDepth(depth, mask) {
  assert(depth.length === mask.length)
  const packed = Buffer.alloc(depth.length * 2)
  for (let i = 0; i < depth.length; i++) {
    const m = depth[i]
    if (mask[i] && m >= 0.12 && m <= 16) packed.writeUInt16LE(Math.round(m * 1000), i * 2)
  }
  return packed
}

export async function confirm(page, folder, room, input, rows, registered, recover = false, upper = false) {
  const { seed, view, key, walls } = input
  const run = seed.arRunId
  const source = rescanPatches(walls, [{ ...seed, requested: 1 }], 0, run, 1, seed.pose)
  const skip = new Set()
  let patch
  while ((patch = source.choose(skip)) && patch.key !== key) skip.add(patch.key)
  assert(patch && patch.need === 'frame')
  const target = patch.point
  const later = rows.filter((r) => r.index > view.index)
  const pair = later.find((row) => {
    const lenses = [view, row].map((f) => ({ ...f, requested: f.index + 1 }))
    return rescanPatches(walls, lenses, 0, run, row.index + 1, row.pose).check(patch).evidence === 'angles'
  })
  const { render } = await openRoomRenderer(room)
  const start = new Vector3().copy(view.pose.position)
  const rotation = new Quaternion().copy(view.pose.rotation)
  const up = new Vector3(0, 1, 0)
  const aim = new Vector3().copy(target)
  const side = new Vector3().subVectors(aim, start).cross(up).normalize()
  // Choose the direction towards the mean wall start, never by consulting
  // the resulting image or trying different views until the test passes.
  const center = input.segments.reduce((sum, [p]) => sum.add(p), new Vector3()).divideScalar(input.segments.length)
  if (side.dot(center.sub(start)) < 0) side.negate()
  const shifted = start.clone().addScaledVector(side, 0.45)
  const opposite = oppositeView(start, shifted, aim)
  const sideRotation = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(shifted, aim, up))
  const away = new Quaternion().setFromAxisAngle(up, Math.PI / 2).multiply(rotation)
  const shaft = new Vector3().subVectors(aim, start)
  const angle = (shaft.angleTo(new Vector3().subVectors(aim, shifted)) * 180) / Math.PI

  async function frame(p, q, i, selected = target) {
    const m = new Matrix4().makeRotationFromQuaternion(q).setPosition(p).transpose().elements
    const { bytes, mask, depth } = await render({
      position: p.toArray(),
      transform: [0, 4, 8, 12].map((k) => m.slice(k, k + 4)),
      ...view.intrinsics,
      w: 480,
      h: 360,
    })
    const row = captureRow(
      {
        index: view.index + i,
        timestamp: view.timestamp + i * 2500,
        epoch: 0,
        arRunId: run,
        pose: { position: vec(p), rotation: { ...vec(q), w: q.w } },
      },
      bytes,
    )
    const hit = projectToFrame(row, selected, { farM: 16 })
    const counts = hit && inspectTarget(hit, depth, mask, 480)
    const packed = registered && i >= 2 ? registeredDepth(depth, mask) : null
    return { row, hit, counts, bytes, packed }
  }
  const first = await frame(start, rotation, 0)
  assert.equal(first.row.sha256, view.sha256, 're-rendered frame differs from walk')
  const wrong = await frame(start, away, 1)
  assert(!wrong.hit, 'negative control still sees target')
  const next = await frame(shifted, sideRotation, 2)
  async function present(label, { row, bytes, packed }) {
    assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256)
    await writeFile(join(folder, label + '.jpg'), bytes)
    if (packed) await writeFile(join(folder, label + '.u16le'), packed)
    const result = await page.evaluate(({ row, image, z }) => window.nextView(row, image, z), {
      z: packed?.toString('base64'),
      row,
      image: 'data:image/jpeg;base64,' + bytes.toString('base64'),
    })
    await page.screenshot({ path: join(folder, label + '.png') })
    return result
  }
  const control = await present('wrong', wrong)
  assert(!control.done && control.pinned, 'off-target image advanced guide')
  const guided = await present('side', next)
  if (guided.done) {
    assert(!guided.pinned)
    assert.equal(guided.evidence, registered ? 'depth' : 'angles')
    assert.equal(guided.state, registered ? 'support' : 'angles')
  }
  let followUp = null
  if (registered && !guided.done) {
    assert(guided.pinned, 'first sidestep lost the selected patch')
    const retry = await frame(opposite.position, opposite.rotation, 3)
    assert(retry.hit && retry.packed)
    const result = await present('opposite', retry)
    if (result.done) {
      assert(!result.pinned && result.evidence === 'depth' && result.state === 'support')
    } else assert(result.pinned, 'opposite sidestep lost the selected patch')
    if (result.repeatedBlock) {
      assert(!result.done && result.state === 'pending' && result.pinned)
      assert.match(result.title, /another angle or skip/i)
    }
    await writeFile(join(folder, 'opposite.json'), JSON.stringify({ ...retry.row, file: 'opposite.jpg' }, null, 2) + '\n')
    followUp = { ...result, inspection: retry.counts, offsetM: -0.45 }
  }
  let recovery
  let upperRecovery
  if (recover && followUp && !followUp.done) {
    // Add the newly available opening polygons after replaying the unchanged
    // registered branch. The guide sees only measured planes and past receipts.
    const revised = await page.evaluate(openings => window.reviseMap(openings,false),input.openings)
    assert(!revised.done && revised.patch.key===key)
    await page.screenshot({path: join(folder,'map.png')})
    const retryFirst = revised.title.includes('first view')
    if (!retryFirst) {
      for (const [i,angle] of [90,-90,180].entries()) {
        const turn = new Quaternion().setFromAxisAngle(up,angle*Math.PI/180).multiply(opposite.rotation)
        const scan = await frame(opposite.position,turn,4+i)
        const observed = await present('pan-'+i,scan)
        assert(!observed.done && observed.pinned)
      }
    }
    const offer = retryFirst ? revised : await page.evaluate(() => window.reviseMap([],true))
    assert(!offer.done)
    await page.screenshot({path:join(folder,'offer.png')})
    const candidate = offer.patch
    if (retryFirst || candidate?.nearby) {
      assert(candidate.run===patch.run && candidate.epoch===patch.epoch)
      assert.equal(!!candidate.otherWall,candidate.planeId!==patch.planeId)
      assert.equal(candidate.key===key,retryFirst)
      if (!retryFirst) assert(candidate.since>=view.index+7)
      const at = retryFirst ? start : opposite.position
      const aimed = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(at,new Vector3().copy(candidate.point),up))
      const capture = await frame(at,aimed,retryFirst ? 4 : 7,candidate.point)
      const outcome = await present('recovery',capture)
      if (outcome.done) assert(outcome.evidence==='depth' && outcome.state==='support')
      await writeFile(join(folder,'recovery.json'),JSON.stringify({...capture.row,file:'recovery.jpg'},null,2)+'\n')
      recovery = {
        mode: retryFirst ? 'original' : 'new-spot',
        reason: revised.detail, offer: offer.detail, originalPoint: target,
        candidate, inspection:capture.counts, outcome,
      }
    } else {
      recovery = { mode:'abstained', reason:revised.detail, title:offer.title, detail:offer.detail }
      if (upper && !candidate) {
        // Keep the last pan's location and heading. Tilt to 30 degrees above
        // horizontal in every unresolved room. The renderer and inspector
        // have no say in which point (if any) the scanner proposes.
        const tilt = new Quaternion().setFromAxisAngle(up,Math.PI).multiply(opposite.rotation)
        const pitch = Math.asin(new Vector3(0,0,-1).applyQuaternion(tilt).y)
        tilt.multiply(new Quaternion().setFromAxisAngle(new Vector3(1,0,0),Math.PI/6-pitch))
        const look = await frame(opposite.position,tilt,7)
        const control = await present('upper',look)
        assert(!control.done && !control.pinned && !control.evidence)
        await writeFile(join(folder,'upper.json'),JSON.stringify({...look.row,file:'upper.jpg'},null,2)+'\n')
        const choice = await page.evaluate(() => window.reviseMap([],true))
        await page.screenshot({path:join(folder,'upper-offer.png')})
        assert(!choice.done)
        const spot = choice.patch
        upperRecovery = { mode:'abstained', pitchDeg:30, control, offer:choice.detail }
        if (spot?.nearby) {
          assert(spot.run===patch.run && spot.epoch===patch.epoch && spot.key!==key)
          assert.equal(!!spot.otherWall,spot.planeId!==patch.planeId)
          assert(spot.since>=look.row.index+1)
          const lookAt = new Matrix4().lookAt(opposite.position,new Vector3().copy(spot.point),up)
          const shot = await frame(opposite.position,new Quaternion().setFromRotationMatrix(lookAt),8,spot.point)
          assert(shot.hit && shot.packed)
          const outcome = await present('upper-recovery',shot)
          if (outcome.done) assert(outcome.evidence==='depth' && outcome.state==='support')
          await writeFile(join(folder,'upper-recovery.json'),JSON.stringify({...shot.row,file:'upper-recovery.jpg'},null,2)+'\n')
          upperRecovery = {...upperRecovery,mode:'new-spot',originalPoint:target,candidate:spot,inspection:shot.counts,outcome}
        }
      }
    }
  }
  await writeFile(join(folder, 'first.jpg'), first.bytes)
  await writeFile(
    join(folder, 'branch.json'),
    JSON.stringify(
      {
        first: { ...view, file: 'first.jpg' },
        wrong: { ...wrong.row, file: 'wrong.jpg' },
        side: { ...next.row, file: 'side.jpg' },
      },
      null,
      2,
    ) + '\n',
  )
  return {
    frame: view.index,
    key,
    laterFrames: later.length,
    originalPair: pair?.index ?? null,
    firstSupport: first.counts.matched,
    sideSupport: next.counts.matched,
    firstInspection: first.counts,
    sideInspection: next.counts,
    registered,
    angleDeg: Number(angle.toFixed(2)),
    wrongDone: control.done,
    guidedDone: guided.done,
    evidence: guided.evidence,
    state: guided.state,
    bothSupported: first.counts.matched >= 20 && next.counts.matched >= 20,
    ...(registered ? { followUp } : {}),
    ...(recover ? { recovery } : {}),
    ...(upperRecovery ? { upperRecovery } : {}),
  }
}
