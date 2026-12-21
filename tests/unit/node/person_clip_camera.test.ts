/**
 * The person clip and the apps' native AR runtime (A-10 of the iOS review): while ARKit or ARCore has the scan it holds
 * the camera, so the clip is refused before it asks for one, and the scanner's button is dimmed with the reason.
 * The rule (src/capture/clip-camera.ts) runs against the real native provider driven by the fake ScanAR plugin; the
 * recorder (src/capture/clip-recorder.ts) against stand-ins for getUserMedia and MediaRecorder; main.ts's wiring is
 * read from its source, which touches the DOM when it loads.
 *
 * Run: npm run test:clip-validation
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AR_STOPPED_REASON, personClipBlocked } from '../../../src/capture/clip-camera.ts'
import { ClipRecorder, type ClipRecorderStatus } from '../../../src/capture/clip-recorder.ts'
import { NativeARProvider } from '../../../src/ar/native.ts'
import type { ARProvider } from '../../../src/ar/provider.ts'
import { fakeCanvas, fakePlugin, perspective, providerOptions as options, translation } from './support/fake-scan-ar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

// The provider logs its tracking status when it changes (a device run reads that); not output of these tests.
console.log = () => undefined

/** A web runtime (8th Wall, WebXR) as the scanner holds it: no activeRuntime(). */
function webProvider(): ARProvider {
  const pose = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  return {
    start: async () => undefined,
    stop: () => undefined,
    captureFrame: async () => ({ pixels: new Uint8ClampedArray(4), width: 1, height: 1, pose, timestamp: 0 }),
    hitTest: () => null,
    featurePoints: () => [],
    getPose: () => pose,
    isTracking: () => true,
    trackingStatus: () => 'NORMAL',
    getCameraFovY: () => 60,
    getCameraAspect: () => 0.75,
  }
}

test('no person clip while the native runtime has the scan, chosen or running; one again once the web runtime takes over', async () => {
  assert.equal(personClipBlocked(null), null)
  assert.equal(personClipBlocked(webProvider()), null, 'the web runtimes are as they were')

  const chosen = new NativeARProvider(options(fakePlugin()))
  assert.equal(chosen.activeRuntime(), 'idle')
  assert.equal(personClipBlocked(chosen, 'arkit'), 'Person capture is off while ARKit runs the scan: both need the camera',
    'before AR starts: the session it starts will hold the camera')

  const running = new NativeARProvider(options(fakePlugin()))
  await running.start(fakeCanvas())
  assert.equal(running.activeRuntime(), 'native')
  assert.equal(personClipBlocked(running, 'arkit'), 'Person capture is off while ARKit runs the scan: both need the camera')
  assert.equal(personClipBlocked(running, 'arcore'), 'Person capture is off while ARCore runs the scan: both need the camera')
  assert.equal(personClipBlocked(running, 'none'), "Person capture is off while the phone's AR runs the scan: both need the camera")
  assert.equal(personClipBlocked(running), "Person capture is off while the phone's AR runs the scan: both need the camera")

  const plugin = fakePlugin()
  plugin.startFails = 'ARKit session could not be created'
  const handedOver = new NativeARProvider(options(plugin, { fallback: async () => webProvider() }))
  await handedOver.start(fakeCanvas())
  assert.equal(handedOver.activeRuntime(), 'fallback')
  assert.equal(personClipBlocked(handedOver, 'arkit'), null, 'the native session never held the camera')
})

test('after ARKit stops a running scan, a person clip stays off and the reason says that AR stopped, until a new start', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 1, transform: translation(0, 1.4, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  // What the iOS plugin sends when ARKit fails the session (ScanARPlugin.swift, tellFailure): no more poses, then why.
  plugin.emit('tracking', { state: 'notAvailable' })
  plugin.emit('failed', { code: 200, domain: 'com.apple.arkit.error', message: 'World tracking has encountered a fatal error.' })
  assert.equal(provider.sessionFailed(), 'World tracking has encountered a fatal error.')
  assert.equal(personClipBlocked(provider, 'arkit'), AR_STOPPED_REASON)
  assert.equal(AR_STOPPED_REASON, 'Person capture is off: AR stopped. Tap Stop to save the scan.')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(provider.activeRuntime(), 'idle', 'the provider has stopped')
  assert.equal(personClipBlocked(provider, 'arkit'), AR_STOPPED_REASON, 'idle after a failure is not idle before a start')

  await provider.start(fakeCanvas())
  assert.equal(provider.sessionFailed(), null, 'a new start forgets it')
  assert.equal(personClipBlocked(provider, 'arkit'), 'Person capture is off while ARKit runs the scan: both need the camera')
})

