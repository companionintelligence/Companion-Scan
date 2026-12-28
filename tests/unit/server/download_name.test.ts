/**
 * The name a browser saves a scan's download under (server/download_name.ts): the name the scan goes by, as the editor's
 * link gives it (its own, else its room's, else what it is stored under), in a header value a browser takes whatever the
 * name holds.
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

test('a scan with no name of its own is named after its room, or by what it is stored under when it is in none', () => {
  // A scan sent from the phone's upload page into a room is stored under its session's id (scanNameFor in server/main.ts).
  const sent = { scanId: 'scan-1798163809028_sess-photo-20261225-125459-6e580e31', name: 'sess-photo-20261225-125459-6e580e31', source: 'photo-ingest' as const }
  const inKitchen = { room: 'Kitchen', saved: false }
  assert.equal(scanDownloadName({ ...sent, name: 'Kitchen corner' }, 'tagged.glb', inKitchen), 'Kitchen corner.tagged.glb')
  assert.equal(scanDownloadName(sent, 'tagged.glb', inKitchen), 'Kitchen.tagged.glb')
  assert.equal(scanDownloadName(sent, 'located.glb', inKitchen), 'Kitchen.located.glb')
  assert.equal(scanDownloadName(sent, 'geojson', inKitchen), 'Kitchen.geojson')
  assert.equal(scanDownloadName(sent, 'tagged.glb', { room: null, saved: false }), 'sess-photo-20261225-125459-6e580e31.tagged.glb')
  // One sent before with the room's name as its own is named the same way. So is a walk.
  assert.equal(scanDownloadName({ ...sent, name: 'kitchen' }, 'tagged.glb', inKitchen), 'Kitchen.tagged.glb')
  assert.equal(scanDownloadName({ scanId: 'scan-1', name: 'room-scan-2026-12-23T17-06-01' }, 'geojson', inKitchen), 'Kitchen.geojson')
  // A name a person saved is the scan's even when it reads as its room's.
  assert.equal(scanDownloadName({ ...sent, name: 'kitchen' }, 'tagged.glb', { room: 'Kitchen', saved: true }), 'kitchen.tagged.glb')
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
  assert(main.includes("attachmentDisposition(scanDownloadName(scan,'geojson',nameAbout))"), 'the GeoJSON')
  assert(main.includes("attachmentDisposition(scanDownloadName(scan, includeGeoPose ? 'located.glb' : 'tagged.glb', nameAbout))"), 'both GLBs')
  // With the room the scan is filed in (from its Place's areas) and whether a person saved its name.
  assert(main.includes('const areas = world.projectId ? await placeAreasOf(world.projectId) : null\n  const nameAbout = aboutScanName(scan, world.editPatches, areas)'), 'the room')
  // The GLB's node is named by the same rule (exportScanName, server/world_export.ts), with the same rooms.
  assert(main.includes('const options = {onlyScanId:scan.scanId, tags:new Map([[scan.scanId,tags]]), includeGeoPose, areas}'), 'the GLB\'s node')
})

test('the Place export and the agents page name a scan as the downloads do, by its room when it has no name of its own', async () => {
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
