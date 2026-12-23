/**
 * The name a browser saves a scan's download under (server/download_name.ts): the scan's name, as the editor's link
 * gives it, in a header value a browser takes whatever the name holds.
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
})
