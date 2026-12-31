/**
 * The parts of scripts/ios-sim-smoke.mjs that need no simulator: reading a screenshot, comparing two of them over a
 * region, choosing a simulator from `xcrun simctl list devices --json`, and finding the top bar's menu buttons from
 * what `axe describe-ui --point` answered. They are here so tests/unit/node/ios_sim_smoke.test.ts can run them.
 */
import { inflateSync } from 'node:zlib'

/** What the editor's top bar opens on a phone, in the order the script opens them. `name` is the button's label. */
export const MENUS = Object.freeze([
  // Named for Help alone when the server has no account to sign in to.
  Object.freeze({ id: 'rest-menu', name: 'Help and account', alone: 'Help' }),
  Object.freeze({ id: 'btn-share', name: 'Share' }),
])

export const DEFAULT_DEVICE = 'iPhone 17 Pro'

/** A pixel counts as changed when its red, green and blue differ from the other shot's by more than this, summed. */
export const PIXEL_THRESHOLD = 24
/** A panel is drawn when at least this share of the region under the bar changed. A panel covers well over a sixth. */
export const DRAWN_MIN_FRACTION = 0.05
/** Two shots of the closed editor differ by no more than this share. Above it the scene is moving and no verdict is sound. */
export const STILL_MAX_FRACTION = 0.02

/** The pixels of an 8-bit, non-interlaced RGB or RGBA PNG, which is what `simctl io screenshot` writes. */
export function decodePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) throw new Error('not a PNG file')
  let position = 8
  let width = 0
  let height = 0
  let depth = 0
  let colour = 0
  let interlace = 0
  const parts = []
  while (position + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(position)
    const type = buffer.toString('latin1', position + 4, position + 8)
    const data = buffer.subarray(position + 8, position + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      colour = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      parts.push(data)
    } else if (type === 'IEND') {
      break
    }
    position += 12 + length
  }
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
    throw new Error(`unsupported PNG (bit depth ${depth}, colour type ${colour}, interlace ${interlace}): need 8-bit RGB or RGBA`)
  }
  const channels = colour === 6 ? 4 : 3
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(parts))
  if (raw.length < (stride + 1) * height) throw new Error('truncated PNG')
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const from = y * (stride + 1) + 1
    const to = y * stride
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? pixels[to + i - channels] : 0
      const up = y > 0 ? pixels[to - stride + i] : 0
      const upLeft = i >= channels && y > 0 ? pixels[to - stride + i - channels] : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const guess = left + up - upLeft
        const toLeft = Math.abs(guess - left)
        const toUp = Math.abs(guess - up)
        const toUpLeft = Math.abs(guess - upLeft)
        predicted = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft
      } else if (filter !== 0) {
        throw new Error(`PNG row ${y} has filter ${filter}`)
      }
      pixels[to + i] = (raw[from + i] + predicted) & 255
    }
  }
  return { width, height, channels, pixels }
}

/** The share of pixels in `region` (pixels: x0, y0, x1, y1, end exclusive) that differ between two decoded shots. */
export function changedFraction(a, b, region, threshold = PIXEL_THRESHOLD) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('the two screenshots are not the same size')
  const x0 = Math.max(0, Math.floor(region.x0))
  const y0 = Math.max(0, Math.floor(region.y0))
  const x1 = Math.min(a.width, Math.ceil(region.x1))
  const y1 = Math.min(a.height, Math.ceil(region.y1))
  if (x1 <= x0 || y1 <= y0) throw new Error('the region to compare is empty')
  let changed = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * a.channels
      const j = (y * b.width + x) * b.channels
      const delta = Math.abs(a.pixels[i] - b.pixels[j]) + Math.abs(a.pixels[i + 1] - b.pixels[j + 1]) + Math.abs(a.pixels[i + 2] - b.pixels[j + 2])
      if (delta > threshold) changed++
    }
  }
  return changed / ((x1 - x0) * (y1 - y0))
}

/**
 * Where a menu's panel is expected, in pixels: the full width, from just under the buttons for `depthPt` points. A phone
 * draws every panel there, under the bar, over the scene.
 */
export function panelRegion(barBottomPt, widthPt, scale, depthPt = 150, gapPt = 16) {
  return { x0: 0, y0: (barBottomPt + gapPt) * scale, x1: widthPt * scale, y1: (barBottomPt + gapPt + depthPt) * scale }
}

/** What `axe describe-ui --point` printed, as { label, frame }, or null when it named nothing. */
export function parseProbe(stdout) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start < 0 || end < start) return null
  let element
  try {
    element = JSON.parse(stdout.slice(start, end + 1))
  } catch {
    return null
  }
  const frame = element?.frame
  if (!frame || ![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite)) return null
  const label = element.AXLabel || element.AXValue || null
  return { label: label ? String(label).replace(/\s+/g, ' ').trim() : null, frame }
}

