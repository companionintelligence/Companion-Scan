/**
 * Which address the editors ask for a scan's file at: the Place's route for a person who holds a link's token and has no
 * session, and `/scans/<file>` for everyone else (src/shared/place-scan-files.ts, src/viewer/world-rules.ts). Without a page:
 * each editor path builder is run for every kind of file, and the two editors' source is read to see that each read of a scan
 * file goes through the rule. The server's side is in place_scan_files.test.ts.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/server/editor_place_scan_files.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertMatch } from './assert.ts'
import { PLACE_SCAN_ARTIFACT_SUFFIXES, isPlaceScanFileName, placeScanFilePath } from '../../../src/shared/place-scan-files.ts'
import { requestScanFile, scanFilePath, type ScanAccess } from '../../../src/viewer/world-rules.ts'
import { floorPlanJsonUrl, floorPlanManifestUrl, floorPlanSvgUrl } from '../../../src/viewer/floor-plan-layer.ts'
import { panopticDetectionsUrl, panopticLiftManifestUrl } from '../../../src/viewer/panoptic-layer.ts'
import { detectInteractionsUrl, detectManifestUrl } from '../../../src/viewer/splat-detect-layer.ts'
import { splatAlignManifestUrl, splatCompressedPlyUrl, splatFinishManifestUrl, splatManifestUrl, splatPlyUrl, splatSogUrl } from '../../../src/viewer/splat-layer.ts'
import { scanBundlePath, scanLayerFilePath, scanLayersPath } from '../../../src/viewer/scan-layers.ts'
import { optimizationManifestPath } from '../../../src/viewer/world-rules.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

const SCAN = { scanId: 'scan-1', filename: '1800000000000_home walk.glb', name: 'Home walk' } as ScanManifest
const BASE = '1800000000000_home walk'
const SLUG = 'project-p1'
const through = (name: string) => `/worlds/${SLUG}/scans/${encodeURIComponent(name)}`
const access = (over: Partial<ScanAccess> = {}): ScanAccess => ({ worldSlug: SLUG, linkToken: true, scansRefused: true, ...over })

/** Each path the editors build for a scan's file, and the file's name. */
function editorPaths(): Array<[string, string]> {
  return [
    [splatManifestUrl(SCAN), `${BASE}.splat-train.manifest.json`],
    [splatFinishManifestUrl(SCAN), `${BASE}.splat-finish.manifest.json`],
    [splatAlignManifestUrl(SCAN), `${BASE}.splat-align.manifest.json`],
    [splatPlyUrl(SCAN), `${BASE}.splat.ply`],
    [splatSogUrl(SCAN), `${BASE}.sog`],
    [splatCompressedPlyUrl(SCAN), `${BASE}.compressed.ply`],
    [floorPlanManifestUrl(SCAN), `${BASE}.floor-plan.manifest.json`],
    [floorPlanJsonUrl(SCAN), `${BASE}.floor-plan.json`],
    [floorPlanSvgUrl(SCAN), `${BASE}.floor-plan.svg`],
    [detectManifestUrl(SCAN), `${BASE}.splat-detect.manifest.json`],
    [detectInteractionsUrl(SCAN), `${BASE}.interactions.json`],
    [panopticDetectionsUrl(SCAN), `${BASE}.panoptic.detections.json`],
    [panopticLiftManifestUrl(SCAN), `${BASE}.panoptic-lift.manifest.json`],
    [`/scans/${encodeURIComponent(`${BASE}.4d-capture.manifest.json`)}`, `${BASE}.4d-capture.manifest.json`],
    [`/scans/${encodeURIComponent(`${BASE}.opt.glb`)}`, `${BASE}.opt.glb`],
    [`/scans/${encodeURIComponent(`${BASE}.lod1.glb`)}`, `${BASE}.lod1.glb`],
    [scanLayerFilePath({ file: `${BASE}.lidar.glb` })!, `${BASE}.lidar.glb`],
    [scanLayerFilePath({ file: `${BASE}.splat.glb` })!, `${BASE}.splat.glb`],
    [`/scans/${encodeURIComponent(SCAN.filename)}`, SCAN.filename],
  ]
}

