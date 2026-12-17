// Offline texture replay. Usage: node scripts/check-simulator-textures.mjs CAPTURES BEFORE_ROOMS AFTER_ROOMS OUT [--watch SECONDS] [--native] [ROOM ...]
// --native compares AFTER_ROOMS/<room>-native candidates. A normal run uses packed rooms with 176 cameras.
// The check uses calibrated, in-sample photos. It is not a novel-view or survey-accuracy benchmark.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, stat, readdir, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import sharp from 'sharp'

const {
  positionals,
  values: { native, watch },
} = parseArgs({
  allowPositionals: true,
  options: { native: { type: 'boolean' }, watch: { type: 'string', default: '0' } },
})
assert(Number.isFinite(+watch) && +watch >= 0, 'Watch time must be a non-negative number of seconds')
const [captures, beforeRooms, afterRooms, output, ...selected] = positionals
assert(output, 'Supply CAPTURES BEFORE_ROOMS AFTER_ROOMS OUT [--watch SECONDS] [--native] [ROOM ...]')

const sha = (b) => createHash('sha256').update(b).digest('hex')
const implementation = sha(await readFile(new URL(import.meta.url)))
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const exists = async (path) =>
  stat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
async function save(file, data) {
  const tmp = file + '.' + process.pid + '.tmp'
  await writeFile(tmp, data)
  await rename(tmp, file)
}
const width = 420,
  height = 440,
  near = 0.025,
  far = 100
// Four level headings, three diagonal views plus a steep view each of floor and ceiling.
const views = [0, 4, 9, 13, 19, 25, 31, 55, 37, 43, 49, 54]
const require = createRequire(import.meta.url)
const build = dirname(require.resolve('three'))
const modules = new Map([
  ['/three.module.js', join(build, 'three.module.js')],
  ['/three.core.js', join(build, 'three.core.js')],
  ...['loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js', 'utils/SkeletonUtils.js'].map((path) => [
    '/' + path,
    require.resolve('three/addons/' + path),
  ]),
])

async function openReplay(browser, before, after) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const origin = 'http://127.0.0.1:48191'
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script type="importmap">{"imports":{"three":"/three.module.js"}}</script>',
      })
    if (modules.has(path)) return route.fulfill({ contentType: 'text/javascript', path: modules.get(path) })
    if (path === '/before.glb' || path === '/after.glb')
      return route.fulfill({
        contentType: 'model/gltf-binary',
        body: path === '/before.glb' ? before : after,
      })
    return route.abort()
  })
  await page.goto(origin)
  const revision = await page.evaluate(
    async ({ width, height, near, far }) => {
      const T = await import('three')
      const { GLTFLoader } = await import('/loaders/GLTFLoader.js')
      const renderer = new T.WebGLRenderer({
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
      })
      renderer.setSize(width, height)
      renderer.toneMapping = T.NoToneMapping
      renderer.outputColorSpace = T.SRGBColorSpace
      renderer.setClearColor(0, 0)
      const loader = new GLTFLoader()
      const scenes = await Promise.all(
        ['before', 'after'].map(async (key) => (await loader.loadAsync('/' + key + '.glb')).scene),
      )
      const camera = new T.PerspectiveCamera(50, width / height, near, far)
      window.draw = (c) => {
        const { fx, fy, cx, cy, w, h } = c
        camera.position.fromArray(c.position)
        camera.quaternion.fromArray(c.rotation).normalize()
        camera.updateMatrixWorld(true)
        // Right-handed OpenXR camera along -Z. The principal point is off-centre.
        const n = camera.near
        camera.projectionMatrix.makePerspective(
          (-cx * n) / fx,
          ((w - cx) * n) / fx,
          (cy * n) / fy,
          (-(h - cy) * n) / fy,
          n,
          camera.far,
        )
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
        if (
          c.transform.some((row, i) =>
            row.some((v, j) => Math.abs(camera.matrixWorld.elements[4 * j + i] - v) > 1e-5),
          )
        )
          throw Error('Camera pose mismatch')
        const check = new T.Vector3(0.1, -0.2, -2).applyMatrix4(camera.matrixWorld).project(camera)
        if (
          Math.abs(((1 + check.x) * w) / 2 - cx - 0.05 * fx) > 1e-4 ||
          Math.abs(((1 - check.y) * h) / 2 - cy - 0.1 * fy) > 1e-4
        )
          throw Error('Camera calibration mismatch')
        return scenes.map((scene) => {
          renderer.render(scene, camera)
          if (!renderer.info.render.triangles || renderer.getContext().isContextLost())
            throw Error('Surface did not render')
          return renderer.domElement.toDataURL('image/png').split(',')[1]
        })
      }
      return T.REVISION
    },
    { width, height, near, far },
  )
  return { page, revision }
}

