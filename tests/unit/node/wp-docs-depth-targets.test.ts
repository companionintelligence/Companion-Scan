/**
 * The depth table in docs/targets/README.md, held to the code it describes.
 *
 * The table says which targets have depth hardware, and what Scan does with it. What the hardware is belongs to the vendors, and the
 * table names where each fact was read. What Scan does is the build's, and this test reads that from the build, so that a change
 * which makes a row false fails here and names the row:
 *
 *  - The iOS app is universal, and the plugin asks ARKit what the device supports instead of asking what kind of device it is.
 *    Together they are why the iPad row has the LiDAR switch on a LiDAR iPad Pro. Make the app iPhone-only, or have the plugin
 *    look at the model, and that row is out of date.
 *  - The Android plugin runs ARCore's automatic depth mode and no other, and does not announce `lidar`.
 *  - WebXR's `depth-sensing` is asked for by explicit per-walk choice or a scene survey. Only the opted-in sampler reads depth.
 *  - The Quest app (`meta/`) sends no depth, and its consent screen says so.
 *
 * What a LiDAR iPad does with the depth is for an iPad to say (docs/testing/DEVICE_TESTING.md, Checklist D row 24).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-docs-depth-targets.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { xrSessionInit, xrSessionModeFrom } from '../../../src/ar/xr-session-features.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n')

/** Every file under `dir` (a path from the repo root) whose name ends with one of `extensions`, as paths from the repo root. */
function filesUnder(dir: string, extensions: string[]): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (!['node_modules', 'build', '.gradle'].includes(entry.name)) found.push(...filesUnder(path, extensions))
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push(path)
    }
  }
  return found.sort()
}