test('a link holder that /scans has refused asks the Place for every file the editors read, with the query kept', () => {
  for (const [path, name] of editorPaths()) {
    assertEquals(scanFilePath(path, access()), through(name), path)
  }
  // The drawing and the plan carry a version, so a plan drawn again is not shown from the browser's copy.
  assertEquals(scanFilePath(floorPlanSvgUrl(SCAN, '2026-12-01T10:00:00.000Z'), access()), `${through(`${BASE}.floor-plan.svg`)}?v=2026-12-01T10%3A00%3A00.000Z`)
  // The manifest and the layer list are a scan's own, and a 4D sequence's frames sit in its folder.
  assertEquals(scanFilePath(optimizationManifestPath(SCAN.filename), access()), `${through(SCAN.filename)}/manifest`)
  assertEquals(scanFilePath(scanLayersPath(SCAN.filename), access()), `${through(SCAN.filename)}/layers`)
  assertEquals(scanFilePath(`/scans/${encodeURIComponent(`${BASE}.4d`)}/frame-00012.sog`, access()), `${through(`${BASE}.4d`)}/frame-00012.sog`)
  assertEquals(scanFilePath(`/scans/${encodeURIComponent(`${BASE}.4d`)}/frame-00012.ply?x=1`, access()), `${through(`${BASE}.4d`)}/frame-00012.ply?x=1`)
})

test('every other page reads each of them from /scans, as it did', () => {
  const nothing: ScanAccess[] = [
    access({ linkToken: false }),
    access({ scansRefused: false }),
    access({ linkToken: false, scansRefused: false }),
    access({ worldSlug: '' }),
  ]
  for (const open of nothing) {
    for (const [path] of editorPaths()) assertEquals(scanFilePath(path, open), path, `${JSON.stringify(open)} ${path}`)
    assertEquals(scanFilePath(scanLayersPath(SCAN.filename), open), scanLayersPath(SCAN.filename))
  }
})

test('what the Place does not serve is left where it is, and so is anything that is not a read of a scan file', () => {
  const same = [
    // Files made on request, run records and sidecars that stay behind the session.
    scanBundlePath(SCAN.filename),
    `/scans/${encodeURIComponent(SCAN.filename)}/point-cloud.las?source=live`,
    `/scans/${encodeURIComponent(SCAN.filename)}/capture-review`,
    `/scans/${encodeURIComponent(SCAN.filename)}/optimize`,
    `/scans/${encodeURIComponent(SCAN.filename)}/tag-edits`,
    `/scans/${encodeURIComponent(SCAN.filename)}/splat-layer?x=1`,
    `/scans/${encodeURIComponent(`${BASE}.json`)}`,
    `/scans/${encodeURIComponent(`${BASE}.splat-train.log`)}`,
    `/scans/${encodeURIComponent(`${BASE}.roomplan.json`)}`,
    `/scans/${encodeURIComponent(`${BASE}.depth-reconstruct.manifest.json`)}`,
    `/scans/${encodeURIComponent(`${BASE}.crops`)}/obj1.jpg`,
    `/scans/${encodeURIComponent(`${BASE}.4d`)}/notes.txt`,
    `/scans/${encodeURIComponent(`${BASE}.interactive`)}/job-1.glb`,
    `/scans/${encodeURIComponent(`${BASE}.splat.ply`)}/layers`,
    '/scans',
    '/scans/',
    // Not scan files at all.
    `/sessions/s1/keyframes/frame-000001.jpg`,
    `/worlds/${SLUG}/scans/${encodeURIComponent(SCAN.filename)}`,
    `/worlds/${SLUG}/jobs`,
    '/health',
    'https://elsewhere.example/scans/a.splat.ply',
    '//elsewhere.example/scans/a.splat.ply',
    '/scans/%E0%A4%A.splat.ply',
  ]
  for (const path of same) assertEquals(scanFilePath(path, access()), path, path)
  // A name the editor's path holds is encoded once, and a name that would climb out is not rewritten into a route.
  assertEquals(placeScanFilePath('/scans/a%2Fb.splat.ply', SLUG), `/worlds/${SLUG}/scans/a%2Fb.splat.ply`, 'the server refuses what it decodes to a path')
  assertEquals(placeScanFilePath('/scans/a.splat.ply', 'p 1/../x'), '/worlds/p%201%2F..%2Fx/scans/a.splat.ply')
  assert(PLACE_SCAN_ARTIFACT_SUFFIXES.every((suffix) => isPlaceScanFileName(`a${suffix}`)))
  assert(!isPlaceScanFileName('a.json') && !isPlaceScanFileName('a.splat-train.log') && !isPlaceScanFileName('.splat.ply'))
})