function compare(source, before, after) {
  assert.equal(source.length, 3 * width * height)
  assert.equal(before.length, 4 * width * height)
  assert.equal(after.length, 4 * width * height)
  const result = {
    pixels: width * height,
    common: 0,
    before: { sum: 0, covered: 0, common: 0, holes: 0, gapRuns: [] },
    after: { sum: 0, covered: 0, common: 0, holes: 0, gapRuns: [] },
  }
  for (let i = 0; i < result.pixels; i++) {
    const same = before[i * 4 + 3] >= 128 && after[i * 4 + 3] >= 128
    if (same) result.common++
    for (let k = 0; k < 2; k++) {
      const dst = k ? result.after : result.before,
        rgb = k ? after : before
      const hole = rgb[4 * i + 3] < 128
      if (hole) {
        dst.holes++
        // Preserve exact horizontal runs of fully or mostly transparent pixels
        // for the offline overlay. Never infer transparency from a JPEG colour.
        const last = dst.gapRuns.at(-1)
        if (i % width && last && last[0] + last[1] === i) last[1]++
        else dst.gapRuns.push([i, 1])
      }
      for (let j = 0; j < 3; j++) {
        const e = Math.abs(source[3 * i + j] - (hole ? 0 : rgb[4 * i + j]))
        dst.sum += e
        if (!hole) dst.covered += e
        if (same) dst.common += e
      }
    }
  }
  return result
}
function score(rows) {
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0)
  const pixels = sum((r) => r.pixels),
    common = sum((r) => r.common)
  const side = (k) => {
    const holes = sum((r) => r[k].holes)
    return {
      mae: sum((r) => r[k].sum) / (3 * pixels),
      holes,
      holeFraction: holes / pixels,
      coveredMae: pixels > holes ? sum((r) => r[k].covered) / (3 * (pixels - holes)) : null,
      commonMae: common ? sum((r) => r[k].common) / (3 * common) : null,
    }
  }
  return { pixels, common, before: side('before'), after: side('after') }
}

const labels = ['original', 'before', 'after']
const headings = ['Level', 'Floor', 'Ceiling']
const title = (key) => key.replace(/([a-z])([A-Z])/g, '$1 $2')
const metric = (sample) =>
  'MAE ' + sample.mae.toFixed(2) + '  ·  ' + sample.holes.toLocaleString('en-US') + ' gaps'
async function evidence(data, channels) {
  for (const quality of [82, 74, 65, 54]) {
    const jpg = await sharp(data, { raw: { width, height, channels } })
      .removeAlpha()
      .jpeg({ quality })
      .toBuffer()
    if (jpg.length <= 48000 || quality === 54) return jpg
  }
}
async function triptych(key, frame, images) {
  const pieces = images.map((input, i) => ({ input, left: i * width, top: 42 }))
  const extras = [
    title(key) + '  ·  ' + String(frame.index).padStart(4, '0'),
    metric(frame.before),
    metric(frame.after),
  ]
  const text = ['Original photo', 'Previous texture', 'Updated texture']
    .map(
      (name, i) =>
        '<text x="' +
        (i * width + 14) +
        '" y="27">' +
        name +
        '</text><text font-size="13" font-weight="400" text-anchor="end" fill="#ade6dc" x="' +
        ((i + 1) * width - 14) +
        '" y="26">' +
        extras[i] +
        '</text>',
    )
    .join('')
  const svg =
    '<svg width="' +
    3 * width +
    '" height="42"><g font-family="Arial,sans-serif" font-size="17" font-weight="600" fill="#fafbfb">' +
    text +
    '</g></svg>'
  pieces.push({ input: Buffer.from(svg), left: 0, top: 0 })
  return sharp({ create: { width: 3 * width, height: height + 42, channels: 3, background: '#112830' } })
    .composite(pieces)
    .jpeg({ quality: 90 })
    .toBuffer()
}

