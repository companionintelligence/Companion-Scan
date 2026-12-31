#!/usr/bin/env node
/**
 * Generates every app icon and launch image from Companion Scan's own icon, the
 * framed cube, so the PWA, the iOS and Android shells, the desktop app, the
 * Quest app and the Android XR probe ship one design:
 *
 *   npm run gen-icons
 *
 * The phone apps wear the mark alone. Each other build adds a badge
 * (scripts/icon-source/badges.mjs), so builds on one home screen can be told
 * apart. README.md, "Builds", names each of them.
 *
 * The builds made in other repositories wear badges from the same design, and
 * their icons are copies kept there. `others <dir>` writes those copies into
 * <dir>, each the size, opacity and inset of the file it replaces:
 *
 *   node scripts/generate-icons.mjs others <dir>
 *
 *   scan.png                   companion-unity Assets/Build/Icons/scan.png, "Scan Unity"
 *   scan-sessions.png          companion-unity Assets/Build/Icons/scan-sessions.png, "Scan Sessions"
 *   app-icon-192.png           Companion-Scan-Meta webxr-ar-ai/public/app-icon-192.png, "Scan Mapper"
 *   app-icon-512.png           Companion-Scan-Meta webxr-ar-ai/public/app-icon-512.png
 *   app-icon-maskable-512.png  Companion-Scan-Meta webxr-ar-ai/public/app-icon-maskable-512.png
 *
 * The source is scripts/icon-source/scan-mark.svg. The background is the night-space
 * colour the app already uses (--background, theme_color, the Capacitor
 * backgroundColor). Chromium draws each image through Playwright, which is
 * already a dev dependency, so nothing new is installed.
 *
 * Store icons and launch images must carry no alpha channel. Those outputs are
 * re-encoded as RGB PNG here, because the browser only writes RGBA.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync, crc32 } from 'node:zlib'
import { chromium } from '@playwright/test'
import { BADGES, SOURCE_MARK, badgedSvg } from './icon-source/badges.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BG = '#041620'
const BG_RGB = [0x04, 0x16, 0x20]

// `mark` is the mark's width as a share of the image's shorter side. `rgb`
// writes an opaque RGB PNG. `round` clips to a circle, `rounded` rounds the
// corners, `transparent` drops the background (Android adaptive foregrounds).
// `badge` names a design in badges.mjs, drawn in place of the plain mark; its
// `mark` then pulls the whole design in as far as it pulls in the plain one.
//
// The mark is a square, so its corners are what a mask cuts: at 0.6 they stay inside a round launcher's circle, and at
// 0.42 inside Android's 66dp and the web's maskable safe circles.
const PLAIN = 0.6
const WEB = [
  // The browser tab's icon: the plain mark.
  { out: 'public/icon-192.png', width: 192, height: 192, mark: 0.6 },
  { out: 'public/icon-512.png', width: 512, height: 512, mark: 0.6 },
  // The installed web app is "Scan Web": the manifest's icons and the iOS home screen's.
  { out: 'public/icon-web-192.png', width: 192, height: 192, mark: 0.6, badge: 'web' },
  { out: 'public/icon-web-512.png', width: 512, height: 512, mark: 0.6, badge: 'web' },
  // Maskable icons are cropped to a circle or squircle, so the mark sits inside the central 80%.
  { out: 'public/icon-maskable-512.png', width: 512, height: 512, mark: 0.42, badge: 'web' },
  { out: 'public/apple-touch-icon.png', width: 180, height: 180, mark: 0.6, rgb: true, badge: 'web' },
]

// The desktop app, "Companion Scan Editor". desktop/package.json's `icons` script makes the platform sizes from it.
const DESKTOP = [{ out: 'desktop/app-icon.png', width: 1024, height: 1024, mark: 0.6, badge: 'editor' }]

const IOS_ICON = 'mobile/ios/App/App/Assets.xcassets'
const IOS = [
  { out: `${IOS_ICON}/AppIcon.appiconset/AppIcon-512@2x.png`, width: 1024, height: 1024, mark: 0.6, rgb: true },
  // The launch image is scaled to fill the screen and cropped at the sides, so the mark stays small and central.
  ...['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png'].map((file) => ({
    out: `${IOS_ICON}/Splash.imageset/${file}`,
    width: 2732,
    height: 2732,
    mark: 0.16,
    rgb: true,
  })),
]

const ANDROID_RES = 'mobile/android/app/src/main/res'
const LEGACY = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
const FOREGROUND = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 }
// Android 7.1+ round launchers take the round icon; the foreground keeps the mark inside the 66dp safe circle.
const foregrounds = (res, badge) => Object.entries(FOREGROUND).map(([density, size]) => ({
  out: `${res}/mipmap-${density}/ic_launcher_foreground.png`,
  width: size,
  height: size,
  mark: 0.42,
  transparent: true,
  badge,
}))
const launcher = (res, badge) => [
  ...Object.entries(LEGACY).flatMap(([density, size]) => [
    { out: `${res}/mipmap-${density}/ic_launcher.png`, width: size, height: size, mark: 0.6, badge },
    { out: `${res}/mipmap-${density}/ic_launcher_round.png`, width: size, height: size, mark: 0.6, round: true, badge },
  ]),
  ...foregrounds(res, badge),
]
const ANDROID = launcher(ANDROID_RES)

// "Scan 8W" and "Scan WebXR", the Android app built with a forced AR runtime: mobile/android/app/build.gradle
// lays this folder over src/main for such a web bundle. Each folder's values/strings.xml holds the name.
const ANDROID_VARIANTS = ['8thwall', 'webxr'].flatMap((runtime) => launcher(`mobile/android/app/src/runtime-${runtime}/res`, runtime))

// "Scan for Quest" (meta/), and "Scan Probe" (android-xr/), which reads only the adaptive icon (minSdk 34).
const QUEST_RES = 'meta/app/src/main/res'
const PROBE_RES = 'android-xr/probe/src/main/res'
const HEADSETS = [...launcher(QUEST_RES, 'quest'), ...foregrounds(PROBE_RES, 'probe')]

// The adaptive icon's XML and its background colour are the Android app's own, copied.
const COPIES = {
  [QUEST_RES]: ['mipmap-anydpi-v26/ic_launcher.xml', 'mipmap-anydpi-v26/ic_launcher_round.xml', 'values/ic_launcher_background.xml'],
  [PROBE_RES]: ['mipmap-anydpi-v26/ic_launcher.xml', 'values/ic_launcher_background.xml'],
}

// The pictures in README.md's table of builds, the other repositories' builds included.
const README_ICONS = ['scan', ...Object.keys(BADGES)].map((name) => ({
  out: `docs/images/builds/${name}.png`,
  width: 128,
  height: 128,
  mark: 0.6,
  rounded: true,
  badge: name === 'scan' ? undefined : name,
}))

// The other repositories' copies, written to `dir` (see the top of this file). Each comes out opaque, as RGB, like
// the file it replaces there.
const others = (dir) => [
  // companion-unity: "Scan Unity", the Unity build for every device, and "Scan Sessions", its macOS build.
  { out: resolve(dir, 'scan.png'), width: 1024, height: 1024, mark: 0.6, badge: 'unity' },
  { out: resolve(dir, 'scan-sessions.png'), width: 1024, height: 1024, mark: 0.6, badge: 'sessions' },
  // Companion-Scan-Meta: "Scan Mapper", the Quest app. Its maskable icon is inset like public/icon-maskable-512.png.
  { out: resolve(dir, 'app-icon-192.png'), width: 192, height: 192, mark: 0.6, badge: 'mapper' },
  { out: resolve(dir, 'app-icon-512.png'), width: 512, height: 512, mark: 0.6, badge: 'mapper' },
  { out: resolve(dir, 'app-icon-maskable-512.png'), width: 512, height: 512, mark: 0.42, badge: 'mapper' },
]

// Launch images, portrait and landscape, one per density bucket Capacitor writes.
const SPLASH = [
  { out: `${ANDROID_RES}/drawable/splash.png`, width: 480, height: 320, mark: 0.22, rgb: true },
  ...[
    ['mdpi', 320, 480, 480, 320],
    ['hdpi', 480, 800, 800, 480],
    ['xhdpi', 720, 1280, 1280, 720],
    ['xxhdpi', 960, 1600, 1600, 960],
    ['xxxhdpi', 1280, 1920, 1920, 1280],
  ].flatMap(([density, pw, ph, lw, lh]) => [
    { out: `${ANDROID_RES}/drawable-port-${density}/splash.png`, width: pw, height: ph, mark: 0.22, rgb: true },
    { out: `${ANDROID_RES}/drawable-land-${density}/splash.png`, width: lw, height: lh, mark: 0.22, rgb: true },
  ]),
]

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// The plain mark fills its box with its own ink, strokes included, not with the padded viewBox the file ships with. A
// badge places the mark itself.
const INK = Math.max(SOURCE_MARK.width, SOURCE_MARK.height)
const MARK_BOX = [SOURCE_MARK.centre - INK / 2, SOURCE_MARK.centre - INK / 2, INK, INK].join(' ')

/** The mark's own markup, without its <svg> wrapper, so it can be placed at any size. */
function markInner() {
  const svg = readFileSync(join(ROOT, 'scripts/icon-source/scan-mark.svg'), 'utf8')
  return svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>'))
}