function answers(statuses: Array<number | 'unreachable'>, asked: string[]): (path: string) => Promise<Response> {
  return (path) => {
    asked.push(path)
    const status = statuses.shift() ?? 200
    return status === 'unreachable' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('{}', { status }))
  }
}

test('a read /scans refuses is noted and asked again through the Place, once; a page that already knows asks the Place first', async () => {
  const path = splatPlyUrl(SCAN)
  const place = through(`${BASE}.splat.ply`)
  let refused = false
  const page = { worldSlug: SLUG, linkToken: true, get scansRefused() { return refused } }
  const noted = () => { refused = true }

  const asked: string[] = []
  const first = await requestScanFile(path, answers([401, 200], asked), () => page, noted)
  assertEquals([first.status, asked, refused], [200, [path, place], true])
  // The next read goes straight to the Place.
  asked.length = 0
  assertEquals((await requestScanFile(path, answers([200], asked), () => page, noted)).status, 200)
  assertEquals(asked, [place])
  // The Place's own refusal is its token's: it is not asked again, and the page does not blame /scans for it.
  refused = false
  asked.length = 0
  const bad = await requestScanFile(path, answers([401, 401], asked), () => page, noted)
  assertEquals([bad.status, asked.length], [401, 2])
  refused = true
  asked.length = 0
  assertEquals((await requestScanFile(path, answers([401], asked), () => page, noted)).status, 401)
  assertEquals(asked, [place], 'asked once')
})

test('nothing is asked twice for a page with no link, an answer other than 401, or a path the Place does not serve', async () => {
  const path = splatPlyUrl(SCAN)
  let notes = 0
  const noted = () => { notes += 1 }
  const asked: string[] = []
  // No link token: /scans is all it can ask, and its 401 says "sign in".
  const signedOut = await requestScanFile(path, answers([401], asked), () => access({ linkToken: false, scansRefused: false }), noted)
  assertEquals([signedOut.status, asked, notes], [401, [path], 1])
  for (const status of [403, 404, 500]) {
    asked.length = 0
    assertEquals((await requestScanFile(path, answers([status], asked), () => access({ scansRefused: false }), noted)).status, status)
    assertEquals(asked, [path], `${status}`)
  }
  asked.length = 0
  const bundle = scanBundlePath(SCAN.filename)
  assertEquals((await requestScanFile(bundle, answers([401], asked), () => access({ scansRefused: false }), noted)).status, 401)
  assertEquals(asked, [bundle], 'a file made on request has no Place route to ask')
  // A request that gets no answer is the caller's to handle.
  let thrown = false
  await requestScanFile(path, answers(['unreachable'], []), () => access({ scansRefused: false }), noted).catch(() => { thrown = true })
  assert(thrown, 'the failure reaches the caller')
})