let browser
async function run(key) {
  assert(/^[A-Za-z0-9_-]+$/.test(key))
  const next = join(afterRooms, native ? key + '-native' : key),
    previous = join(beforeRooms, key),
    dest = join(output, key)
  if (!native && (!(await exists(join(next, 'packed'))) || !(await exists(join(next, 'chosen.json'))))) return
  if (!(await exists(join(next, 'surface.json'))) || !(await exists(join(next, 'surface.glb')))) return
  const surface = await read(join(next, 'surface.json'))
  if (surface.cameras !== 176) return
  const choice = native ? { room: key, method: 'native' } : await read(join(next, 'chosen.json'))
  const raw = await readFile(join(next, 'cameras.json'))
  const cameras = JSON.parse(raw).filter((c) => c.eye === 'left')
  const priorRaw = await readFile(join(previous, 'cameras.json'))
  const old = JSON.parse(priorRaw).filter((c) => c.eye === 'left')
  assert.equal(choice.room, key)
  const photos = []
  for (const index of views) {
    const c = cameras[index]
    assert.equal(c.file, 'frames/kf-' + String(index).padStart(4, '0') + '.jpg')
    for (const field of ['w', 'h', 'fx', 'fy', 'cx', 'cy', 'transform'])
      assert.deepEqual(c[field], old[index][field])
    assert(c.w * height === c.h * width && c.fx > 0 && c.fy > 0)
    const photo = await readFile(join(captures, key, c.file))
    assert.equal(sha(photo), c.sha256)
    photos.push(photo)
  }
  const before = await readFile(join(previous, 'surface.glb')),
    after = await readFile(join(next, 'surface.glb'))
  const sources = {
    implementation,
    priorCameras: sha(priorRaw),
    previous: sha(before),
    updated: sha(after),
    cameras: sha(raw),
    marker: (await exists(join(next, 'RENDER_OK')))?.mtimeMs ?? null,
    choice,
  }
  const id = sha(JSON.stringify(sources))
  const report = join(dest, 'score.json')
  if (await exists(report)) {
    const cached = await read(report)
    const names = [
      'triptych.jpg',
      ...views.flatMap((index) =>
        labels.map((label) => String(index).padStart(4, '0') + '-' + label + '.jpg'),
      ),
    ]
    if (
      cached.id === id &&
      (await Promise.all(names.map((file) => exists(join(dest, file))))).every((s) => s?.size)
    )
      return cached
  }
  await mkdir(dest, { recursive: true })
  if (!browser)
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
    })
  const { page, revision } = await openReplay(browser, before, after)
  try {
    const rows = [],
      frames = []
    for (const index of views) {
      const c = cameras[index],
        stem = String(index).padStart(4, '0')
      const photo = photos[rows.length]
      const image = sharp(photo)
      const size = await image.metadata()
      assert(size.width === c.w && size.height === c.h)
      const original = await image
        .resize(width, height, { fit: 'fill' })
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer()
      const encoded = await page.evaluate((c) => window.draw(c), c)
      const pair = await Promise.all(
        encoded.map((data) => sharp(Buffer.from(data, 'base64')).ensureAlpha().raw().toBuffer()),
      )
      const row = compare(original, ...pair)
      rows.push(row)
      const images = await Promise.all([original, ...pair].map((buffer, i) => evidence(buffer, i ? 4 : 3)))
      const files = labels.map((label) => stem + '-' + label + '.jpg')
      await Promise.all(files.map((f, i) => save(join(dest, f), images[i])))
      frames.push({
        index,
        direction: headings[Math.floor(frames.length / 4)],
        source: c.file,
        camera: {
          position: c.position,
          rotation: c.rotation,
          fx: c.fx,
          fy: c.fy,
          cx: c.cx,
          cy: c.cy,
          w: c.w,
          h: c.h,
        },
        gapRuns: [row.before.gapRuns, row.after.gapRuns],
        sha256: c.sha256,
        priorImageIdentical: c.sha256 === old[index].sha256,
        files,
        ...score([row]),
      })
    }
    const overall = score(rows)
    const distance = (f) =>
      Math.abs(f.before.mae - overall.before.mae) + Math.abs(f.after.mae - overall.after.mae)
    const representative = frames.slice(0, 4).sort((a, b) => distance(a) - distance(b))[0]
    const images = await Promise.all(representative.files.map((f) => readFile(join(dest, f))))
    await save(join(dest, 'triptych.jpg'), await triptych(key, representative, images))
    const summary = {
      key,
      id,
      sources,
      revision,
      engine: 'Chromium ' + browser.version(),
      width,
      height,
      near,
      far,
      views: views.length,
      representative: representative.index,
      projection:
        'Three.js WebGL, no tone mapping or antialiasing, sRGB output. OpenXR STAGE in metres, Y up, camera looking along local -Z. Rotation is xyzw. Intrinsics in original image pixels.',
      transparency:
        'Each frame stores gapRuns for previous then updated. Each pair is the zero-based row-major pixel start and horizontal length in the replay resolution.',
      selection:
        'Four headings at eye level, four downward and four upward. The representative is the level view closest to the two room means.',
      directions: Object.fromEntries(headings.map((h, i) => [h, score(rows.slice(i * 4, i * 4 + 4))])),
      method:
        'In-sample RGB MAE in 8-bit sRGB, original resized with Lanczos3. Alpha < 128 counts as a transparent hole and contributes black to MAE. Opaque slate and inferred pixels still count as visible. commonMae compares pixels visible in both. Errors precede JPEG evidence encoding.',
      ...overall,
      frames,
    }
    await save(report, JSON.stringify(summary, null, 2) + '\n')
    console.log(key, metric(overall.before), '→', metric(overall.after))
    return summary
  } finally {
    await page.close()
  }
}

