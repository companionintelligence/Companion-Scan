// Native landscapes and portraits. Draw from the original app pixels at 30 fps.
// Crop and tap coordinates below are expressed at a 480px reference width.
import { createRequire } from 'node:module'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { edits, formats, destination, disclosure, plates } from './plan.mjs'
const photos = ['studio-camera', 'studio-find', 'window-camera', 'window-find']
export const external = [...photos, 'brand-mark', 'company']
export const detail = {
  ask: [
    [20, 849, 440, 174],
    [415, 920],
  ],
  evidence: [
    [20, 352, 440, 306],
    [400, 459],
  ],
  search: [
    [16, 282, 448, 151],
    [203, 387],
  ],
  choose: [
    [16, 460, 448, 377],
    [345, 803],
  ],
  place: [
    [14, 328, 452, 150],
    [49, 397],
  ],
  expiry: [
    [16, 117, 394, 125],
    [357, 169],
  ],
  agents: [
    [20, 0, 440, 203],
    [69, 84],
  ],
}
const sat = (x) => Math.max(0, Math.min(1, x))
const smooth = (x) => sat(x) ** 2 * (3 - 2 * sat(x))
const ease = (x) => 1 - (1 - sat(x)) ** 3
const json = (f) => JSON.parse(readFileSync(f))

export async function camera({ common, output, inputs }) {
  const { createCanvas, GlobalFonts, loadImage } = createRequire(join(output, 'render.cjs'))(
    '@napi-rs/canvas',
  )
  const { color } = await import(join(common, 'packages/video-kit/src/brand.ts'))
  for (const w of [500, 700]) {
    const path = join(common, 'styles/fonts/files/static/manrope-' + w + '.ttf')
    if (!GlobalFonts.registerFromPath(path, 'Scan' + w)) throw Error('Missing font ' + path)
  }
  const images = {}
  for (const name of [...plates, 'company']) {
    const dir = external.includes(name) ? inputs : join(output, 'work/ui')
    images[name] = await loadImage(join(dir, name + '.png'))
  }
  const backdrops = new Map(),
    typeSizes = new Map()
  function draw(canvas, { id: key, text, plate }, u, seconds, t) {
    const c = canvas.getContext('2d')
    const { width: w, height: h } = canvas
    const tall = h > w
    const pad = tall ? 80 : 96
    const center = tall ? 508 : 960
    const rise = 25 * (1 - ease(seconds * 4))
    if (!backdrops.has(w)) {
      const back = createCanvas(w, h)
      const layer = back.getContext('2d')
      const sky = layer.createRadialGradient(w * 0.7, h * 0.6, 40, w * 0.7, h * 0.6, Math.max(w, h) * 0.83)
      sky.addColorStop(0, '#0d4a51')
      sky.addColorStop(0.61, '#031e2a')
      sky.addColorStop(1, '#02151d')
      layer.fillStyle = sky
      layer.fillRect(0, 0, w, h)
      backdrops.set(w, back)
    }
    c.drawImage(backdrops.get(w), 0, 0)
    const font = (size, weight) => {
      c.font = size + 'px Scan' + weight
    }
    function label(str, x, y, size, fill, weight = 700, align = 'left') {
      font(size, weight)
      c.fillStyle = fill
      c.textAlign = align
      c.fillText(str, x, y)
    }
    function fit(im, x, y, width) {
      c.drawImage(
        im,
        x - width / 2,
        y - (width * im.height) / im.width / 2,
        width,
        (width * im.height) / im.width,
      )
    }
    function rounded(x, y, width, height, r) {
      c.beginPath()
      c.roundRect(x, y, width, height, r)
    }
    function ripple(x, y, frac) {
      const progress = sat(frac)
      c.save()
      c.globalAlpha = Math.sin(progress * Math.PI)
      c.beginPath()
      c.arc(x, y, 18 + 62 * ease(progress), 0, Math.PI * 2)
      c.strokeStyle = '#041821'
      c.lineWidth = 10
      c.stroke()
      c.strokeStyle = color.mint
      c.lineWidth = 5
      c.stroke()
      c.beginPath()
      c.arc(x, y, 10, 0, Math.PI * 2)
      c.fillStyle = color.mint
      c.fill()
      c.restore()
    }
    // A drifting technical dot grid sits behind the original UI.
    if (!photos.includes(plate)) {
      c.fillStyle = '#acfce721'
      c.beginPath()
      for (let x = 16; x < w; x += 48) for (let y = -16; y < h; y += 48) c.rect(x, y + ((t * 6) % 48), 2, 2)
      c.fill()
    }
    if (key === 'end') {
      const cy = tall ? 820 : 515
      fit(images['brand-mark'], center, cy - 198 + rise, 230)
      label('Explore Companion Scan.', center, cy + 27 + rise, tall ? 67 : 96, '#ffffff', 700, 'center')
      label(destination, center, cy + 139 + rise, tall ? 52 : 62, color.mint, 700, 'center')
      fit(images.company, center, cy + 335, 408)
      return
    }
    const im = images[plate]
    if (photos.includes(plate)) {
      // Keep the two tags together and away from the portrait platform rail.
      const size = (tall ? 1130 : 1090) * (1 + 0.084 * smooth(u))
      const x = (tall ? 474 : 1410) + (smooth(u) - 0.5) * 12
      const y = tall ? 950 : 534
      const factor = size / 480
      const px = x - size / 2
      const py = y - 501 * factor
      c.save()
      c.beginPath()
      c.rect(0, 0, w, h)
      c.clip()
      c.drawImage(im, px, py, size, (size * im.height) / im.width)
      const fade = tall ? c.createLinearGradient(0, 0, 0, h) : c.createLinearGradient(0, 0, w, 0)
      if (tall) {
        for (const [offset, alpha] of [
          [0, 1],
          [0.293, 1],
          [0.43, 0],
          [0.663, 0],
          [0.805, 1],
          [1, 1],
        ])
          fade.addColorStop(offset, 'rgba(3,25,35,' + alpha + ')')
      } else {
        for (const [offset, alpha] of [
          [0, 0.1],
          [0.31, 0.25],
          [0.416, 1],
          [0.46, 1],
          [0.64, 0],
          [1, 0],
        ])
          fade.addColorStop(offset, 'rgba(3,25,35,' + alpha + ')')
      }
      c.fillStyle = fade
      c.fillRect(0, 0, w, h)
      c.restore()
      if (plate.endsWith('-find')) {
        const [ax, ay] = key === 'confirm' ? [321, 493] : [263, 488]
        ripple(px + ax * factor, py + ay * factor, (u - 0.08) * 2)
      }
    } else {
      const [[sx, sy, sw, sh], [tx, ty]] = detail[key]
      const k = im.width / 480
      const scale = Math.min((tall ? 836 : 895) / sw, (tall ? 602 : 730) / sh) * (0.964 + 0.036 * smooth(u))
      const dw = sw * scale,
        dh = sh * scale
      const dx = (tall ? center : 1363) - dw / 2,
        dy = (tall ? 915 : 538) - dh / 2 + rise
      c.save()
      rounded(dx, dy, dw, dh, 30)
      c.clip()
      c.drawImage(im, sx * k, sy * k, sw * k, sh * k, dx, dy, dw, dh)
      c.restore()
      rounded(dx, dy, dw, dh, 30)
      c.strokeStyle = '#80e3db8f'
      c.lineWidth = 2
      c.stroke()
      ripple(dx + (tx - sx) * scale, dy + (ty - sy) * scale, (u - 0.5) * 2.1)
    }
    const brandY = tall ? 310 : 115
    fit(images['brand-mark'], pad + 36, brandY, 86)
    label('Companion Scan', pad + 93, brandY + 13, 39, '#ffffff')
    label(
      disclosure,
      tall ? 928 : pad + 94,
      tall ? brandY + 9 : brandY + 57,
      26,
      color.sageTeal,
      700,
      tall ? 'right' : 'left',
    )
    const lines = text.split('\n')
    const cacheKey = w + text
    let size = typeSizes.get(cacheKey) ?? (tall ? 86 : 98)
    font(size, 700)
    while (lines.some((line) => c.measureText(line).width > (tall ? 848 : 734))) font(--size, 700)
    typeSizes.set(cacheKey, size)
    const top = tall ? 378 + size : 536 - size * 0.24
    label(lines[0], pad, top + rise, size, '#ffffff')
    label(lines[1], pad, top + size * 1.13 + rise, size, color.mint)
    if (photos.includes(plate) && tall) return
    // Thin time ruler. No controls or counters over the film.
    c.fillStyle = '#94e5d52a'
    c.fillRect(pad, tall ? 1244 : 995, tall ? 852 : 720, 4)
    c.fillStyle = color.mint
    c.fillRect(pad, tall ? 1244 : 995, (tall ? 852 : 720) * (t / 15), 4)
  }
  return { createCanvas, draw }
}