/** Source with its comments taken out. A string literal is kept whole, so a `//` inside one is not read as a comment. */
function withoutComments(source: string): string {
  return source.replace(/"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (found) => (found.startsWith('"') ? found : ''))
}

/** The depth section of the targets page: from its heading to the next second-level heading. */
function depthSection(): string {
  const page = read('docs/targets/README.md')
  const start = page.indexOf('\n## Depth hardware by target\n')
  assert.notEqual(start, -1, 'docs/targets/README.md has the section "Depth hardware by target"')
  const rest = page.slice(start + 1)
  const next = rest.indexOf('\n## ', 1)
  return next === -1 ? rest : rest.slice(0, next)
}

const ROW_HINT = 'docs/targets/README.md, "Depth hardware by target"'

test('the depth table has a row for each target that has depth, and every relative link in it resolves', () => {
  const section = depthSection()
  for (const row of ['iOS app, iPhone', 'iOS app, iPad', 'Android app, ARCore', 'Web, WebXR', 'Meta Quest app', 'PICO', 'XREAL Aura']) {
    assert.ok(section.includes(`| ${row}`), `the depth table has a row for ${row}`)
  }
  const links = [...section.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!)
  assert.ok(links.length > 0, 'the section links to the pages its rows rest on')
  for (const link of links) {
    if (/^(https?:|#)/.test(link)) continue
    const path = link.split('#')[0]!
    assert.ok(existsSync(resolve(ROOT, 'docs/targets', path)), `${link} is a page that exists`)
  }
})

test('iOS: the app is universal, and the plugin asks ARKit what the device supports, not what kind of device it is', () => {
  const project = read('mobile/ios/App/App.xcodeproj/project.pbxproj')
  const families = [...project.matchAll(/TARGETED_DEVICE_FAMILY = ([^;]+);/g)].map((match) => match[1]!)
  assert.ok(families.length > 0, 'the Xcode project sets TARGETED_DEVICE_FAMILY')
  assert.deepEqual([...new Set(families)], ['"1,2"'], `the app is for iPhone and iPad: if it is not now, the iPad row is out of date (${ROW_HINT})`)

  const swift = filesUnder('mobile/ios/App/App', ['.swift'])
  assert.ok(swift.length > 0, 'the app has Swift sources')
  // ARView turns its picture with the device even when the window is locked, so a lock puts the page's marks across it.
  const controller = withoutComments(read('mobile/ios/App/App/ScanBridgeViewController.swift'))
  assert.doesNotMatch(controller, /prefersInterfaceOrientationLocked/, 'the screen is not locked during a walk')
  assert.match(
    withoutComments(read('mobile/ios/App/App/ScanARPlugin.swift')),
    /"sensorRotation": ScanARPlugin\.quaternion\(of: frame\.camera\.transform\)/,
    'and each pose says how the sensor is turned, so a turned screen is not a tracking jump',
  )
  for (const path of swift) {
    // The view controller may ask, for the way up it allows: an iPhone stays upright and an iPad turns.
    if (path.endsWith('ScanBridgeViewController.swift')) continue
    assert.doesNotMatch(
      withoutComments(read(path)),
      /userInterfaceIdiom|UIDevice\.current\.model|utsname|hw\.machine/,
      `${path} looks at the kind of device: the iPad row says the plugin does not (${ROW_HINT})`,
    )
  }
})

test('Android: ARCore depth runs in its automatic mode and no other, and the plugin never announces lidar', () => {
  const modes = new Set<string>()
  for (const path of filesUnder('mobile/android/app/src/main', ['.java'])) {
    for (const match of read(path).matchAll(/DepthMode\.(\w+)/g)) modes.add(match[1]!)
  }
  assert.deepEqual([...modes], ['AUTOMATIC'], `the Android plugin uses ARCore's automatic depth mode only: another mode means the Android row is out of date (${ROW_HINT})`)

  const plugin = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java').replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(plugin, /put\("lidar"/, `the Android plugin announces lidar: ARCore does not say what measured its depth (${ROW_HINT})`)
})

test('WebXR: by default only the explicit scene survey asks, and the walk opts in separately', () => {
  for (const search of ['', '?xrdepth=on', '?xrscene=on', '?xrscene=on&xrcam=on']) {
    const init = xrSessionInit(xrSessionModeFrom(search))
    assert.ok(!init.requiredFeatures.includes('depth-sensing'), `${search || 'an address with no query'} does not require depth-sensing`)
    assert.ok(!init.optionalFeatures.includes('depth-sensing'), `${search || 'an address with no query'} does not ask for depth-sensing`)
    assert.equal(init.depthSensing, undefined, `${search || 'an address with no query'} sends no depthSensing preferences`)
  }
  const asked = xrSessionInit(xrSessionModeFrom('?xrscene=on&xrdepth=on'))
  assert.ok(asked.optionalFeatures.includes('depth-sensing'), 'xrscene=on&xrdepth=on asks for depth-sensing')

  const readers = filesUnder('src', ['.ts']).filter((path) => /getDepthInformation|XRCPUDepthInformation|XRWebGLDepthInformation/.test(read(path)))
  assert.deepEqual(readers, ['src/ar/xr-depth-points.ts'], `unexpected WebXR depth reader (${ROW_HINT})`)
  for (const search of ['', '?xrscene=on']) {
    const chosen = xrSessionInit(xrSessionModeFrom(search), undefined, true)
    assert.ok(chosen.optionalFeatures.includes('depth-sensing'))
    assert.ok(!chosen.requiredFeatures.includes('depth-sensing'))
    assert.deepEqual(chosen.depthSensing?.usagePreference, ['cpu-optimized'])
    assert.equal(chosen.depthSensing?.matchDepthView, true)
  }
})

test('Quest: the app sends no depth, and its consent screen says so', () => {
  const mentioning = filesUnder('meta/app/src/main', ['.kt', '.kts', '.java', '.xml']).filter((path) => {
    // A box inferred from two corners on one face has an estimated dimension.
    // Pin each occurrence so a new sensor read or upload in this file still fails.
    if (path.endsWith('/scene/BoxEditor.kt')) {
      assert.deepEqual(read(path).split(/\r?\n/).filter(line => /depth/i.test(line)).map(line => line.trim()), [
        '// A bearing-only guide has a provisional display depth. A name alone',
        '// must never turn that depth into a reviewed room box.',
        '"Mark the opposite corner. Depth on one surface is approximate." else "Mark the opposite corner."',
        '/** A fitted box uses opposite depths of its selected local face. A new box',
        'val depth = (width * .5).coerceIn(.08, .6)',
        'center += normal * if ((eye - center).dot(normal) >= 0) depth * .5 else -depth * .5',
        'size += axis * depth',
      ])
      return false
    }
    // Exclude only exact statements about absent depth and the map drawing constraint.
    const source = read(path)
      .replace(' * furniture depth, or computing floor area from a rectangular bound. Selection follows the plane list.', '')
      .replace('"2D outlines · no depth"', '""')
      .replace('/** Image coordinates only. A box is not a depth measurement or a persistent 3D landmark. */', '')
      .replace('* room geometry or the camera frustum for an actual depth observation. */', '')
      .replace('"Side photo saved · Depth unverified"', '""')
      .replace('"Depth, outline and dimensions are still unverified."', '""')
    return /depth/i.test(source)
  })
  assert.deepEqual(
    mentioning,
    ['meta/app/src/main/java/com/companionintelligence/scan/quest/ScanConsent.kt'],
    `something in the Quest app besides its consent text mentions depth: if it reads or sends depth, the Quest row is out of date (${ROW_HINT})`,
  )
  assert.match(read(mentioning[0]!), /Choose room outlines before scanning.*Stop or pause.*optional 3D mesh can reveal belongings/)
  const review = read('meta/app/src/main/java/com/companionintelligence/scan/quest/ControlPanel.kt')
  assert.match(review, /Start \+ room sends outlines, edited boxes and any sync point and heading on Stop or pause\. Tracking resets stop the walk\./)
  assert.match(review, /Start \+ room \+ 3D mesh/)
  assert.match(read(mentioning[0]!), /Depth images and device details stay on the headset/, 'the consent screen says no depth is sent')
})
