/**
 * The editor's Floor plan section (src/viewer/floor-plan-layer.ts): the URLs it reads, the job it queues, and what it
 * says for each answer a read can give (src/viewer/artifact-read.ts). The responses are the ones the Scan server gives:
 * a JSON 404 from the artifact route for a plan that is not there, Hono's text 404 for a path no route matches.
 *
 * And where the section sits: in the Layers tab, as a tool of its own, while the View menu keeps its six layers. The
 * plan is not scene geometry, so it is not a seventh layer (the module's header says why).
 *
 * And the DXF download (src/viewer/floor-plan-dxf-link.ts): it follows the JSON download, and is offered only when the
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
import {
  type DownloadLink,
  floorPlanDxfFollower,
  floorPlanSiblings,
} from '../../../src/viewer/floor-plan-dxf-link.ts'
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

test('the section is under Advanced on a scan\'s page, its files under Download, and the View menu keeps its six layers', async () => {
  const html = await fs.readFile(new URL('../../../viewer.html', import.meta.url), 'utf8')
  const advanced = html.slice(html.indexOf('id="scan-advanced"'), html.indexOf('id="picked-photo"'))
  const section = advanced.slice(advanced.indexOf('id="floor-plan-section"'), advanced.indexOf('id="sensenova-section"'))
  assert(advanced.includes('<details class="layer-tool" id="floor-plan-section">'), 'a layer-tool section under Advanced')
  for (const id of ['floor-plan-status', 'floor-plan-stats', 'floor-plan-preview-img', 'btn-floor-plan']) {
    assert(section.includes(`id="${id}"`), `#${id} is in the section`)
  }
  const files = html.slice(html.indexOf('id="scan-download"'), html.indexOf('id="scan-advanced"'))
  for (const id of ['floor-plan-download-svg', 'floor-plan-download-json', 'floor-plan-download-dxf']) {
    assert(files.includes(`id="${id}"`), `#${id} is with the scan's files`)
  }
  const layer = await fs.readFile(new URL('../../../src/viewer/floor-plan-layer.ts', import.meta.url), 'utf8')
  assert(layer.includes("\nimport './floor-plan-dxf-link.ts'\n"), 'the layer viewer.ts imports starts the DXF link')
  const viewLayers = [...html.matchAll(/data-view-layer="([a-zA-Z]+)"/g)].map((m) => m[1])
  assertEquals(viewLayers, ['cameraTrail', 'scannedImages', 'detectedObjects', 'hitPoints', 'planes', 'splats'])
})

/** An `<a>` as the follower sees one. */
function link(hidden = true, attributes: Record<string, string> = {}): DownloadLink & { attributes: Record<string, string> } {
  return {
    hidden,
    attributes,
    getAttribute(name) {
      return this.attributes[name] ?? null
    },
    setAttribute(name, value) {
      this.attributes[name] = value
    },
  }
}

/** The JSON download as viewer.ts sets it for `scan`, with an access token on the URL. */
const shownPlan = (version = '2026-11-24T10:00:00.000Z') =>
  link(false, { href: `${floorPlanJsonUrl(scan, version)}&token=t0k`, download: floorPlanDownloadName(scan, 'json') })

const dxfManifest = (over: Partial<FloorPlanManifest> = {}) =>
  manifest({ dxfPath: '1700000000000_kitchen #2.floor-plan.dxf', ...over })

test('the DXF and the manifest are the JSON\'s neighbours, with its version and token kept', () => {
  assertEquals(floorPlanSiblings(`${floorPlanJsonUrl(scan, 'v1')}&token=t0k`), {
    dxf: '/scans/1700000000000_kitchen%20%232.floor-plan.dxf?v=v1&token=t0k',
    manifest: '/scans/1700000000000_kitchen%20%232.floor-plan.manifest.json?v=v1&token=t0k',
  })
  assertEquals(floorPlanSiblings(floorPlanJsonUrl(scan))?.manifest, floorPlanManifestUrl(scan))
  assertEquals(floorPlanSiblings('#'), null)
  assertEquals(floorPlanSiblings('/scans/a.floor-plan.manifest.json'), null)
})

test('a shown plan whose manifest names a DXF offers it, under the scan\'s name', async () => {
  const asked: string[] = []
  const dxf = link()
  await floorPlanDxfFollower(shownPlan(), dxf, (url) => {
    asked.push(url)
    return Promise.resolve(json(dxfManifest()))
  })()
  assertEquals(dxf.hidden, false)
  assertEquals(dxf.attributes['href'], '/scans/1700000000000_kitchen%20%232.floor-plan.dxf?v=2026-11-24T10%3A00%3A00.000Z&token=t0k')
  assertEquals(dxf.attributes['download'], 'Kitchen.floor-plan.dxf')
  assertEquals(asked.length, 1)
  assertStringIncludes(asked[0]!, '.floor-plan.manifest.json?v=')
})

test('no DXF link for a plan with no DXF, a run that is not ok, an unreadable manifest, or a hidden plan', async () => {
  const cases: Array<[string, () => Promise<Response>]> = [
    ['an older plan', answer(json(manifest()))],
    ['a plan whose worker wrote no DXF', answer(json(manifest({ dxfSkippedReason: 'the floor-plan worker wrote no DXF' })))],
    ['a failed run', answer(json(dxfManifest({ status: 'error' })))],
    ['no manifest', answer(json({ error: 'Splat artifact not found' }, 404))],
    ['no answer', () => Promise.reject(new Error('offline'))],
  ]
  for (const [what, fetcher] of cases) {
    const dxf = link(false)
    await floorPlanDxfFollower(shownPlan(), dxf, fetcher)()
    assertEquals(dxf.hidden, true, what)
  }
  const dxf = link(false)
  await floorPlanDxfFollower(link(true, shownPlan().attributes), dxf, () => {
    throw new Error('a hidden plan is not read')
  })()
  assertEquals(dxf.hidden, true)
})

test('a read that a later change overtook does not put the last plan\'s DXF back', async () => {
  const jsonLink = shownPlan('first')
  const dxf = link()
  let release: (response: Response) => void = () => {}
  const follow = floorPlanDxfFollower(jsonLink, dxf, () => new Promise<Response>((resolve) => (release = resolve)))
  const first = follow()
  const answerFirst = release
  // Another scan is picked before the first answer: viewer.ts hides the downloads.
  jsonLink.hidden = true
  await follow()
  answerFirst(json(dxfManifest()))
  await first
  assertEquals(dxf.hidden, true)
  assertEquals(dxf.attributes['href'], undefined)
})