export async function render(options, proof = false) {
  const { output } = options
  const { createCanvas, draw } = await camera(options)
  mkdirSync(join(output, 'qa'), { recursive: true })
  for (const { id } of edits) {
    if (options.story && options.story !== id) continue
    const dir = join(output, 'work', id)
    const plan = json(join(dir, 'plan.json'))
    for (const format of formats) {
      const { w, h } = plan.canvases[format]
      const canvas = createCanvas(w, h)
      const stem = id + '-' + format
      const shotFrame = (shot, i) => draw(canvas, shot, i / shot.frames, i / 30, shot.start + i / 30)
      if (proof) {
        const grid = createCanvas((w / 4) * plan.shots.length, h / 4)
        for (const [i, shot] of plan.shots.entries()) {
          shotFrame(shot, Math.floor(shot.frames * 0.72))
          grid.getContext('2d').drawImage(canvas, (i * w) / 4, 0, w / 4, h / 4)
        }
        writeFileSync(join(output, 'qa', stem + '.png'), grid.toBuffer('image/png'))
        continue
      }
      const encoder = process.env.SCAN_CPU
        ? ['-c:v', 'libx264', '-crf', '16', '-threads', '3', '-preset', 'veryfast']
        : ['-c:v', 'h264_videotoolbox', '-b:v', '12M']
      const ffmpeg = spawn(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-nostdin',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgba',
          '-s',
          w + 'x' + h,
          '-r',
          '30',
          '-i',
          'pipe:0',
          '-i',
          join(dir, 'master.m4a'),
          '-map',
          '0:v',
          '-map',
          '1:a',
          '-vf',
          'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
          ...encoder,
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-c:a',
          'copy',
          '-movflags',
          '+faststart',
          join(output, stem + '.mp4'),
        ],
        { stdio: ['pipe', 'ignore', 'inherit'] },
      )
      const ended = once(ffmpeg, 'close')
      for (const shot of plan.shots)
        for (let i = 0; i < shot.frames; i++) {
          shotFrame(shot, i)
          // Skia's data buffer aliases the canvas. Wait for this frame to drain.
          await new Promise((resolve, reject) =>
            ffmpeg.stdin.write(canvas.data(), (e) => (e ? reject(e) : resolve())),
          )
        }
      ffmpeg.stdin.end()
      if ((await ended)[0] !== 0) throw Error('Encoder stopped for ' + stem)
      console.log(stem, 'encoded')
    }
  }
}
