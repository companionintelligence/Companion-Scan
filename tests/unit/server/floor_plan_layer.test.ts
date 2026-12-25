/**
 * The editor's Floor plan section (src/viewer/floor-plan-layer.ts): the URLs it reads, the job it queues, and what it
 * says for each answer a read can give (src/viewer/artifact-read.ts). The responses are the ones the Scan server gives:
 * a JSON 404 from the artifact route for a plan that is not there, Hono's text 404 for a path no route matches.
 *
 * And where the section sits: under Advanced on a scan's page, as a tool of its own, with its files under Download. The
 * plan is not scene geometry, so it is not a layer of Show (the module's header says why).
 *
 * And the DXF download (src/viewer/floor-plan-dxf-link.ts): it uses the same read as the drawing, and appears only when the
 * plan's manifest names a DXF.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import {
  buildFloorPlanJobRequest,
  floorPlanDownloadName,
  floorPlanJsonUrl,
  floorPlanManifestUrl,
  floorPlanPanelView,
  floorPlanReadyText,
  floorPlanStatsText,
  floorPlanSvgUrl,
  readFloorPlanManifest,
} from '../../../src/viewer/floor-plan-layer.ts'
import { showFloorPlanDxfLink } from '../../../src/viewer/floor-plan-dxf-link.ts'
import { readIfcExport } from '../../../src/shared/server-capabilities.ts'
import type { FloorPlanManifest, ScanManifest } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const scan = { scanId: 'scan-a', name: 'Kitchen', filename: '1700000000000_kitchen #2.glb' } as ScanManifest
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const answer = (response: Response) => () => Promise.resolve(response)

function manifest(over: Partial<FloorPlanManifest> = {}): FloorPlanManifest {
  return {
    schemaVersion: 1,
    tool: 'floor-plan-worker',
    status: 'ok',
    createdAt: '2026-11-24T10:00:00.000Z',
    planPath: '1700000000000_kitchen #2.floor-plan.json',
    svgPath: '1700000000000_kitchen #2.floor-plan.svg',
    areaM2: 12,
    wallCount: 4,
    roomCount: 1,
    ceilingHeightM: 2.5,
    disclaimer: 'derived, not survey-grade; metres, from the capture\'s AR tracking',
    units: 'm',
    frame: 'scan',
    alignment: { pairedFrames: 8, scale: 3.2, residual: 0.01, orientationResidualDeg: 0.4 },
    params: { python: 'python3', workerPath: 'floor_plan_worker.py', minWallM: 0.5 },
    ...over,
  }
}

/** A manifest written before the fit to the capture: no units, the cloud's own numbers. */
function cloudManifest(over: Partial<FloorPlanManifest> = {}): FloorPlanManifest {
  const { units: _u, frame: _f, alignment: _a, ...rest } = manifest(over)
  return { ...rest, disclaimer: 'derived, not survey-grade; in the point cloud\'s own units' }
}

test('the three URLs are the scan\'s base on the artifact route, encoded; a version busts the five-minute copy', () => {
  assertEquals(floorPlanManifestUrl(scan), '/scans/1700000000000_kitchen%20%232.floor-plan.manifest.json')
  assertEquals(floorPlanSvgUrl(scan), '/scans/1700000000000_kitchen%20%232.floor-plan.svg')
  assertEquals(floorPlanJsonUrl(scan), '/scans/1700000000000_kitchen%20%232.floor-plan.json')
  assertEquals(
    floorPlanSvgUrl(scan, '2026-11-24T10:00:00.000Z'),
    '/scans/1700000000000_kitchen%20%232.floor-plan.svg?v=2026-11-24T10%3A00%3A00.000Z',
  )
  assertEquals(floorPlanDownloadName(scan, 'svg'), 'Kitchen.floor-plan.svg')
  assertEquals(floorPlanDownloadName({ ...scan, name: '' }, 'json'), 'scan-a.floor-plan.json')
})

test('Generate queues a floor-plan job for the selected scan', () => {
  const request = buildFloorPlanJobRequest('scan-a')
  assertEquals(request.type, 'floor-plan')
  assertEquals(request.scanId, 'scan-a')
  assertEquals(request.payload?.['source'], 'viewer-floor-plan')
})