// Embed only local relative evidence links so a copied report can be opened without a server.
function reviewPage(rooms) {
  const data = rooms.map(({ key, views, representative, frames, sources, before, after }) => ({
    key,
    name: title(key),
    views,
    representative,
    frames,
    model: sources.choice.method,
    before,
    after,
  }))
  return `<!doctype html>
<html lang="en"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Texture replay · Companion Scan</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101c20;color:#f3f6f7;font:15px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1400px;margin:auto;padding:clamp(16px,4vw,50px)}header,nav,figcaption{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
header{border-bottom:1px solid #365158;padding-bottom:18px}header strong,a{color:#85e2ce}h1{letter-spacing:-.04em;font-size:clamp(24px,3.1vw,43px);margin:0}
nav{margin:22px 0 10px}select,button{background:#1a3036;border:1px solid #45616a;color:inherit;font:inherit;border-radius:7px;padding:9px;cursor:pointer}
label{display:inline-flex;align-items:center;gap:10px;color:#c7dadd}select:hover,button:hover{border-color:#85e2ce}button{padding-inline:14px}
.preview{position:relative}canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated}
#mask{width:17px;height:17px;margin:0;accent-color:#ff538e}
section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}img{display:block;width:100%;aspect-ratio:420/440;background:#000;border-radius:5px}
figure{margin:0}figcaption{padding:10px 2px;font-weight:600}small,p{color:#bbcfd4}small{font-weight:400}p{max-width:85ch;margin:14px 0}
footer{border-top:1px solid #365158;margin-top:24px;padding-top:8px}#stats{color:#9be5d2;font-size:16px}
@media(max-width:820px){section{grid-template-columns:1fr}figure{max-width:520px;margin:auto;width:100%}nav{align-items:flex-start;flex-direction:column}}
</style>
<main>
<header><div><strong>Companion Scan</strong><h1>Texture replay</h1></div><span>Meta XR Simulator · Left eye · 420 × 440</span></header>
<nav>
<label>Room <select id="room"></select></label>
<label><input type="checkbox" id="mask"> Highlight gaps in pink</label>
<div><button id="prev" aria-label="Previous view">←</button> <select id="view" aria-label="Camera view"></select>
<button id="next" aria-label="Next view">→</button></div>
</nav>
<section>
<figure><figcaption>Original image <small></small></figcaption><img alt="Original simulator image"></figure>
<figure><figcaption>Previous texture <small></small></figcaption><div class="preview"><img alt="Previous calibrated render"><canvas width="420" height="440" aria-hidden="true"></canvas></div></figure>
<figure><figcaption>Updated texture <small></small></figcaption><div class="preview"><img alt="Updated calibrated render"><canvas width="420" height="440" aria-hidden="true"></canvas></div></figure>
</section>
<p id="stats" aria-live="polite"></p>
<footer>
<p>Each room uses 12 original camera views. Lower mean absolute error (MAE) means a closer RGB match on a 0–255 scale. A gap is a transparent pixel, scored as black. Opaque estimates count as visible.</p>
<p>These views contributed to the textures. This comparison tests how closely each model reproduces those images. Physical accuracy and new viewpoints need separate checks.</p>
<a id="details">Room scores</a> · <a href="summary.json">All scores</a>
</footer>
</main>
<script>
const rooms=${JSON.stringify(data).replaceAll('<', '\\u003c')}
const byId=id=>document.getElementById(id),room=byId('room'),view=byId('view')
rooms.forEach(r=>room.add(new Option(r.name,r.key)))
if(rooms.some(r=>r.key==='GameRoom'))room.value='GameRoom'
const metric=side=>'MAE '+side.mae.toFixed(2)+' · '+side.holes.toLocaleString()+' gaps'
function showGaps(){
 const frame=rooms[room.selectedIndex].frames[view.selectedIndex]
 document.querySelectorAll('canvas').forEach((canvas,i)=>{
   const ctx=canvas.getContext('2d')
   ctx.clearRect(0,0,canvas.width,canvas.height)
   if(!byId('mask').checked)return
   ctx.fillStyle='#ff1b75'
   for(const [start,length] of frame.gapRuns[i])ctx.fillRect(start%canvas.width,Math.floor(start/canvas.width),length,1)
 })
}
byId('mask').onchange=showGaps
function showFrame(){
 const r=rooms[room.selectedIndex],f=r.frames[view.selectedIndex]
 document.querySelectorAll('figure').forEach((figure,i)=>{
   figure.querySelector('img').src=r.key+'/'+f.files[i]
   figure.querySelector('small').textContent=i===0?'Frame '+String(f.index).padStart(4,'0'):metric(i===1?f.before:f.after)
 })
 byId('stats').textContent=r.name+' · '+(r.model==='native'?'Native mesh':'Reconstructed mesh')+' · All '+r.views+' views · MAE '+r.before.mae.toFixed(2)+' → '+r.after.mae.toFixed(2)+' · Gap pixels '+r.before.holes.toLocaleString()+' → '+r.after.holes.toLocaleString()
 byId('details').href=r.key+'/score.json'
 showGaps()
}
function showRoom(){
 const r=rooms[room.selectedIndex]
 view.replaceChildren()
 r.frames.forEach(f=>view.add(new Option(f.direction+' · '+String(f.index).padStart(4,'0'),f.index)))
 view.value=String(r.representative)
 showFrame()
}
room.onchange=showRoom
view.onchange=showFrame
for(const [id,step] of [['prev',-1],['next',1]])byId(id).onclick=()=>{
 view.selectedIndex=(view.selectedIndex+view.length+step)%view.length
 showFrame()
}
showRoom()
</script></html>`
}

