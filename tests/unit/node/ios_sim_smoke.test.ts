/**
 * The simulator-free parts of `npm run test:ios-sim` (scripts/ios-sim-smoke.mjs): reading a screenshot, comparing two over
 * a region, finding the top bar's buttons from what AXe answers, and choosing the simulator. The run itself needs a Mac
 * with a simulator and is not part of `npm run verify`.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/ios_sim_smoke.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import {
  DRAWN_MIN_FRACTION, MENUS, STILL_MAX_FRACTION, changedFraction, decodePng, findMenuButtons, menuVerdict,
  panelContentSeen, panelProbePoints, panelRegion, parseProbe, pickSimulator,
} from '../../../scripts/lib/ios-sim-check.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

/** A PNG of `pixels` (channels per pixel), each row written with the filter `filters[row % filters.length]`. */
function encodePng(width: number, height: number, channels: 3 | 4, pixels: number[], filters: number[]): Buffer {
  const stride = width * channels
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    const filter = filters[y % filters.length]
    const row = Buffer.alloc(stride + 1)
    row[0] = filter
    for (let i = 0; i < stride; i++) {
      const value = pixels[y * stride + i]
      const left = i >= channels ? pixels[y * stride + i - channels] : 0
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0
      const upLeft = i >= channels && y > 0 ? pixels[(y - 1) * stride + i - channels] : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const guess = left + up - upLeft
        const a = Math.abs(guess - left)
        const b = Math.abs(guess - up)
        const c = Math.abs(guess - upLeft)
        predicted = a <= b && a <= c ? left : b <= c ? up : upLeft
      }
      row[i + 1] = (value - predicted) & 255
    }
    rows.push(row)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = channels === 4 ? 6 : 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ])
}

function gradient(width: number, height: number, channels: number): number[] {
  const pixels: number[] = []
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) pixels.push((x * 37 + y * 91 + c * 53 + x * y) & 255)
  return pixels
}

test('a PNG decodes to the pixels it was written from, whichever filter each row used', () => {
  for (const channels of [3, 4] as const) {
    const pixels = gradient(7, 6, channels)
    const png = decodePng(encodePng(7, 6, channels, pixels, [0, 1, 2, 3, 4, 4]))
    assert.equal(png.width, 7)
    assert.equal(png.height, 6)
    assert.equal(png.channels, channels)
    assert.deepEqual([...png.pixels], pixels)
  }
})

test('a PNG the script cannot read is refused by name, not read wrongly', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /not a PNG/)
  const sixteenBit = encodePng(2, 2, 4, gradient(2, 2, 4), [0])
  sixteenBit[24] = 16
  assert.throws(() => decodePng(sixteenBit), /unsupported PNG/)
})

function solid(width: number, height: number, rgb: [number, number, number]) {
  const pixels: number[] = []
  for (let i = 0; i < width * height; i++) pixels.push(rgb[0], rgb[1], rgb[2], 255)
  return decodePng(encodePng(width, height, 4, pixels, [0]))
}

function withBlock(width: number, height: number, block: { x0: number, y0: number, x1: number, y1: number }, rgb: [number, number, number]) {
  const pixels: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= block.x0 && x < block.x1 && y >= block.y0 && y < block.y1
      pixels.push(...(inside ? rgb : [10, 20, 30]), 255)
    }
  }
  return decodePng(encodePng(width, height, 4, pixels, [0]))
}

test('changedFraction counts the pixels in the region that differ, and only those', () => {
  const closed = solid(20, 20, [10, 20, 30])
  const region = { x0: 0, y0: 10, x1: 20, y1: 20 }
  assert.equal(changedFraction(closed, closed, region), 0)
  const quarter = withBlock(20, 20, { x0: 0, y0: 10, x1: 10, y1: 15 }, [200, 200, 200])
  assert.equal(changedFraction(closed, quarter, region), 0.25)
  const outside = withBlock(20, 20, { x0: 0, y0: 0, x1: 20, y1: 10 }, [200, 200, 200])
  assert.equal(changedFraction(closed, outside, region), 0)
})

test('a faint difference is not a panel', () => {
  const closed = solid(10, 10, [10, 20, 30])
  const faint = solid(10, 10, [12, 21, 31])
  assert.equal(changedFraction(closed, faint, { x0: 0, y0: 0, x1: 10, y1: 10 }), 0)
})

test('screenshots of two sizes, or an empty region, are an error and not a zero', () => {
  assert.throws(() => changedFraction(solid(4, 4, [0, 0, 0]), solid(5, 4, [0, 0, 0]), { x0: 0, y0: 0, x1: 4, y1: 4 }), /not the same size/)
  assert.throws(() => changedFraction(solid(4, 4, [0, 0, 0]), solid(4, 4, [0, 0, 0]), { x0: 2, y0: 2, x1: 2, y1: 4 }), /empty/)
})