/** getUserMedia and MediaRecorder as a browser has them, counting the asks for the camera. The camera is refused. */
function stubBrowserCamera(): { asks: () => number } {
  let asks = 0
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          asks++
          throw new Error('Could not start video source')
        },
      },
    },
    configurable: true,
    writable: true,
  })
  ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = class {
    static isTypeSupported(type: string): boolean {
      return type.startsWith('video/mp4')
    }
  }
  return { asks: () => asks }
}

test('the recorder refuses before it asks for the camera while the native runtime has the scan, and says why', async () => {
  const camera = stubBrowserCamera()
  const provider = new NativeARProvider(options(fakePlugin()))
  await provider.start(fakeCanvas())
  const statuses: ClipRecorderStatus[] = []
  const recorder = new ClipRecorder(provider, { takeId: 't', clientId: 'c', engine: 'arkit' })
  recorder.onStatus = (status) => statuses.push(status)
  assert.equal(await recorder.start(), false)
  assert.equal(camera.asks(), 0, 'getUserMedia is never called')
  assert.deepEqual(statuses, [{ state: 'error', message: 'Person capture is off while ARKit runs the scan: both need the camera' }],
    'no "Opening the camera…" first')

  // Control: on a web runtime the same recorder asks for the camera, and reports what the browser said.
  const web = new ClipRecorder(webProvider())
  const webStatuses: ClipRecorderStatus[] = []
  web.onStatus = (status) => webStatuses.push(status)
  assert.equal(await web.start(), false)
  assert.equal(camera.asks(), 1)
  assert.deepEqual(webStatuses.map((s) => s.state), ['starting', 'error'])
  assert.match(webStatuses[1]!.message, /^Could not open the camera: Could not start video source/)
})

test('More\'s Record a person here is unavailable, with A14b1\'s line, while the native runtime has the scan, and a tap says why', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(main, /import \{ personClipBlocked \} from '\.\/capture\/clip-camera'/)
  assert.match(main, /const clipEngine = nativeProbe\?\.engine \?\? null\n {2}const personClipReason = \(\) => personClipBlocked\(provider, clipEngine\)/)
  // More's row reads the rule each time it opens: unavailable (aria-disabled) with A14b1's line, unless a recording runs.
  assert.match(main, /personBlocked: personClipReason,\n\s*personRecording: \(\) => personRecordingLabel,\n\s*person: togglePersonCapture,/)
  const sheets = readFileSync(join(ROOT, 'src/ui/fp/walk-sheets.ts'), 'utf8')
  assert.match(sheets, /const blocked = off \?\? deps\.personBlocked\(\)\n\s+const recording = deps\.personRecording\(\)\n\s+const person = blocked && recording === null\n\s+\? fpRow\(doc, \{ title: WALK_COPY\.recordPerson, icon: 'person-standing', unavailable: off \?\? WALK_COPY\.personUnavailable \}\)/)
  assert.match(readFileSync(join(ROOT, 'src/ui/fp/row.ts'), 'utf8'), /if \(options\.unavailable\) row\.setAttribute\('aria-disabled', 'true'\)/)
  const ui = main.slice(main.indexOf('const setPersonCaptureUI = '), main.indexOf('const stopPersonCapture = '))
  assert.match(ui, /personRecordingLabel = recording \? label : null/)
  assert.match(ui, /\}\n {2}setPersonCaptureUI\(false, ''\)\n/, 'drawn once when the scanner is wired, before AR starts')
  // A tap while blocked says why, and neither loads the recorder nor asks for the camera.
  const click = main.slice(main.indexOf('function togglePersonCapture(): void {'))
  const check = click.indexOf('const blocked = personClipReason()')
  assert.ok(check > 0)
  assert.match(click.slice(check), /^const blocked = personClipReason\(\)\n\s+if \(blocked\) \{\n\s+setPersonCaptureUI\(false, ''\)\n\s+overlay\.setStatus\(`✕ \$\{blocked\}`\)\n\s+return\n\s+\}/)
  assert.ok(check < click.indexOf('clipStarting = true') && check < click.indexOf("import('./capture/clip-recorder')"))
  assert.match(click, /new ClipRecorder\(provider, \{ takeId: take\?\.takeId \?\? null, clientId: take\?\.clientId \?\? null, engine: clipEngine \}\)/)
  // Drawn again once AR has started, as a native session that could not start hands the camera to the web runtime.
  const started = main.indexOf('    await provider.start(canvas)\n')
  const redraw = main.indexOf("\n  if (!clipRecorder) setPersonCaptureUI(false, '')\n")
  assert.ok(started > 0 && redraw > started && redraw < main.indexOf('  store.startArRun()\n'))
  // And again once AR has stopped under the scan.
  const failed = main.slice(main.indexOf('    provider.onSessionFailed((failure) => {'), started)
  assert.match(failed, /arStopped = true\n\s+locationWatch\.end\(\)\n\s+autoCapture\.paused = true\n(\s+\/\/.*\n)*\s+if \(!clipRecorder\) setPersonCaptureUI\(false, ''\)\n/)
})
