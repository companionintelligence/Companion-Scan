// node scripts/recognition/check-photos.mjs <replay-dir> <frames-dir> <report-dir>
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { recoveredPose } from '../../src/viewer/photo-review-render.ts'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import assert from 'node:assert/strict'
const [run, photos, out] = process.argv.slice(2).map((s) => resolve(s))
assert(out, 'Pass the replay output, views.py frames and report directory')
const scenes = JSON.parse(await readFile('public/simulation/environments.json', 'utf8'))
assert.equal(scenes.length, 15)
await mkdir(out, { recursive: true })
const server = await createServer({
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { include: ['three', 'three/addons/loaders/GLTFLoader.js'] },
  plugins: [
    {
      name: 'review-harness',
      resolveId(id) {
        if (id === '/review-harness.js') return id
      },
      load(id) {
        if (id === '/review-harness.js')
          return `
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {createReviewRenderer} from '/src/viewer/photo-review-render.ts'
window.capture = async (yaw) => {
 const gltf = await new GLTFLoader().loadAsync('/fixture.glb')
 const meshes=[],objects=[]
 gltf.scene.traverse(node=>{
   if(node.isMesh && node.material.map)meshes.push(node)
   if(node.userData.objectId && node.userData.label)objects.push({node,id:node.userData.objectId,label:node.userData.label})
 })
 const renderer=createReviewRenderer(gltf.scene,meshes,objects)
 const views=[]
 try{
  for(const [index,heading,hfov,bias] of [[0,0,90,8],[1,-16,80,-6],[2,16,80,5]]){
   const image=new Image()
   image.src='/source/'+index
   await image.decode()
   const f=480/Math.tan(hfov*Math.PI/360)
   const pose={position:new T.Vector3(),rotation:new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-(yaw+heading+bias)*Math.PI/180)}
   views.push(renderer.capture({frameId:index+'.jpg',pose,intrinsics:{width:960,height:720,fx:f,fy:f}},image))
  }
 } finally { renderer.dispose() }
 return {views, tags:objects.length}
}`
      },
    },
  ],
})
let browser
const results = []
try {
  await server.listen()
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  const url = server.resolvedUrls.local[0]
  for (const { name, title, yaw } of scenes) {
    const page = await browser.newPage()
    page.on('pageerror', (e) => console.error(e.message))
    await page.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script type="module" src="/review-harness.js"></script>',
      }),
    )
    await page.route('**/fixture.glb', (r) => r.fulfill({ path: resolve(run, 'exports', name, 'scan.glb') }))
    await page.route(/\/source\/[012]$/, (r) =>
      r.fulfill({ path: resolve(photos, name, r.request().url().slice(-1) + '.jpg') }),
    )
    await page.goto(url)
    await page.waitForFunction(() => typeof window.capture === 'function', null, { timeout: 45000 })
    const { views, tags } = await page.evaluate((y) => window.capture(y), yaw)
    await page.close()
    const result = spawnSync(
      process.env.SCAN_PHOTO_REVIEW_PYTHON || 'python3',
      ['-B', 'scripts/photo_review/review.py'],
      {
        input: JSON.stringify({ views }),
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 35000,
      },
    )
    assert.equal(result.status, 0, String(result.error || result.stderr || 'Invalid review input'))
    const report = JSON.parse(result.stdout)
    report.scanId = name
    for (const [i, view] of report.views.entries()) {
      const rad = (-(yaw + [0, -16, 16][i] + [8, -6, 5][i]) * Math.PI) / 360
      const pose = {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: Math.sin(rad), z: 0, w: Math.cos(rad) },
      }
      view.recovered = recoveredPose({ frameId: view.frame, pose }, view.camera, views[i].lens)
    }
    await writeFile(resolve(out, name + '.json'), JSON.stringify(report))
    const measurements = report.views.map(({ camera }, i) => {
      const angle = ([8, -6, 5][i] * Math.PI) / 180
      const r = camera.rotation
      const trace =
        r && Math.cos(angle) * (r[0][0] + r[2][2]) + Math.sin(angle) * (r[0][2] - r[2][0]) + r[1][1]
      const errorDeg = r ? (Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * 180) / Math.PI : null
      return {
        mode: camera.mode,
        errorDeg,
        errorPx: camera.errorPx,
        inliers: camera.inliers,
        heldOut: camera.heldOut,
      }
    })
    const row = { name, title, tags, revision: report.revision, measurements, issues: report.issues }
    console.log(
      name,
      tags,
      measurements.map((m) => m.errorDeg?.toFixed(3) ?? 'unresolved').join(' '),
      report.issues.map((i) => i.kind + ' ' + i.score),
    )
    results.push(row)
  }
  await writeFile(resolve(out, 'summary.json'), JSON.stringify(results, null, 2))
  const receipts = JSON.parse(await readFile(resolve(run, 'results.json'), 'utf8'))
  assert.equal(receipts.stage, 'Compass')
  for (const r of results) {
    assert.equal(r.tags, receipts.scenes.find((s) => s.name === r.name)?.tags, r.name)
    assert(
      r.measurements.length === 3 && r.measurements.every((m) => m.mode === 'rotation' && m.errorDeg < 1),
      r.name,
    )
  }
} finally {
  await browser?.close()
  await server.close()
}