test('the region to compare is under the bar and as wide as the screen, in pixels', () => {
  assert.deepEqual(panelRegion(108, 402, 3), { x0: 0, y0: 372, x1: 1206, y1: 822 })
})

test('an open panel changes the region under the bar and a closed menu does not', () => {
  const region = panelRegion(10, 20, 1, 10, 2)
  const closed = solid(20, 40, [10, 20, 30])
  const drawn = withBlock(20, 40, { x0: 1, y0: 12, x1: 19, y1: 22 }, [5, 60, 70])
  assert.ok(changedFraction(closed, drawn, region) >= DRAWN_MIN_FRACTION)
  assert.ok(changedFraction(closed, closed, region) < DRAWN_MIN_FRACTION)
})

test('AXe answers for a point become a label and a frame, and nothing for anything else', () => {
  const answer = `warning\n${JSON.stringify({ AXLabel: 'Help', AXValue: 'Help', frame: { x: 234, y: 91, width: 21, height: 14 } })}\n`
  assert.deepEqual(parseProbe(answer), { label: 'Help', frame: { x: 234, y: 91, width: 21, height: 14 } })
  assert.deepEqual(parseProbe(JSON.stringify({ AXLabel: 'MOVE  AROUND\n', frame: { x: 0, y: 0, width: 1, height: 1 } }))?.label, 'MOVE AROUND')
  assert.equal(parseProbe('Error: nothing there'), null)
  assert.equal(parseProbe('{"AXLabel": "x"}'), null)
  assert.equal(parseProbe('{broken'), null)
})

const hit = (label: string, x: number, y = 87, width = 30, height = 21) => ({ label, frame: { x, y, width, height } })

test('the two buttons are found by their labels, and the lowest edge is the bar\'s', () => {
  const found = findMenuButtons([hit('Home', 70), hit('Help and account', 290, 91, 21, 14), hit('Share', 328, 87, 41), hit('Share', 340)])
  assert.equal(found.complete, true)
  assert.equal(found.loading, false)
  assert.deepEqual(found.buttons['Help and account'], { x: 300.5, y: 98 })
  assert.deepEqual(found.buttons.Share, { x: 348.5, y: 97.5 })
  assert.equal(found.bottom, 108)
  assert.deepEqual(Object.keys(found.buttons).sort(), MENUS.map((menu) => menu.name).sort())
})

test('a bar missing a button is not complete, and one still loading its project says so', () => {
  assert.equal(findMenuButtons([hit('Home', 70), hit('Help and account', 290)]).complete, false)
  assert.equal(findMenuButtons([hit('Help', 290), hit('Share', 328)]).complete, true, 'no account behind it')
  assert.equal(findMenuButtons([hit('Loading project', 70), hit('Help and account', 290)]).loading, true)
  assert.equal(findMenuButtons([null as never, { label: null, frame: { x: 0, y: 0, width: 1, height: 1 } }]).complete, false)
})

test('a menu is open when a label at the panel\'s points is not the one there with every menu closed', () => {
  const closed = ['Unassigned', 'Cloud', null, 'Labels']
  assert.equal(panelContentSeen(closed, ['Unassigned', 'Cloud', null, 'Labels']), false)
  assert.equal(panelContentSeen(closed, [null, null, null, null]), false)
  assert.equal(panelContentSeen(closed, ['MOVE AROUND', 'Cloud', null, 'Labels']), true)
  assert.equal(panelContentSeen(closed, ['Unassigned', 'Cloud', 'Turn', 'Labels']), true)
})

test('the panel\'s points are one column under the bar', () => {
  const points = panelProbePoints(108, 402)
  assert.equal(points.length, 10)
  assert.ok(points.every((point) => point.x === 249))
  assert.ok(points[0].y > 108 && points[9].y > points[0].y)
})

test('a panel is drawn at a twentieth of the region, and a moving scene gives no verdict at all', () => {
  assert.deepEqual(menuVerdict({ changed: 0.24, noise: 0 }), { drawn: true, unsound: false })
  assert.deepEqual(menuVerdict({ changed: DRAWN_MIN_FRACTION, noise: 0 }), { drawn: true, unsound: false })
  assert.deepEqual(menuVerdict({ changed: 0.01, noise: 0 }), { drawn: false, unsound: false })
  assert.deepEqual(menuVerdict({ changed: 0, noise: 0 }), { drawn: false, unsound: false })
  assert.deepEqual(menuVerdict({ changed: 0.9, noise: STILL_MAX_FRACTION + 0.01 }), { drawn: false, unsound: true })
})