test('readFloorPlanManifest: a plan, none yet, no route, and a file that is not a manifest', async () => {
  assertEquals((await readFloorPlanManifest(scan, answer(json(manifest())))).state, 'found')
  assertEquals(await readFloorPlanManifest(scan, answer(json({ error: 'Splat artifact not found' }, 404))), { state: 'not-run' })
  assertEquals(
    await readFloorPlanManifest(scan, answer(new Response('404 Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } }))),
    { state: 'not-served', status: 404 },
  )
  const noStatus = await readFloorPlanManifest(scan, answer(json({ areaM2: 12 })))
  assertEquals(noStatus.state, 'error')
  let asked = ''
  await readFloorPlanManifest(scan, (url) => {
    asked = url
    return Promise.resolve(json(manifest()))
  })
  assertEquals(asked, floorPlanManifestUrl(scan))
})

test('a plan that is there says what its numbers are, and offers the drawing', () => {
  const view = floorPlanPanelView({ state: 'found', value: manifest() })
  assertEquals(view.status, floorPlanReadyText('m'))
  assertStringIncludes(view.status, 'fitted to the capture\'s AR poses')
  assertStringIncludes(view.status, 'in metres. Not surveyed.')
  assertEquals(view.stats, '4 walls · 1 room · area 12.0 m² · ceiling 2.50 m')
  assertEquals(view.planVersion, '2026-11-24T10:00:00.000Z')
})

test('a plan with no wall, or with walls that close no room, says so after its status line', () => {
  const patch = floorPlanPanelView({ state: 'found', value: manifest({ tool: 'scene-planes', wallCount: 0, areaM2: 3.2 }) })
  assertEquals(patch.status, `${floorPlanReadyText('m', 'scene-planes')} No wall was found, so its outline and area are only of the part that was seen.`)
  const open = floorPlanPanelView({ state: 'found', value: manifest({ wallCount: 2, roomCount: 0, areaM2: 0 }) })
  assertEquals(open.status, `${floorPlanReadyText('m')} Its walls do not close a room, so it has no outline and no area.`)
})

test('the panel distinguishes a missing footprint from missing horizontal surfaces', () => {
  const noFloor = floorPlanPanelView({ state: 'found', value: manifest({
    missingCoverage: ['floor'], // A stale numeric value must not override a coverage warning.
  }) })
  assertStringIncludes(noFloor.status, 'Height unavailable. Scan more of the floor.')
  assertEquals(noFloor.stats, '4 walls · 1 room · area 12.0 m²')
  const partial = floorPlanPanelView({ state: 'found', value: manifest({
    missingCoverage: ['walls'], wallCount: 3,
  }) })
  assertStringIncludes(partial.status, 'Area unavailable. Scan the remaining walls and corners.')
  assertEquals(partial.stats, '3 walls · ceiling 2.50 m')
})

test('the status line and the numbers name the unit the manifest names, and metres only when it is metres', () => {
  assertStringIncludes(floorPlanReadyText('m-estimated'), 'approximate metres')
  assertEquals(floorPlanStatsText(manifest({ units: 'm-estimated' })), '4 walls · 1 room · area 12.0 m² · ceiling 2.50 m (approximate metres)')
  assertStringIncludes(floorPlanReadyText('session'), 'not known to be metres')
  const session = floorPlanStatsText(manifest({ units: 'session' }))
  assertEquals(session, '4 walls · 1 room · area 12.0 · ceiling 2.50 (AR session units)')
  assert(!/m²| m\b/.test(session), 'no metre symbol in session units')
})

test('a plan drawn before the fit keeps its old wording: the cloud\'s own units, no metre symbol', () => {
  const view = floorPlanPanelView({ state: 'found', value: cloudManifest() })
  assertStringIncludes(view.status, 'not surveyed')
  assertStringIncludes(view.status, 'metres only if it was metric')
  assertEquals(view.stats, '4 walls · 1 room · area 12.0 · ceiling 2.50 (point-cloud units)')
  assert(!/m²| m\b/.test(view.stats), 'no metre symbol')
})

test('the numbers line leaves out what was not measured', () => {
  assertEquals(floorPlanStatsText(manifest({ wallCount: 1, roomCount: 0, areaM2: 0, ceilingHeightM: 0 })), '1 wall')
  assertEquals(floorPlanStatsText(cloudManifest({ wallCount: 7, roomCount: 1, areaM2: 3408.4 })), '7 walls · 1 room · area 3408.4 · ceiling 2.50 (point-cloud units)')
})

test('no plan, a skip, a failure and an unreadable answer each say so, and offer no drawing', () => {
  const none = floorPlanPanelView({ state: 'not-run' })
  assertStringIncludes(none.status, 'No floor plan for this scan yet')
  assertEquals(none.planVersion, null)

  const skipped = floorPlanPanelView({
    state: 'found',
    value: manifest({
      status: 'skipped',
      skippedReason: 'no point cloud: the scan\'s session has no lingbot-map.point-cloud.ply',
      remediation: 'Run lingbot-map-reconstruct on this scan first.',
    }),
  })
  assertEquals(
    skipped.status,
    'Floor plan skipped: no point cloud: the scan\'s session has no lingbot-map.point-cloud.ply. Run lingbot-map-reconstruct on this scan first.',
  )
  assertEquals(skipped.planVersion, null)
  assertEquals(skipped.stats, '')

  const failed = floorPlanPanelView({ state: 'found', value: manifest({ status: 'error', error: 'floor-plan worker exited 2' }) })
  assertEquals(failed.status, 'Floor plan failed: floor-plan worker exited 2')
  assertEquals(failed.planVersion, null)

  const unserved = floorPlanPanelView({ state: 'not-served', status: 404 })
  assertStringIncludes(unserved.status, 'does not serve this scan\'s floor plan')
  const denied = floorPlanPanelView({ state: 'error', status: 403, message: 'the server answered 403' })
  assertStringIncludes(denied.status, 'not allowed to read this scan\'s floor plan')
})

test('the section is under Advanced on a scan\'s page and its files under Download', async () => {
  const html = await fs.readFile(new URL('../../../viewer.html', import.meta.url), 'utf8')
  const advanced = html.slice(html.indexOf('id="scan-advanced"'), html.indexOf('id="picked-photo"'))
  const section = advanced.slice(advanced.indexOf('id="floor-plan-section"'), advanced.indexOf('id="sensenova-section"'))
  assert(advanced.includes('<details class="ed-fold" id="floor-plan-section">'), 'a fold under Advanced')
  for (const id of ['floor-plan-status', 'floor-plan-stats', 'floor-plan-preview-img', 'btn-floor-plan']) {
    assert(section.includes(`id="${id}"`), `#${id} is in the section`)
  }
  const files = html.slice(html.indexOf('id="scan-download"'), html.indexOf('id="scan-advanced"'))
  for (const id of ['floor-plan-download-svg', 'floor-plan-download-json', 'floor-plan-download-dxf', 'floor-plan-download-ifc']) {
    assert(files.includes(`id="${id}"`), `#${id} is with the scan's files`)
  }
  const layer = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert(layer.includes('showFloorPlanDxfLink(dxfLink, plan, authorize, nameAbout)'), 'the scan page authorizes the DXF link')
  // Named as the scan's other downloads are, by the name it goes by.
  assert(layer.includes('const nameAbout = plan ? scanNameAbout(plan.scan) : {}'), 'the scan page tells its room')
  for (const kind of ['svg', 'json']) assert(layer.includes(`floorPlanDownloadName(plan.scan, '${kind}', nameAbout)`), `the ${kind} download`)
})

test('Download IFC4 is left out where the server reports no scan-tags interpreter, which it writes IFC with', async () => {
  // The /capabilities row the store's image gives, and the same row where the interpreter is installed.
  const report = (found: boolean) => ({ tools: [{ id: 'scan-tags-python', label: 'Scan tags and IFC interpreter', found,
    usedBy: 'RF-DETR-Seg, EoMT, BioCLIP 2 and architectural IFC4 exports' }] })
  assertEquals(readIfcExport(report(false)), false)
  assertEquals(readIfcExport(report(true)), true)
  assertEquals(readIfcExport({ tools: [] }), null)
  assertEquals(readIfcExport(null), null)
  const route = await fs.readFile(new URL('../../../server/floor_plan_ifc.ts', import.meta.url), 'utf8')
  assert(route.includes("locateTool(runnerToolLookup('scan-tags-python'))"), 'the IFC route needs that interpreter')
  const viewer = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert(viewer.includes('ifcExport = readIfcExport(report)'), 'the editor reads it from its capabilities report')
  assert(/const offered = plan\?\.manifest\.units === 'm' && !scansRefused && ifcExport !== false\n\s*ifc\.hidden = !offered\n/.test(viewer),
    'and leaves the link out once the server says it can\'t')
})

function link() {
  const attributes: Record<string, string> = {}
  return {
    hidden: true,
    attributes,
    setAttribute(name: string, value: string) { attributes[name] = value },
    removeAttribute(name: string) { delete attributes[name] },
  }
}

const dxfManifest = (over: Partial<FloorPlanManifest> = {}) =>
  manifest({ dxfPath: '1700000000000_kitchen #2.floor-plan.dxf', ...over })

test('the DXF shares the panel read and version, and gets its own authorized Place URL', async () => {
  let requests = 0
  const read = await readFloorPlanManifest(scan, async () => {
    requests++
    return json(dxfManifest())
  })
  const version = floorPlanPanelView(read).planVersion
  assert(read.state === 'found' && version !== null)
  const dxf = link()
  showFloorPlanDxfLink(dxf, { scan, version, manifest: read.value }, path => `/worlds/default${path}&token=t0k`)
  assertEquals(requests, 1)
  assertEquals(dxf.hidden, false)
  assertEquals(dxf.attributes['href'], '/worlds/default/scans/1700000000000_kitchen%20%232.floor-plan.dxf?v=2026-11-24T10%3A00%3A00.000Z&token=t0k')
  assertEquals(dxf.attributes['download'], 'Kitchen.floor-plan.dxf')
})

test('a manifest path only indicates availability and cannot redirect a signed download', () => {
  const dxf = link()
  const plan = { scan, version: 'v#2', manifest: dxfManifest({ dxfPath: 'https://invalid.example/other.dxf' }) }
  showFloorPlanDxfLink(dxf, plan, path => path)
  assertEquals(dxf.attributes['href'], '/scans/1700000000000_kitchen%20%232.floor-plan.dxf?v=v%232')
})

test('an unavailable DXF clears a previously signed link immediately, including on a scan switch', () => {
  for (const next of [manifest(), manifest({ dxfSkippedReason: 'unavailable' }), dxfManifest({ dxfPath: '' }),
    dxfManifest({ status: 'skipped' }), dxfManifest({ status: 'error' }), null]) {
    const dxf = link()
    showFloorPlanDxfLink(dxf, { scan, version: 'previous', manifest: dxfManifest() }, path => path + '&token=previous')
    assertEquals(dxf.hidden, false)
    showFloorPlanDxfLink(dxf, next && { scan, version: 'next', manifest: next }, () => {
      throw new Error('an unavailable file must not be signed')
    })
    assertEquals(dxf.hidden, true)
    assertEquals(dxf.attributes, {})
  }
})

test('a scan with no name of its own saves its plan under its room\'s name, or under what it is stored under when it is in none', () => {
  // A scan sent from the phone's upload page into a room is stored under its session's id (scanNameFor in server/main.ts).
  const sent = { ...scan, name: 'sess-photo-20261225-125459-6e580e31', source: 'photo-ingest' } as ScanManifest
  const inKitchen = { room: 'Kitchen', saved: false }
  assertEquals(floorPlanDownloadName({ ...sent, name: 'Kitchen corner' }, 'svg', inKitchen), 'Kitchen corner.floor-plan.svg')
  assertEquals(floorPlanDownloadName(sent, 'svg', inKitchen), 'Kitchen.floor-plan.svg')
  assertEquals(floorPlanDownloadName(sent, 'json', { room: null, saved: false }), 'sess-photo-20261225-125459-6e580e31.floor-plan.json')
  const dxf = link()
  showFloorPlanDxfLink(dxf, { scan: sent, version: 'v1', manifest: dxfManifest() }, path => path, inKitchen)
  assertEquals(dxf.attributes['download'], 'Kitchen.floor-plan.dxf')
})