test('the desktop editor reads every scan file through the rule, and nothing else asks /scans for one', async () => {
  const editor = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  // The helpers: a fetch that goes through the Place and finds out, and a URL for what loads a file by itself.
  assertMatch(editor, /function fetchScanFile\(path: string, init\?: RequestInit\): Promise<Response> \{\n  return requestScanFile\(path, \(through\) => fetch\(withAccessToken\(optionalManifest\(through\)\), init\), scanAccess, \(\) => \{ scansRefused = true \}\)\n\}/)
  assertMatch(editor, /function scanFileUrl\(path: string\): string \{\n  return withAccessToken\(scanFilePath\(path, scanAccess\(\)\)\)\n\}/)
  for (const [what, pattern] of [
    ['the trained splat\'s manifest, state and files, through the fetcher and the URL SparkJS is given', /fetchScanSplatLayer\(scan, \(url\) => fetchScanFile\(url, \{ cache: 'no-cache' \}\), scanFileUrl, \{ place: splatPlace\(\), admit \}\)/],
    ['the splat state on selection', /const resp = await fetchScanFile\(splatManifestUrl\(scan\)\)/],
    ['the floor plan manifest, in the panel and on the room map', /readFloorPlanManifest\(scan, \(url\) => fetchScanFile\(url, \{ cache: 'no-cache' \}\)\)/],
    ['the floor plan file', /readArtifact<unknown>\(floorPlanJsonUrl\(scan, manifest\.value\.createdAt \|\| 'ok'\), \(url\) => fetchScanFile\(url\)\)/],
    ['the drawing', /pictureUrl\(scanFilePath\(floorPlanSvgUrl\(scan, view\.planVersion\), scanAccess\(\)\), accessToken\)/],
    ['the shared plan download authorization', /const authorize = \(path: string\) => signedHref\(scanFilePath\(path, scanAccess\(\)\), accessToken\)/],
    ['the drawing\'s download', /svgLink\.href = authorize\(floorPlanSvgUrl\(plan\.scan, plan\.version\)\)/],
    ['the plan\'s download', /jsonLink\.href = authorize\(floorPlanJsonUrl\(plan\.scan, plan\.version\)\)/],
    ['the drawing interchange download', /showFloorPlanDxfLink\(dxfLink, plan, authorize\)/],
    ['the splat downloads', /link\.href = signedHref\(scanFilePath\(splatPlyUrl\(scan\), scanAccess\(\)\), accessToken\)/],
    ['the SOG download', /sogLink\.href = signedHref\(scanFilePath\(splatSogUrl\(scan\), scanAccess\(\)\), accessToken\)/],
    ['the detection boxes', /fetchScanDetectLayer\(scan, \(url\) => fetchScanFile\(url, \{ cache: 'no-cache' \}\), splatPlace\(\)\)/],
    ['the placed objects', /readScanPanopticLayer\(scan, \(url\) => fetchScanFile\(url\)\)/],
    ['the 4D sequence', /\}, \(path\) => scanFileUrl\(optionalManifest\(path\)\)\)\n\s*\/\/ A Place switch while the sequence loaded/],
    ['the layer panel', /fetchServer: \(path\) => fetchScanFile\(path\),/],
    ['a GLB, the preview among them', /loader\.load\(scanFileUrl\(url\), \(gltf\) => \{/],
  ] as const) {
    assertMatch(editor, pattern, what)
  }
  // What still asks /scans with the plain URL builder is a write or a diagnostic made for a session.
  const plain = editor.split('\n').filter((line) => /withAccessToken\(/.test(line) && /\/scans|splat\w*Url\(|floorPlan\w*Url\(|panoptic\w*Url\(|detect\w*Url\(|scanLayersPath|scanBundlePath/.test(line))
  assertEquals(plain.map((line) => line.trim()), [
    'const response = await fetch(withAccessToken(`/scans/${encodeURIComponent(scan.filename)}`), {',
    'void fetch(withAccessToken(`/scans/${encodeURIComponent(roomIntent.from)}/tag-edits`), {',
    'readReview: (scan) => fetchJson<CaptureReview>(withAccessToken(`/scans/${encodeURIComponent(scan.filename)}/capture-review`))',
    '(acceptFrameMismatch) => fetch(withAccessToken(`/projects/${encodeURIComponent(place.projectId)}/scans/${encodeURIComponent(scanId)}`), {',
  ], 'a delete, the tag edit that hides a placed thing\'s photo-named row (the 3D view\'s Place it, wave 29 ticket 0012) and the capture review, which have no Place route and the room a scan is in, which is the project\'s; the first read of a scan is readScanSource\'s, which finds out')
})

test('the headset editor reads its layers through the rule too', async () => {
  const headset = await fs.readFile(new URL('../../../src/viewer/xr-world.ts', import.meta.url), 'utf8')
  assertMatch(headset, /fetchServer: \(path\) => this\.fetchScanFile\(path\),/)
  assertMatch(headset, /private fetchScanFile\(path: string\): Promise<Response> \{\n    return requestScanFile\(path, \(through\) => fetch\(addAccessToken\(through, this\.token\)\), \(\) => this\.scanAccess\(\), \(\) => \{ this\.scansRefused = true \}\)\n  \}/)
  assertMatch(headset, /if \(source\.scansRefused\) this\.scansRefused = true/, 'a refusal one scan found is known to the next')
  // Every request this page makes for a scan's file goes through the two above.
  const direct = headset.split('\n').filter((line) => /addAccessToken\(/.test(line) && /\/scans|glbPath|Url\(/.test(line)).map((line) => line.trim())
  assertEquals(direct, [
    'const gltf = await this.loader.loadAsync(addAccessToken(source.glbPath, this.token))',
  ])
})