async function publish(rooms) {
  if (!rooms.length) return
  const total = (f) => rooms.reduce((s, r) => s + f(r), 0)
  const pixels = total((r) => r.pixels),
    common = total((r) => r.common)
  const side = (k) => {
    const holes = total((r) => r[k].holes)
    return {
      holes,
      holeFraction: holes / pixels,
      mae: total((r) => r[k].mae * r.pixels) / pixels,
      coveredMae:
        pixels > holes ? total((r) => r[k].coveredMae * (r.pixels - r[k].holes)) / (pixels - holes) : null,
      commonMae: common ? total((r) => r[k].commonMae * r.common) / common : null,
    }
  }
  const summary = {
    method: rooms[0].method,
    views: total((r) => r.views),
    pixels,
    common,
    before: side('before'),
    after: side('after'),
    rooms: rooms.map((r) => ({
      key: r.key,
      model: r.sources.choice.method,
      candidateSha256: r.sources.updated,
      renderReady: !!r.sources.marker,
      priorImagesIdentical: r.frames.every((f) => f.priorImageIdentical),
      before: r.before,
      after: r.after,
      score: r.key + '/score.json',
      triptych: r.key + '/triptych.jpg',
    })),
  }
  await save(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  await save(join(output, 'index.html'), reviewPage(rooms))
  console.log('Total', summary.views, 'views', metric(summary.before), '→', metric(summary.after))
}

// Poll file metadata only between passes. A changed marker, camera file or GLB
// triggers a digest check. Re-render through a new page for each changed room.
async function inspect() {
  const folders = (await readdir(afterRooms, { withFileTypes: true }))
    .filter((f) => f.isDirectory())
    .map((f) => f.name)
  const keys = selected.length
    ? selected
    : (native ? folders.filter((k) => k.endsWith('-native')).map((k) => k.slice(0, -7)) : folders).sort()
  const stamps = await Promise.all(
    keys.map(async (key) => {
      assert(/^[A-Za-z0-9_-]+$/.test(key))
      const next = join(afterRooms, native ? key + '-native' : key)
      const files = ['RENDER_OK', 'packed', 'surface.json', 'chosen.json', 'surface.glb', 'cameras.json'].map(
        (file) => join(next, file),
      )
      files.push(join(beforeRooms, key, 'surface.glb'), join(beforeRooms, key, 'cameras.json'))
      const statuses = await Promise.all(files.map(exists))
      return statuses.map((s) => (s ? [s.mtimeMs, s.size, s.ino] : null))
    }),
  )
  return { keys, stamp: JSON.stringify({ keys, stamps }) }
}
const deadline = Date.now() + 1000 * Number(watch)
let last
try {
  for (;;) {
    const { keys, stamp } = await inspect()
    if (last !== stamp) {
      const rooms = []
      for (const key of keys) {
        const result = await run(key)
        if (result) rooms.push(result)
      }
      await publish(rooms)
      last = stamp
    }
    if (Date.now() >= deadline) break
    await delay(Math.min(2500, deadline - Date.now()))
  }
} finally {
  await browser?.close()
}