async function renderPng(page, target, inner) {
  const { width, height, mark, round, rounded, transparent, badge } = target
  const side = Math.min(width, height)
  const markPx = Math.round(side * mark)
  const clipped = Boolean(round || rounded)
  // The page must be transparent wherever the image is: outside a round icon, and everywhere on a foreground.
  const pageBackground = transparent || clipped ? 'transparent' : BG
  const stageBackground = transparent ? 'transparent' : BG
  const corners = round ? 'border-radius: 50%;' : rounded ? 'border-radius: 22.5%;' : ''
  const art = badge
    ? badgedSvg(inner, badge, side, BG, mark / PLAIN)
    : `<svg id="mark" xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_BOX}"
      width="${markPx}" height="${markPx}">${inner}</svg>`
  // Headless Chromium cannot capture very small viewports, so draw on at least 512px and clip to the image.
  await page.setViewportSize({ width: Math.max(width, 512), height: Math.max(height, 512) })
  await page.setContent(`<!doctype html><html><head><style>
    html, body { margin: 0; background: ${pageBackground}; }
    #stage { width: ${width}px; height: ${height}px; display: flex; align-items: center; justify-content: center;
      background: ${stageBackground}; overflow: hidden; ${corners} }
  </style></head><body><div id="stage">${art}</div></body></html>`)
  return page.screenshot({
    type: 'png',
    omitBackground: Boolean(transparent) || clipped,
    clip: { x: 0, y: 0, width, height },
  })
}

