/** Compare the scanner HUD on the exact same first acknowledged projection.
 * node tests/support/replay-guided-walk.mjs ROOMS WALKS OUTPUT OLD_LOCAL_VITE NEW_LOCAL_VITE
 * The room geometry supplies simulated tracking planes. No reference poses,
 * depth, recovered poses or hidden intervals enter the guide. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { projectToFrame } from '../../src/shared/frame-projection.ts'
import { normalizeSceneLabel } from '../../src/shared/scene-labels.ts'
import { rescanPatches } from '../../src/capture/rescan-patches.ts'

const [rooms, walks, out, before, after] = process.argv.slice(2)
// Candidate only. Reuse an existing registered replay folder and write a
// sibling -conversation.json without changing the paired scores or photos.
const requireFollowUps = before === '--require-follow-ups'
const followUps = requireFollowUps || before === '--follow-ups'
const conversation = followUps || before === '--conversation'
// --recover-upper preserves the --recover report and adds one fixed tilt
// and an explicit Skip only for cases still paused at the map check.
const upper = before === '--recover-upper'
const recover = upper || before === '--recover'
const registered = recover || before === '--registered'
const confirmMode = conversation || registered || before === '--confirm'
for (const base of confirmMode ? [after] : [before, after]) {
  const url = new URL(base)
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && ['https:', 'http:'].includes(url.protocol))
}
const xyz = ({ x, y, z }) => ({ x, y, z })
function surface({ corners, label }, i) {
  const [origin, right, , far] = corners.map((p) => new Vector3(...p))
  const x = right.clone().sub(origin).normalize()
  const y = far.clone().sub(origin).cross(x).normalize()
  const z = x.clone().cross(y)
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z))
  const polygon = corners.map((p) => new Vector3(...p).sub(origin)).map((p) => [p.dot(x), p.dot(z)])
  const areaM2 = Math.abs(polygon[1][0] * polygon[3][1])
  return {
    id: String(i),
    epoch: 0,
    semanticLabel: normalizeSceneLabel(label).tag,
    polygon,
    areaM2,
    pose: { position: xyz(origin), rotation: { ...xyz(q), w: q.w } },
  }
}

async function scenario(name) {
  const folder = join(walks, name, 'session')
  const room = JSON.parse(await readFile(join(rooms, name, 'room.json'), 'utf8'))
  const walls = room.planes.filter((p) => p.label === 'Wall' && p.corners.length === 4).map(surface)
  const frames = (await readFile(join(folder, 'keyframes.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((f) => f.epoch === 0 && f.pose && !f.poseUnavailable)
  const [seed, ...later] = frames
  const run = seed.arRunId
  assert(frames.every((f) => f.arRunId === run && f.intrinsics.width === 480 && f.intrinsics.height === 360))
  const source = rescanPatches(walls, [{ ...seed, requested: 1 }], 0, run, 1, seed.pose)
  const skip = new Set()
  let best
  // Skip toward one clear, centrally framed wall inset. This sampling
  // rule is identical in both builds, independent of whether either clears.
  for (let patch; (patch = source.choose(skip)); skip.add(patch.key)) {
    if (patch.need !== 'frame') continue
    for (const view of later) {
      const pixel = projectToFrame(view, patch.point, { farM: 16 })
      if (!pixel || pixel.v < 108 || pixel.v > 306 || pixel.u < 48 || pixel.u > 432) continue
      const score = Math.hypot(pixel.u - 240, pixel.v - 190)
      if (best && score >= best.score) continue
      const check = rescanPatches(
        walls,
        [{ ...view, requested: view.index + 1 }],
        0,
        run,
        view.index + 1,
        view.pose,
      ).check(patch)
      if (check.evidence === 'image') best = { score, view, key: patch.key }
    }
  }
  assert(best, 'No isolated wall projection in ' + name)
  const { view, key } = best
  assert(/^kf-\d+\.jpg$/.test(view.file))
  const bytes = await readFile(join(folder, view.file))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), view.sha256)
  const segments = room.planes
    .filter((p) => p.label === 'Wall')
    .map((p) => p.corners.slice(0, 2).map(([x, , z]) => ({ x, z })))
  const floor = room.planes.find((p) => p.label === 'Floor')?.corners[0][1] ?? null
  const path = frames.filter((f) => f.index <= view.index).map((f) => f.pose)
  return {
    frames,
    input: {
      name,
      seed,
      view,
      key,
      walls,
      openings: room.planes.filter(p => ['door','window'].includes(normalizeSceneLabel(p.label).tag) &&
          p.corners.length === 4).map((p,i)=>surface(p,walls.length+i)),
      segments,
      floor,
      path,
      image: 'data:image/jpeg;base64,' + bytes.toString('base64'),
    },
  }
}

async function show(page, base, input, output) {
  await page.goto(new URL('/guided-replay', base).href)
  const result = await page.evaluate(async ({ name, seed, view, key, walls, segments, floor, path, image }) => {
    const mod = (s) => import('/src/' + s)
    await mod('ui/fp/rescan-guide.css')
    const { mountCamera } = await mod('ui/fp/camera.ts')
    const { verdictLine } = await mod('capture/coach.ts')
    const { mountRescanGuide } = await mod('ui/fp/rescan-guide.ts')
    const { AROverlay } = await mod('ui/overlay.ts')
    const { RoomPhotoViews } = await mod('capture/room-photo-views.ts')
    const { FootprintTiles } = await mod('capture/footprint-tiles.ts')
    const img = new Image()
    img.src = image
    await img.decode()
    document.querySelector('canvas').getContext('2d').drawImage(img, 0, 0)
    const noop = () => {}
    const cam = mountCamera(document, document.querySelector('main'), {
      sending: noop,
      things: noop,
      more: noop,
      thing: noop,
      bubble: noop,
      cancelAdding: noop,
    })
    cam.show()
    cam.update({
      loading: false,
      walkMs: view.timestamp,
      sending: 'sending',
      coach: verdictLine('needs-rescan'),
      hint: null,
      context: name,
      things: 0,
      verdict: 'needs-rescan',
      points: 0,
      shutter: false,
    })
    const { arRunId: run, intrinsics: lens } = view
    const provider = {
      isTracking: () => true,
      trackingStatus: () => 'NORMAL',
      getPose: () => view.pose,
      getCameraFovY: () => (2 * Math.atan(lens.height / 2 / lens.fy) * 180) / Math.PI,
      getFrameEpoch: () => 0,
      getCameraAspect: () => 4 / 3,
    }
    const overlay = new AROverlay({ arRunId: run, currentRunDetections: () => new Map() }, false, provider)
    const tiles = new FootprintTiles()
    tiles.setWalls(segments)
    for (const pose of path) tiles.observe({ ...pose, fovYDeg: provider.getCameraFovY(), aspect: 4 / 3 }, floor, 1 / 24)
    cam.drawFootprint({ name, ...tiles.snapshot() }, { state: 'live', walls: true }, performance.now())
    const views = new RoomPhotoViews()
    let requested = 0
    function photo(row) {
      requested = row.index + 1
      views.accept({ ...row, requested }, 0, run)
    }
    photo(seed)
    const guide = mountRescanGuide(
      cam.element,
      () => ({
        scope: run,
        tracking: true,
        requested,
        poseAgeMs: 0,
        tags: [],
        gap: null,
        captureIndex: 0,
        seen: 0,
        patches: views.patches(walls, 0, run, requested, view.pose),
      }),
      noop,
      noop,
      (patch) => {
        overlay.patch = patch
      },
    )
    guide.start()
    for (let i = 0; i < walls.length * 4 && overlay.patch?.key !== key; i++)
      document.querySelector('.fp-guide-step').click()
    if (overlay.patch?.key !== key) throw Error('Different target for ' + name)
    photo(view)
    guide.update()
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    overlay.frame()
    const card = document.querySelector('.fp-guide')
    window.turnAway = async (pose, jpeg) => {
      img.src = jpeg
      await img.decode()
      document.querySelector('canvas').getContext('2d').drawImage(img, 0, 0)
      view = { ...view, pose }
      guide.update()
      overlay.frame()
    }
    window.rescanTurn = async (question, pose) => {
      const { askScene } = await mod('agents/scene-client.ts')
      if (pose) view = { ...view, pose } // tracking event, no saved photo
      const target = {
        live: { tracking:true, observations:[] },
        guiding: guide.guiding(),
        rescan: intent => guide.talk(intent, {}),
      }
      const reply = await askScene(target, question, [], new AbortController().signal)
      if (!reply.local || (reply.applyGuide && !reply.applyGuide())) throw Error('Remote or stale rescan turn')
      return { question, answer:reply.answer, guiding:guide.guiding(), patch:overlay.patch }
    }
    window.reviseMap = (openings, skip) => {
      walls.push(...openings)
      guide.update()
      if (skip) document.querySelector('.fp-guide-step').click()
      overlay.frame()
      return {
        patch: overlay.patch, done: card.classList.contains('is-done'),
        title: card.querySelector('.fp-guide-title')?.textContent,
        detail: card.querySelector('.fp-guide-detail')?.textContent,
      }
    }
    window.nextView = async (row, jpeg, packed) => {
      if (packed) {
        const { coverageDepth } = await mod('capture/coverage-depth.ts')
        const { projectToFrame } = await mod('shared/frame-projection.ts')
        const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0))
        const u16 = new DataView(bytes.buffer)
        const meters = Float32Array.from({ length: bytes.length / 2 }, (_, i) => u16.getUint16(i * 2, true) / 1000)
        const hit = overlay.patch && projectToFrame(row, overlay.patch.point, {farM:16})
        row.coverageDepth = coverageDepth(
          {
            meters,
            width: lens.width,
            height: lens.height,
            registration: 'color-frame',
            intrinsics: row.intrinsics,
          },
          row.intrinsics,
          hit ? {...hit, key:overlay.patch.key} : undefined,
        )
        if (!row.coverageDepth) throw Error('Failed to register the simulated lens')
      }
      img.src = jpeg
      await img.decode()
      document.querySelector('canvas').getContext('2d').drawImage(img, 0, 0)
      view = row
      tiles.observe({ ...row.pose, fovYDeg: provider.getCameraFovY(), aspect: 4 / 3 }, floor, 1 / 24)
      cam.drawFootprint({ name, ...tiles.snapshot() }, { state: 'live', walls: true }, performance.now())
      photo(row)
      const progress = guide.update()
      overlay.frame()
      const xr = await mod('ar/xr-walk-hud.ts')
      const panel = xr.readWalk(cam.element, 'walk', [], 0)
      const done = card.classList.contains('is-done')
      if (done !== (panel.guide === 'done')) throw Error('XR and mobile disagree')
      return {
        done, evidence: card.dataset.evidence, state: progress?.state, pinned: overlay.patch?.key === key,
        title: card.querySelector('.fp-guide-title')?.textContent,
        detail: card.querySelector('.fp-guide-detail')?.textContent,
        repeatedBlock: progress?.repeatedBlock === true,
      }
    }
    return {
      done: card.classList.contains('is-done'),
      evidence: card.dataset.evidence,
      reticle: !!document.querySelector('.fp-patch-reticle:not([hidden])'),
    }
  }, input)
  if (output) await page.screenshot({ path: output })
  return result
}

// Aim before the registered shot is saved, then look away. A status
// question must keep the original pin. Only the return earns evidence.
async function converse(page, input, folder, expected) {
  const {first, wrong, side} = JSON.parse(await readFile(join(folder,'branch.json'),'utf8'))
  assert(expected.registered && expected.key === input.key && first.sha256 === input.view.sha256)
  const chat = []
  async function ask(question, pose) {
    const turn = await page.evaluate(([q,p]) => window.rescanTurn(q,p), [question,pose])
    chat.push({question,answer:turn.answer})
    return turn
  }
  async function present(label, row) {
    const bytes = await readFile(join(folder,label+'.jpg'))
    assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256)
    const packed = label === 'side' && await readFile(join(folder,'side.u16le'))
    return page.evaluate(([row,image,z]) => window.nextView(row,image,z),
      [row,'data:image/jpeg;base64,'+bytes.toString('base64'),packed && packed.toString('base64')])
  }
  const pin = await ask('Rescan this wall',side.pose)
  assert(pin.guiding && pin.patch?.aimed)
  const hit = projectToFrame(side,pin.patch.point,{farM:16})
  assert(hit && Math.hypot(hit.u-side.intrinsics.cx,hit.v-side.intrinsics.cy)<.001)
  assert.equal((await ask('Did you get it?')).patch?.key,pin.patch.key)
  assert.equal((await present('wrong',wrong)).state,'pending')
  assert.equal((await ask('How about now?')).patch?.key,pin.patch.key)
  const {state} = await present('side',side)
  assert.equal(state,expected.guidedDone ? 'support' : 'pending')
  const reply = await ask('Did you get it?')
  assert.equal(/Depth matches/.test(reply.answer),state === 'support')
  let follow
  if (followUps) {
    // Now turn away again, without saving another frame. "This wall" and
    // "it" refer to different things. An explicit retry must preserve the
    // original coordinates but require a new exposure, even after success.
    const bytes = await readFile(join(folder,'wrong.jpg'))
    await page.evaluate(([pose,image]) => window.turnAway(pose,image),
      [wrong.pose,'data:image/jpeg;base64,'+bytes.toString('base64')])
    const other = await ask('Did you get this wall?')
    const original = await ask('Did you get it?')
    const retry = await ask('Rescan it')
    const help = await ask('Rescan help')
    const recheck = await ask('Did you get it?')
    follow = {
      pointedRefused: /isn’t the marked spot/i.test(other.answer),
      wrongDepthClaim: /Depth matches/.test(other.answer),
      originalDepth: /Depth matches/.test(original.answer),
      sameSpotRestarted: retry.patch?.key === pin.patch.key && retry.patch?.since === side.index+1,
      recoveryCue: /turn (left|right|around)/i.test(help.answer),
      staleDepthAfterRetry: /Depth matches/.test(recheck.answer),
    }
    assert.equal(follow.originalDepth, state === 'support')
    if (requireFollowUps) {
      assert(follow.pointedRefused && !follow.wrongDepthClaim, 'Credited the wrong wall in ' + folder)
      assert(follow.sameSpotRestarted && !follow.staleDepthAfterRetry, 'Reused old evidence in ' + folder)
      assert(follow.recoveryCue, 'No return direction in ' + folder)
    }
    await page.screenshot({path:join(folder,'retry.png')})
  }
  const stop = await ask('Stop guiding me')
  assert(!stop.guiding && !stop.patch)
  return {state,chat,follow}
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 840, height: 390 },
    isMobile: true,
    hasTouch: true,
  })
  // No HMR during the paired capture. A dev-server restart or page reload
  // would discard the chosen patch between camera updates.
  await page.routeWebSocket('**/*', () => {})
  const nonGetRequests = []
  if (conversation) await page.route('**/*', route => {
    if (route.request().method() === 'GET') return route.continue()
    nonGetRequests.push(route.request().method())
    return route.abort()
  })
  await page.route('**/guided-replay', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/styles/app.css">' +
        '<body class="page-scan"><canvas id="camerafeed" width="480" height="360" style="height:390px;width:520px;top:0;left:0;margin:0"></canvas><main></main></body>',
    }),
  )
  const summary = {}
  const expected = conversation && JSON.parse(await readFile(out+'.json','utf8'))
  for (const d of await readdir(walks, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^[a-z0-9-]+$/i.test(d.name)) continue
    const name = d.name,
      folder = join(out, name)
    if (!conversation) await mkdir(folder, { recursive: true })
    const { input, frames } = await scenario(name)
    if (conversation) {
      await show(page,after,input)
      summary[name] = await converse(page,input,folder,expected[name])
      console.log(name,summary[name].state)
      continue
    }
    if (confirmMode) {
      const { confirm } = await import('./guided-confirmation.mjs')
      const cue = await show(page, after, input, join(folder, 'cue.png'))
      assert(!cue.done && cue.reticle && cue.evidence === 'image')
      summary[name] = await confirm(page, folder, join(rooms, name), input, frames, registered, recover, upper)
      console.log(name, summary[name])
      continue
    }
    const a = await show(page, before, input, join(folder, 'before.png'))
    const b = await show(page, after, input, join(folder, 'after.png'))
    assert(a.evidence === 'image' && b.evidence === 'image' && !b.done && b.reticle, JSON.stringify({ name, a, b }))
    summary[name] = {
      frame: input.view.index,
      sha256: input.view.sha256,
      target: 'wall',
      key: input.key,
      beforeDone: a.done,
      afterDone: b.done,
      beforeReticle: a.reticle,
      afterReticle: b.reticle,
    }
    console.log(name, summary[name].frame, a.done, b.done)
  }
  assert(Object.keys(summary).length)
  if (conversation) {
    assert.deepEqual(nonGetRequests,[])
    assert.deepEqual(Object.keys(summary).sort(),Object.keys(expected).sort())
    await writeFile(out+(followUps ? '-follow-ups' : '-conversation')+'.json',JSON.stringify({nonGetRequests,rooms:summary},null,2)+'\n')
  } else await writeFile(confirmMode ? out + '.json' : join(out, 'result.json'), JSON.stringify(summary, null, 2) + '\n')
} finally {
  await browser.close()
}