const device = (udid: string, name: string, state: string, type = 'iPhone-17-Pro') =>
  ({ udid, name, state, isAvailable: true, deviceTypeIdentifier: `com.apple.CoreSimulator.SimDeviceType.${type}` })

function list(...runtimes: Array<[string, ReturnType<typeof device>[]]>) {
  return { devices: Object.fromEntries(runtimes.map(([runtime, devices]) => [`com.apple.CoreSimulator.SimRuntime.${runtime}`, devices])) }
}

test('without --device the booted iPhone is used, and without one iPhone 17 Pro', () => {
  const booted = list(['iOS-27-0', [device('A', 'iPhone 17 Pro', 'Shutdown'), device('B', 'iPhone Air', 'Booted', 'iPhone-Air')]])
  assert.equal(pickSimulator(booted).device?.udid, 'B')
  const none = list(['iOS-27-0', [device('A', 'iPhone 17 Pro', 'Shutdown'), device('B', 'iPhone Air', 'Shutdown', 'iPhone-Air')]])
  assert.equal(pickSimulator(none).device?.udid, 'A')
  assert.equal(pickSimulator(none).device?.state, 'Shutdown')
})

test('with several iPhones booted and no --device it asks, rather than drive one that may be somebody else\'s', () => {
  const two = list(['iOS-27-0', [device('A', 'iPhone 17 Pro', 'Booted'), device('B', 'iPhone Air', 'Booted', 'iPhone-Air')]])
  assert.match(pickSimulator(two).error ?? '', /2 iPhones are booted.*Pass --device/)
  assert.equal(pickSimulator(two, 'B').device?.udid, 'B')
})

test('--device takes a name or a UDID, in any case, and the newest runtime wins a shared name', () => {
  const both = list(
    ['iOS-26-2', [device('OLD', 'iPhone 17 Pro', 'Shutdown')]],
    ['iOS-27-0', [device('NEW', 'iPhone 17 Pro', 'Shutdown'), device('X', 'iPhone Air', 'Shutdown', 'iPhone-Air')]],
  )
  assert.equal(pickSimulator(both, 'iphone 17 pro').device?.udid, 'NEW')
  assert.equal(pickSimulator(both, 'old').device?.udid, 'OLD')
  assert.equal(pickSimulator(both, 'X').device?.name, 'iPhone Air')
  const booted = list(['iOS-26-2', [device('OLD', 'iPhone 17 Pro', 'Booted')]], ['iOS-27-0', [device('NEW', 'iPhone 17 Pro', 'Shutdown')]])
  assert.equal(pickSimulator(booted, 'iPhone 17 Pro').device?.udid, 'OLD')
})

test('a missing simulator, an iPad and an unavailable simulator are each an error that says what is installed', () => {
  const one = list(['iOS-27-0', [device('A', 'iPhone 17 Pro', 'Shutdown'), device('P', 'iPad mini', 'Shutdown', 'iPad-mini'), { ...device('U', 'iPhone 14', 'Shutdown'), isAvailable: false }]])
  assert.match(pickSimulator(one, 'iPhone 99').error ?? '', /iPhone 99.*iPhones installed: iPhone 17 Pro$/)
  assert.match(pickSimulator(one, 'iPad mini').error ?? '', /not an iPhone/)
  assert.match(pickSimulator(one, 'iPhone 14').error ?? '', /iPhone 14/)
  assert.match(pickSimulator(list(['watchOS-27-0', []])).error ?? '', /iPhones installed: none/)
  assert.match(pickSimulator({}).error ?? '', /iPhones installed: none/)
})

test('the script is an npm script of its own, outside verify, and names how to install AXe', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts['test:ios-sim'], 'node scripts/ios-sim-smoke.mjs')
  const verify: string[] = pkg.scripts.verify.split(' && ')
  assert.ok(!verify.includes('npm run test:ios-sim'), 'the simulator run must stay out of verify')
  assert.ok(!pkg.scripts.verify.includes('ios-sim-smoke.mjs'))
  assert.ok(verify.includes('npm run test:node'))
  assert.ok(pkg.scripts['test:node'].includes('"tests/unit/node/*.test.ts"'), 'verify discovers ios_sim_smoke.test.ts')
  const source = readFileSync(join(ROOT, 'scripts/ios-sim-smoke.mjs'), 'utf8')
  assert.match(source, /brew install cameroncooke\/axe\/axe/)
  assert.match(source, /process\.exit\(2\)|code = 2/)
})