function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0)
  return Buffer.concat([head, data, tail])
}

/** Reverses the PNG scanline filters, leaving packed 8-bit RGBA pixels. */
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp
  const out = Buffer.alloc(stride * height)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const cur = out.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let predicted
      if (type === 0) predicted = 0
      else if (type === 1) predicted = a
      else if (type === 2) predicted = b
      else if (type === 3) predicted = (a + b) >> 1
      else if (type === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      } else throw new Error(`unknown PNG filter ${type}`)
      cur[x] = (line[x] + predicted) & 0xff
    }
    prev = cur
  }
  return out
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG, the two colour types Chromium writes. */
function decodePng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG')
  let pos = 8
  let width
  let height
  let bpp
  const idat = []
  for (;;) {
    const length = png.readUInt32BE(pos)
    const type = png.toString('latin1', pos + 4, pos + 8)
    const body = png.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      if (body[8] !== 8 || body[12] !== 0 || (body[9] !== 2 && body[9] !== 6)) {
        throw new Error('expected an 8-bit, non-interlaced RGB or RGBA PNG')
      }
      bpp = body[9] === 6 ? 4 : 3
    } else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    pos += 12 + length
  }
  return { width, height, bpp, pixels: unfilter(inflateSync(Buffer.concat(idat)), width, height, bpp) }
}

/** Re-encodes a rendered PNG as RGB, flattening any alpha onto the background colour. */
function toRgbPng(png) {
  const { width, height, bpp, pixels } = decodePng(png)
  const rgb = Buffer.alloc(width * height * 3)
  for (let p = 0; p < width * height; p++) {
    const alpha = bpp === 4 ? pixels[p * 4 + 3] / 255 : 1
    for (let k = 0; k < 3; k++) rgb[p * 3 + k] = Math.round(pixels[p * bpp + k] * alpha + BG_RGB[k] * (1 - alpha))
  }
  // Each scanline gets filter type 0 (none) in front of its pixels.
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // colour type: RGB
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// No argument: this repository's icons. `others <dir>`: the other repositories' copies.
const [which, dir] = process.argv.slice(2)
if (which !== undefined && !(which === 'others' && dir)) throw new Error('usage: node scripts/generate-icons.mjs [others <dir>]')
const targets = which === 'others'
  ? others(dir)
  : [...WEB, ...DESKTOP, ...IOS, ...ANDROID, ...ANDROID_VARIANTS, ...HEADSETS, ...README_ICONS, ...SPLASH]
const inner = markInner()
let browser
try {
  browser = await chromium.launch()
} catch (err) {
  throw new Error(`generate-app-icons: Chromium is not available (${err.message.split('\n')[0]}). Run: npx playwright install chromium`)
}
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  for (const target of targets) {
    let png = await renderPng(page, target, inner)
    if (target.rgb) png = toRgbPng(png)
    const file = resolve(ROOT, target.out)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, png)
    console.log(`${target.out}  ${target.width}x${target.height}`)
  }
} finally {
  await browser.close()
}
for (const [res, files] of which === 'others' ? [] : Object.entries(COPIES)) {
  for (const file of files) {
    const copy = join(ROOT, res, file)
    mkdirSync(dirname(copy), { recursive: true })
    copyFileSync(join(ROOT, ANDROID_RES, file), copy)
    console.log(`${res}/${file}  copied`)
  }
}
