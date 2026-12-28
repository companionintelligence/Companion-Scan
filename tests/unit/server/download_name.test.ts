/**
 * The name a browser saves a scan's download under (server/download_name.ts): the name the scan is stored under, as the
 * editor's link gives it, in a header value a browser takes whatever the name holds. A scan with no name of its own keeps
 * its walk's file name or its session id, not its room's, so two scans of one room save as two files.
 *
 *   node --test tests/unit/server/download_name.test.ts
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { attachmentDisposition, scanDownloadName } from '../../../server/download_name.ts'

test('a download is named after the scan, or its id when it has no name, as the editor names the link', () => {
  const scan = { scanId: 'scan-1798045561837_room-scan-2026-12-23t17-06-01', name: 'room-scan-2026-12-23T17-06-01' }
  assert.equal(scanDownloadName(scan, 'tagged.glb'), 'room-scan-2026-12-23T17-06-01.tagged.glb')
  assert.equal(scanDownloadName(scan, 'located.glb'), 'room-scan-2026-12-23T17-06-01.located.glb')
  assert.equal(scanDownloadName({ ...scan, name: '' }, 'geojson'), 'scan-1798045561837_room-scan-2026-12-23t17-06-01.geojson')
  assert.equal(attachmentDisposition('room-scan-2026-12-23T17-06-01.tagged.glb'), 'attachment; filename="room-scan-2026-12-23T17-06-01.tagged.glb"')
})

test('two walks of one room with no name typed save under their own file names, and a scan sent with none under its session', () => {
  // Both in Kitchen, each stored under its walk's file name. Named after the room, both would save as Kitchen.tagged.glb.
  const walks = [
    { scanId: 'scan-1798446060000_room-scan-2026-12-28t09-01-00', name: 'room-scan-2026-12-28T09-01-00' },
    { scanId: 'scan-1798446120000_room-scan-2026-12-28t09-02-00', name: 'room-scan-2026-12-28T09-02-00' },
  ]
  assert.deepEqual(walks.map((walk) => scanDownloadName(walk, 'tagged.glb')), ['room-scan-2026-12-28T09-01-00.tagged.glb', 'room-scan-2026-12-28T09-02-00.tagged.glb'])
  // A scan sent with no name is stored under its session's id (scanNameFor in server/main.ts); one the upload page sent
  // into Kitchen under the room's name; one a person named under that name.
  assert.equal(scanDownloadName({ scanId: 'scan-1798163809028_sess-photo-20261225-125459-6e580e31', name: 'sess-photo-20261225-125459-6e580e31' }, 'geojson'),
    'sess-photo-20261225-125459-6e580e31.geojson')
  assert.equal(scanDownloadName({ scanId: 's', name: 'Kitchen' }, 'located.glb'), 'Kitchen.located.glb')
  assert.equal(scanDownloadName({ scanId: 's', name: 'Kitchen corner' }, 'tagged.glb'), 'Kitchen corner.tagged.glb')
})

test('a name a header cannot hold as it is goes whole in filename*, with a plain filename beside it', () => {
  assert.equal(attachmentDisposition('Küche.tagged.glb'), 'attachment; filename="K_che.tagged.glb"; filename*=UTF-8\'\'K%C3%BCche.tagged.glb')
  // A quote ends the plain value early, and ' ( ) * are outside RFC 8187's attr-char although encodeURIComponent keeps them.
  assert.equal(attachmentDisposition('Kim\'s "old" (2) desk*.geojson'),
    'attachment; filename="Kim_s _old_ _2_ desk_.geojson"; filename*=UTF-8\'\'Kim%27s%20%22old%22%20%282%29%20desk%2A.geojson')
  assert.equal(decodeURIComponent('K%C3%BCche.tagged.glb'), 'Küche.tagged.glb')
  // No line break or other control character reaches the header.
  assert.doesNotMatch(attachmentDisposition('a\r\nSet-Cookie: x.geojson'), /[\r\n]/)
})

test('the tagged GLB, the located GLB and the GeoJSON send that name, not one fixed name for every scan', async () => {
  const main = await readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assert(!/filename="(tagged|located)\.glb"|filename="objects\.geojson"/.test(main), 'no fixed download name is left')
  assert(main.includes("attachmentDisposition(scanDownloadName(scan,'geojson'))"), 'the GeoJSON')
  assert(main.includes("attachmentDisposition(scanDownloadName(scan, includeGeoPose ? 'located.glb' : 'tagged.glb'))"), 'both GLBs')
  // The GLB's node inside is named as the Place export names it (exportScanName, server/world_export.ts), with the Place's rooms.
  assert(main.includes('const areas = world.projectId ? await placeAreasOf(world.projectId) : null\n  return buildTagDownload('), 'the rooms')
  assert(main.includes('const options = {onlyScanId:scan.scanId, tags:new Map([[scan.scanId,tags]]), includeGeoPose, areas}'), 'the GLB\'s node')
})

test('the Place export and the agents page name a scan by its room when it has no name of its own', async () => {
  const main = await readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const body = (from: string) => main.slice(main.indexOf(from), main.indexOf('\n}\n', main.indexOf(from)))
  const exported = body('async function _runExportWorldJob(')
  assert(exported.includes('const areas = world.projectId ? await placeAreasOf(world.projectId) : null'), 'the export reads the rooms')
  assert(exported.includes('composeWorldExport(world, scanGlbs, { includeGeoPose, includeLayers, scanLayers, tags, areas })'), 'the file\'s nodes')
  assert(exported.includes('Could not read the GLB for "${exportScanName(scan, world, areas)}"'), 'what the job says of a GLB it could not read')
  assert(!exported.includes('scan.name || scan.filename'), 'no stored name is said')
  const preview = body('async function previewAgentScans(')
  assert(preview.includes('const areas = world.projectId ? await placeAreasOf(world.projectId) : null'), 'the agents page reads the rooms')
  assert(preview.includes('name: shownScanName(scan, aboutScanName(scan, world.editPatches, areas))'), 'and lists each scan by the name the agent tools give it')
  // A Places registry that can't be read names no room: neither the export nor the page fails for it.
  assert(body('async function placeAreasOf(').includes('loadProjects().catch(() => null)'))
})