/**
 * The menu buttons among probe answers: the centre of each button's label, and the lowest point of them. `loading` is
 * true while the project button still reads "Loading project", which is the page before its scripts have run.
 */
export const isMenuLabel = (menu, label) => label != null && (label === menu.name || label === menu.alone)

export function findMenuButtons(hits) {
  const buttons = {}
  let bottom = 0
  let loading = false
  for (const hit of hits) {
    if (!hit?.label) continue
    if (hit.label === 'Loading project') loading = true
    const menu = MENUS.find((candidate) => isMenuLabel(candidate, hit.label))
    if (!menu || buttons[menu.name]) continue
    buttons[menu.name] = { x: hit.frame.x + hit.frame.width / 2, y: hit.frame.y + hit.frame.height / 2 }
    bottom = Math.max(bottom, hit.frame.y + hit.frame.height)
  }
  return { buttons, bottom, loading, complete: MENUS.every((menu) => buttons[menu.name]) }
}

/** The points a menu's panel shows text at: one column, from under the bar, where both panels reach. */
export function panelProbePoints(barBottomPt, widthPt, count = 10, step = 14) {
  const x = Math.round(widthPt * 0.62)
  return Array.from({ length: count }, (_, index) => ({ x, y: Math.round(barBottomPt + 18 + index * step) }))
}

/** Whether the labels found at the panel's points differ from those found there with every menu closed. */
export function panelContentSeen(closedLabels, openLabels) {
  return openLabels.some((label, index) => label != null && label !== closedLabels[index])
}

/** The verdict for one menu from the share of the region that changed once it was opened. */
export function menuVerdict({ changed, noise }) {
  if (noise > STILL_MAX_FRACTION) return { drawn: false, unsound: true }
  return { drawn: changed >= DRAWN_MIN_FRACTION, unsound: false }
}

function runtimeVersion(runtime) {
  const match = /iOS-(\d+(?:-\d+)*)$/.exec(runtime)
  return match ? match[1].split('-').map(Number) : []
}

function newerRuntime(a, b) {
  const x = runtimeVersion(a.runtime)
  const y = runtimeVersion(b.runtime)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (y[i] ?? 0) - (x[i] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * The simulator to use, from the parsed output of `xcrun simctl list devices --json`. `want` is a name or a UDID.
 * Without one it is the booted iPhone (an error when several are booted), else DEFAULT_DEVICE. A name several runtimes share goes to the booted one, then
 * to the newest iOS. Returns { device } or { error }, where device.state is simctl's own word for it.
 */
export function pickSimulator(list, want) {
  const all = []
  for (const [runtime, devices] of Object.entries(list?.devices ?? {})) {
    if (!/\.iOS-/.test(runtime)) continue
    for (const device of devices) {
      if (device.isAvailable === false) continue
      all.push({ udid: device.udid, name: device.name, state: device.state, runtime, phone: /iPhone/.test(device.deviceTypeIdentifier ?? device.name ?? '') })
    }
  }
  const phones = all.filter((device) => device.phone)
  const best = (candidates) => [...candidates].sort((a, b) => (b.state === 'Booted') - (a.state === 'Booted') || newerRuntime(a, b))[0]
  const wanted = want?.trim()
  let device
  if (wanted) {
    const byUdid = all.filter((candidate) => candidate.udid.toLowerCase() === wanted.toLowerCase())
    const byName = all.filter((candidate) => candidate.name.toLowerCase() === wanted.toLowerCase())
    device = best(byUdid.length > 0 ? byUdid : byName)
  } else {
    const booted = phones.filter((candidate) => candidate.state === 'Booted')
    if (booted.length > 1) {
      return { error: `${booted.length} iPhones are booted (${booted.map((candidate) => candidate.name).join(', ')}), and one of them may not be yours to drive. Pass --device` }
    }
    device = booted[0] ?? best(phones.filter((candidate) => candidate.name === DEFAULT_DEVICE))
  }
  if (!device) {
    const names = [...new Set(phones.map((candidate) => candidate.name))]
    const asked = wanted ? `no iOS simulator is named or numbered "${wanted}"` : `no iPhone simulator is booted and none is named "${DEFAULT_DEVICE}"`
    return { error: `${asked}. iPhones installed: ${names.length > 0 ? names.join(', ') : 'none'}` }
  }
  if (!device.phone) return { error: `${device.name} is not an iPhone: the menus are checked in the phone layout` }
  return { device }
}
