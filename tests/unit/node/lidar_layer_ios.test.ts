/**
 * The LiDAR layer on the iOS side, read as text: what the plugin announces, what it asks ARKit for, when it sends points, what the
 * event holds, and what the privacy note says of all that. Nothing here runs ARKit, and nothing runs on a device: the unprojection
 * itself is mobile/ios/SplatKit/Tests/SplatSolveTests/LidarLayerTests.swift's (`xcodebuild test -scheme SplatKit-Package
 * -destination 'platform=macOS'`), and the page's half is native_ar_provider.test.ts's and lidar_cloud.test.ts's. The plugin's own
 * file is compiled only by an Xcode build of the App target, which no test in this suite runs; the rows in
 * docs/testing/DEVICE_TESTING.md are for a LiDAR iPhone or iPad.
 *
 *   - The plugin says `lidar` only where ARKit has scene depth; the Android plugin never does.
 *   - A start that does not ask for the layer is the session it always was: no scene depth on the layer's account, no state, no
 *     event. A start that asks for it on a device without the scanner is refused.
 *   - A session started with other layer options is started again, and one that ends forgets the layer.
 *   - Points go out about twice a second, while tracking is normal, on a frame whose pose was just sent, from the frame ARKit is
 *     handing over, and no frame is kept.
 *   - The event has the fields NativeLidarEvent names and no others, and a batch is no more than the page takes in one event.
 *   - What the reader and the plugin's extension may do: no network, no files, no coordinates in the log.
 *   - The privacy note's numbers are the code's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_ios.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIDAR_EVENT_POINT_LIMIT } from '../../../src/ar/native-codec.ts'
import { LIDAR_MAX_POINTS, LIDAR_VOXEL_M } from '../../../src/scene/lidar-cloud.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const PLUGIN = 'mobile/ios/App/App/ScanARPlugin.swift'
const EXTENSION = 'mobile/ios/App/App/ScanARPlugin+Lidar.swift'
const READER = 'mobile/ios/SplatKit/Sources/SplatSolve/Core/LidarLayer.swift'
const PROJECT = 'mobile/ios/App/App.xcodeproj/project.pbxproj'

/** Source with its comments removed. String literals are kept whole and skipped, so a `//` inside one is not a comment. */
function withoutComments(source: string): string {
  return source.replace(/"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (found) => (found.startsWith('"') ? found : ''))
}

/**
 * The code between the braces of the function whose declaration `declaration` matches (the pattern ends before the opening
 * brace). Braces inside string literals do not count.
 */
function bodyOf(source: string, declaration: RegExp): string {
  const code = withoutComments(source)
  const found = declaration.exec(code)
  assert.ok(found, `the source declares ${declaration}`)
  const open = code.indexOf('{', found.index + found[0].length)
  assert.ok(open >= 0, `${declaration} has a body`)
  let depth = 0
  for (let at = open; at < code.length; at++) {
    const ch = code[at]
    if (ch === '"') {
      at++
      while (at < code.length && code[at] !== '"') at += code[at] === '\\' ? 2 : 1
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return code.slice(open + 1, at)
  }
  return assert.fail(`the braces of ${declaration} do not balance`)
}

/** The top-level string keys of the Swift dictionary literal that opens at the first `[` after `anchor`. */
function swiftLiteralKeys(code: string, anchor: string): string[] {
  const from = code.indexOf(anchor)
  assert.ok(from >= 0, `the source has ${anchor}`)
  const keys: string[] = []
  let depth = 0
  for (let at = code.indexOf('[', from); at < code.length; at++) {
    const ch = code[at]
    if (ch === '"') {
      const close = code.indexOf('"', at + 1)
      if (depth === 1 && /^\s*:/.test(code.slice(close + 1, close + 8))) keys.push(code.slice(at + 1, close))
      at = close
      continue
    }
    if (ch === '[' || ch === '(') depth++
    else if ((ch === ']' || ch === ')') && --depth === 0) break
  }
  return keys
}

/** The names of the fields of a TypeScript interface, read from its source text. */
function interfaceFields(source: string, name: string): string[] {
  const from = source.indexOf(`export interface ${name} {`)
  assert.ok(from >= 0, `the source declares interface ${name}`)
  const end = source.indexOf('\n}\n', from)
  return [...source.slice(from, end).matchAll(/^ {2}([A-Za-z]\w*)\??:/gm)].map((m) => m[1]!)
}

// ─── What the plugin announces and asks for ────────────────────────────────

test('iOS announces `lidar` only where ARKit has scene depth, and the Android plugin never does', () => {
  const plugin = withoutComments(read(PLUGIN))
  assert.match(
    bodyOf(plugin, /@objc func capabilities\(_ call: CAPPluginCall\)\s*/).replace(/\s+/g, ' '),
    /"lidar": supported && ARWorldTrackingConfiguration\.supportsFrameSemantics\(\.sceneDepth\),/,
    'unsupported (a simulator, a device with no ARKit world tracking) never says lidar',
  )
  const java = withoutComments(read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java'))
  assert.doesNotMatch(java, /lidar/i, 'ARCore has no scene depth in this plugin, so the Android plugin has no LiDAR layer to announce')
})

test('a start asks for the layer only when the page did: read once, refused without a scanner, and otherwise the session it always was', () => {
  const plugin = withoutComments(read(PLUGIN))
  const start = bodyOf(plugin, /func start\(_ call: CAPPluginCall\)\s*/)
  assert.match(start, /let wantLidar = call\.getBool\("lidar"\) \?\? false/, 'an absent key is no layer')
  assert.match(
    start,
    /if wantLidar && !ARWorldTrackingConfiguration\.supportsFrameSemantics\(\.sceneDepth\) \{\s*call\.reject\("[^"]*"\)\s*return\s*\}/,
    'a device without the scanner is told no, as a depth capture it cannot make is',
  )
  assert.match(start, /StartRequest\(depth: wantDepth, lidar: wantLidar, hitGrid: call\.getInt\("hitGrid"\) \?\? 20, worldMap: call\.getString\("worldMap"\)\)/)

  // Scene depth is asked of ARKit for the keyframes' depth or the layer's, and by nothing else: with neither, no scene depth.
  const run = bodyOf(plugin, /private func runSession\(/)
  assert.deepEqual([...run.matchAll(/frameSemantics\.insert\(([^)]*)\)/g)].map((m) => m[1]), ['.sceneDepth'], 'one place adds scene depth')
  assert.match(run, /if request\.depth \|\| request\.lidar \{\s*configuration\.frameSemantics\.insert\(\.sceneDepth\)\s*\}/)
  // A session's state is the request's, and starts clean.
  assert.match(run, /self\.lidarRequested = request\.lidar\s*self\.lastLidarAt = 0\s*self\.lidarUnreadableLogged = false/)
})

test('a session started with other layer options is started again, and one that ends forgets the layer', () => {
  const plugin = withoutComments(read(PLUGIN))
  assert.match(
    bodyOf(plugin, /private func beginStart\(/),
    /if currentWorldRequest == request\.worldMap && depthRequested == request\.depth && lidarRequested == request\.lidar \{/,
    'the same options answer with the session running; others start it again, so the reply is about the session asked for',
  )
  const tearDown = bodyOf(plugin, /private func tearDown\(\)\s*/)
  const forgets = tearDown.indexOf('lidarRequested = false')
  assert.ok(forgets > 0, 'an ended session is no longer sending points')
  assert.ok(forgets < tearDown.indexOf('guard let view = arView else { return }'), 'whether or not a view was ever made')
  // The frame callback is what sends: with no layer, `lidarRequested` is false and nothing is read.
  assert.match(plugin, /var lidarRequested = false/)
})

// ─── When and from what points are sent ────────────────────────────────────

test('points are sent about twice a second, while tracking is normal, from the frame being delivered, and no frame is kept', () => {
  const plugin = withoutComments(read(PLUGIN))
  assert.match(plugin, /let lidarInterval: TimeInterval = 0\.5\n/, 'twice a second')
  const update = bodyOf(plugin, /public func session\(_ session: ARSession, didUpdate frame: ARFrame\)\s*/)
  assert.match(
    update,
    /if lidarRequested, sentPose, now - lastLidarAt >= ScanTrackingRecovery\.batchInterval\(lidarInterval, live: live\),\s*case \.normal = frame\.camera\.trackingState \{\s*lastLidarAt = now\s*sendLidar\(from: frame\)\s*\}/,
    'a point is placed by the pose of the frame it was read in, which is only trusted while tracking is normal',
  )
  assert.equal([...plugin.matchAll(/sendLidar\(/g)].length, 1, 'one caller, and it is that one')
  assert.ok(update.indexOf('sendLidar(from: frame)') > update.indexOf('sendPlanes(frame.anchors, timestamp: now)'), 'after the events a session without the layer sends')
  assert.ok(update.indexOf('sendLidar(from: frame)') > update.indexOf('guard sendsSessionEvents, session === arView?.session else { return }'), 'a session that is ending sends nothing')

  const extension = withoutComments(read(EXTENSION))
  // Read synchronously, in the callback: nothing queued, nothing stored, so no ARFrame outlives its delivery (ARKit stops handing out
  // frames while an app holds too many).
  assert.doesNotMatch(extension, /DispatchQueue|Task\s*\{|OperationQueue|\.async\b|\basync\b/, 'no hop to another queue with the frame in hand')
  // The one thing the extension writes to the plugin is the flag that makes it log once: no frame, depth data or batch is stored.
  assert.deepEqual([...extension.matchAll(/^\s*(?:self\.)?(\w+)\s*=[^=]/gm)].map((m) => m[1]), ['lidarUnreadableLogged'])
  assert.match(extension, /guard let depth = frame\.sceneDepth, let confidence = depth\.confidenceMap else \{ return \}/, 'a frame with no scene depth sends nothing')
  assert.match(
    extension,
    /cameraToWorld: frame\.camera\.transform\s*\)/,
    "the camera's own transform, in ARKit's camera axes, which the depth map and intrinsics are in: not the portrait one the pose events carry",
  )
  assert.doesNotMatch(extension, /displayOrientedTransform|viewMatrix\(for:/, 'and not the display-oriented one')
})

test('a batch goes out only on a frame whose pose was just sent, so the page has seen the pose, and any jump it shows, before the points', () => {
  const plugin = withoutComments(read(PLUGIN))
  const update = bodyOf(plugin, /public func session\(_ session: ARSession, didUpdate frame: ARFrame\)\s*/)
  // The page finds a discontinuity from the poses and files a batch under the epoch of the poses it has seen. A batch sent from a frame
  // without a matching pose after recovery could be indexed under the epoch before the jump.
  assert.match(
    update,
    /var sentPose = false\s*if ScanTrackingRecovery\.poseDue\(now, after: lastPoseAt\) \{\s*lastPoseAt = now\s*sentPose = true\s*notifyListeners\("pose"/,
    'the flag is set where the pose is sent',
  )
  assert.equal([...update.matchAll(/sentPose = true/g)].length, 1, 'and nowhere else')
  assert.match(update, /guard sentPose else \{ return \}\s*updateCameraLock\(for: frame\)\s*let live = ScanTrackingRecovery\.canCast\(now, latest: latest\)/, 'metering continues even for delayed poses')
  assert.match(update, /ScanTrackingRecovery\.batchInterval\(pointsInterval, live: live\)[^]*flatPoints\(/, 'point samples can slow down without stopping')
  assert.match(update, /"ageMs": max\(0, latest - now\) \* 1000/, 'the page can discount pose delivery delay')
  assert.equal([...update.matchAll(/\bsentPose\b/g)].length, 5, 'declaration, assignment, sample guard and the LiDAR and planes conditions')
  assert.ok(update.indexOf('sendLidar(from: frame)') > update.indexOf('notifyListeners("pose"'), 'the points follow the pose in the same callback, so the bridge delivers them in that order')
  // The first frame of a restarted session sends its pose whatever the cadence, so its first batch has one before it too.
  assert.match(update, /notifyListeners\("reset", data: reset\)\s*lastPoseAt = 0/)
})

// ─── What the event holds ──────────────────────────────────────────────────

test('the `lidar` event has the fields NativeLidarEvent names and no others, with the frame\'s time and the batch\'s bytes', () => {
  const extension = read(EXTENSION)
  const send = bodyOf(extension, /func sendLidar\(from frame: ARFrame\)\s*/)
  const keys = swiftLiteralKeys(send, 'notifyListeners("lidar"')
  assert.deepEqual([...keys].sort(), interfaceFields(read('src/ar/native-bridge.ts'), 'NativeLidarEvent').sort(), 'the page reads these and no others')
  assert.match(send, /"timestamp": frame\.timestamp,/, 'the clock the pose events carry, so the page can file a batch under the tracking epoch it was read in')
  assert.match(send, /"count": batch\.count,/)
  assert.match(send, /"xyzBase64": batch\.xyz\.base64EncodedString\(\),/)
  assert.match(send, /"rgbBase64": batch\.rgb\.base64EncodedString\(\),/)
  assert.match(send, /"confidenceBase64": batch\.confidence\.base64EncodedString\(\),/)
  for (const [key, from] of [['stride', 'stride'], ['minDepthM', 'minDepthM'], ['maxDepthM', 'maxDepthM']] as const) {
    assert.match(send, new RegExp(`"${key}": batch\\.settings\\.${from},`), `${key} is what the batch was read with`)
  }
  assert.match(send, /"minConfidence": Int\(batch\.settings\.minConfidence\),/)
  assert.match(send, /"depthWidth": batch\.depthWidth,/)
  assert.match(send, /"depthHeight": batch\.depthHeight,/)
  // The one event of this name in the plugin's sources is that one.
  const sources = [read(PLUGIN), extension, read('mobile/ios/App/App/ScanARPlugin+Models.swift'), read('mobile/ios/App/App/ScanARPlugin+Location.swift')]
  assert.equal(sources.flatMap((source) => [...withoutComments(source).matchAll(/notifyListeners\("lidar"/g)]).length, 1)
})

test('a batch is never more than the page takes in one event, and its defaults are the numbers the privacy note gives', () => {
  const reader = withoutComments(read(READER))
  const init = /public init\(stride: Int = (\d+), minConfidence: UInt8 = (\d), minDepthM: Double = ([\d.]+), maxDepthM: Double = ([\d.]+), maxPoints: Int = ([\d_]+)\)/.exec(reader)
  assert.ok(init, 'LidarLayer.Settings has the defaults this test reads')
  const [stride, minConfidence, minDepthM, maxDepthM, maxPoints] = [Number(init[1]), Number(init[2]), Number(init[3]), Number(init[4]), Number(init[5]!.replace(/_/g, ''))]
  assert.deepEqual([stride, minConfidence, minDepthM, maxDepthM], [4, 1, 0.2, 5])
  assert.ok(maxPoints >= 1 && maxPoints <= LIDAR_EVENT_POINT_LIMIT, `a batch of at most ${maxPoints} points is one the page reads (it takes ${LIDAR_EVENT_POINT_LIMIT})`)
  // The reader cuts a batch at the cap, in order, not after sorting or sampling it.
  assert.match(reader, /if count >= settings\.maxPoints \{ break \}|guard count < settings\.maxPoints else \{ break \}|count >= settings\.maxPoints/)

  const privacy = read('docs/operations/PRIVACY.md').replace(/\s+/g, ' ')
  assert.match(privacy, /every fourth depth pixel, 0\.2 to 5 m away, only readings ARKit rates medium or high/, 'the note says what the reader reads')
  assert.match(privacy, new RegExp(`Points within ${Math.round(LIDAR_VOXEL_M * 100)} cm of one already kept are dropped, and the layer holds at most ${LIDAR_MAX_POINTS.toLocaleString('en-US')}`), 'and what the page keeps')
  assert.match(privacy, /about twice a second while the scan tracks/, 'and how often')
})

// ─── What the code is not allowed to do ────────────────────────────────────

test('the reader and the plugin\'s extension touch no network, no file and no setting, and log no coordinate', () => {
  const forbidden = /URLSession|URLRequest|NWConnection|CFNetwork|Alamofire|FileManager|FileHandle|\.write\(to|NSKeyedArchiver|UserDefaults|Keychain|SecItem|CKContainer|Analytics|Sentry|os_log|NSLog|Logger\(/
  for (const path of [READER, EXTENSION]) {
    const source = withoutComments(read(path))
    assert.doesNotMatch(source, forbidden, `${path} only reads buffers and returns bytes`)
  }
  // The one line the extension prints is a fixed one: nothing of what was read goes into a log.
  const prints = [...withoutComments(read(EXTENSION)).matchAll(/print\(([^\n]*)\)/g)].map((m) => m[1]!)
  assert.equal(prints.length, 1, 'one log line, once a session')
  assert.doesNotMatch(prints[0]!, /\\\(/, 'with nothing interpolated')
  assert.equal([...withoutComments(read(READER)).matchAll(/\bprint\(/g)].length, 0, 'and the reader prints nothing')
  // Which frameworks each may use is the whole list: nothing that talks to a network, a store or a web view is in it.
  const imports = (path: string) => [...withoutComments(read(path)).matchAll(/^import (\w+)$/gm)].map((m) => m[1])
  assert.deepEqual(imports(READER), ['CoreGraphics', 'CoreVideo', 'Foundation', 'simd'])
  assert.deepEqual(imports(EXTENSION), ['ARKit', 'Capacitor', 'SplatSolve'])
  // The reader names no ARKit type, so it is built and tested on a Mac, and it keeps nothing past one call.
  assert.doesNotMatch(withoutComments(read(READER)), /import ARKit|ARFrame|ARCamera|ARDepthData/)
  assert.doesNotMatch(withoutComments(read(READER)), /\bstatic var\b|\bvar shared\b|\blazy var\b/, 'no state kept between calls')
})

// ─── The project ───────────────────────────────────────────────────────────

test('the Xcode project compiles the plugin\'s LiDAR file into the App target, once, and the reader is in the package that app links', () => {
  const project = read(PROJECT)
  const lines = project.split('\n').filter((line) => line.includes('ScanARPlugin+Lidar.swift'))
  assert.equal(lines.length, 4, 'a build file, a file reference, a place in the group and a place in the Sources phase')
  const ids = lines.map((line) => /^\s*([0-9A-F]{24}) /.exec(line)?.[1])
  assert.ok(ids.every(Boolean), 'each line starts with an id')
  assert.equal(new Set(ids).size, 2, 'two ids: the build file and the file reference, each named twice')
  assert.equal(project.split('\n').filter((line) => /isa = PBXBuildFile;/.test(line) && line.includes('ScanARPlugin+Lidar.swift')).length, 1)
  assert.match(lines.find((line) => /isa = PBXFileReference;/.test(line))!, /path = "ScanARPlugin\+Lidar\.swift"; sourceTree = "<group>"/)
  // Every id of the project is used once as a definition: the two new ones are not another file's.
  for (const id of new Set(ids)) {
    const defined = project.split('\n').filter((line) => new RegExp(`^\\s*${id} /\\*.*\\*/ = \\{`).test(line))
    assert.equal(defined.length, 1, `${id} is defined once`)
  }
  // The App links SplatSolve, whose sources are its whole Sources/SplatSolve folder: the reader needs no entry of its own.
  assert.match(project, /productName = SplatSolve;/)
  const manifest = read('mobile/ios/SplatKit/Package.swift')
  const solve = /\.target\(\s*name: "SplatSolve",[\s\S]*?swiftSettings: \[\.swiftLanguageMode\(\.v5\)\]\s*\)/.exec(manifest)?.[0] ?? ''
  assert.ok(solve, 'the manifest has the SplatSolve target')
  assert.doesNotMatch(solve, /sources:|path:/, 'SplatSolve takes every file under its folder')
  assert.match(read(EXTENSION), /^import SplatSolve$/m, 'the extension reads through SplatSolve, the one package the App links')
})
