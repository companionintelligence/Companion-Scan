/**
 * What the web client writes into markup from data it did not make: a Place's name in its map pin, a floor, area or
 * address that is not text (in markup and in the editor's building and floor names), the label and class of an icon
 * and the Memory address a toast offers to open. Each is data, not markup, so each goes through the one HTML escape
 * (src/viewer/html.ts) or its text coercion, or, for an address, is opened only when it is a web address.
 *
 * Run: node --no-warnings --test tests/unit/node/web_markup_escaping.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addressReach } from '../../../src/agents/agent-setup.ts'
import { icon, iconLabel, lucideIcon } from '../../../src/ui/icons.ts'
import { escapeHtml } from '../../../src/viewer/html.ts'
import { loadCompiledQrCode } from '../../../scripts/lib/qr-code-compiled.mjs'
import type { Project } from '../../../src/world/types.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

/** A Place as GET /project-locations lists it, on the map. */
const located = (overrides: Record<string, unknown>) => ({
  projectId: 'proj-1700000000000',
  name: 'Home',
  lat: 51.5,
  lng: -0.12,
  address: null,
  capturedAt: null,
  scanCount: 0,
  ...overrides,
})

test('a Place name in its map pin is escaped, as the same name in its popup is', async () => {
  // Imported here, so that only this test fails where the module cannot be loaded.
  const { buildPinHtml } = await import('../../../src/viewer/geomap.ts')
  const pin = buildPinHtml(located({ name: '<!-- kitchen' }), false)
  assert.match(pin, /<span class="viewer-geomap-pin-label">&lt;!<\/span>/)
  assert.doesNotMatch(pin, /<!/, 'no markup starts inside the label')
  assert.match(buildPinHtml(located({ name: '"a' }), true), /<span class="viewer-geomap-pin-label">&quot;A<\/span>/)
  assert.match(buildPinHtml(located({ name: 'kitchen' }), false), /<span class="viewer-geomap-pin-label">KI<\/span>/, 'a plain name is drawn as before')
})

test('the shared escape writes a number as its text, null and undefined as nothing, and escapes the single quote', () => {
  assert.equal(escapeHtml(5), '5', 'a floor named 5')
  assert.equal(escapeHtml(0), '0')
  assert.equal(escapeHtml(false), 'false')
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(`<a href='x' title="y">Tom & Kim's</a>`), '&lt;a href=&#39;x&#39; title=&quot;y&quot;&gt;Tom &amp; Kim&#39;s&lt;/a&gt;')
})

test('the editor\'s building and floor names read a name that is not text as text, so the Place still loads', async () => {
  const { hierarchyNameCandidates, normalizedHierarchyName } = await import('../../../src/viewer/place-hierarchy.ts')
  const { textOf } = await import('../../../src/viewer/html.ts')
  // A Place saved before the server took only text for these, or written by hand: GET /projects serves it as stored.
  const places = [
    { projectId: 'p1', name: 'Annex', placeType: 'building', buildingName: 12, floorName: 3, floors: [{ floorId: 'f1', name: 5, level: 0, rooms: [] }],
      areas: [{ areaId: 'a1', name: 4, kind: 'floor' }, { areaId: 'a2', name: 6, kind: 'building' }, { areaId: 'a3', name: null, kind: 'floor' }] },
    { projectId: 'p2', name: 'Level 2', placeType: 'floor', buildingName: ' Annex ', floors: [{ floorId: 'f2', name: ' Ground ', level: 0, rooms: [] }] },
    { projectId: 'p3', name: 'Shed', floors: [{ floorId: 'f3', level: 0, rooms: [] }] },
  ] as unknown as Project[]
  assert.deepEqual(hierarchyNameCandidates(places, 'floor'), ['3', '4', '5', 'Ground', 'Level 2'])
  assert.deepEqual(hierarchyNameCandidates(places, 'building'), ['12', '6', 'Annex'])
  assert.equal(normalizedHierarchyName(12), '12')
  assert.equal(normalizedHierarchyName(' Annex '), 'annex')
  assert.equal(normalizedHierarchyName(undefined), '')
  for (const [value, text] of [[5, '5'], [0, '0'], [null, ''], [undefined, ''], [' Kitchen ', ' Kitchen ']] as const) assert.equal(textOf(value), text)
  // viewer.ts asks the module, with no copy of its own that calls trim() on a name.
  const viewer = read('src/viewer/viewer.ts')
  assert.match(viewer, /^import \{ hierarchyNameCandidates, normalizedHierarchyName \} from '\.\/place-hierarchy\.ts'$/m)
  assert.doesNotMatch(viewer, /function (hierarchyNameCandidates|normalizedHierarchyName)\(/)
})

test('a map popup whose address is not text is drawn, so the pins after it are too', async () => {
  const { buildPopupHtml } = await import('../../../src/viewer/geomap.ts')
  const popup = buildPopupHtml(located({ name: 'Numbered', address: 5 }))
  assert.match(popup, /<div class="viewer-geomap-popup-address">5<\/div>/)
  assert.match(buildPopupHtml(located({ name: "Kim's" })), /<div class="viewer-geomap-popup-name">Kim&#39;s<\/div>/)
})

test('the map plane panel and the QR code label use the shared escape, with no copy of their own', async () => {
  const panel = read('src/viewer/map-plane-panel.ts')
  assert.match(panel, /^import \{ escapeHtml \} from '\.\/html\.ts'$/m)
  assert.doesNotMatch(panel, /replace\(\/&\/g/, 'no escape of its own')
  const qr = read('src/ui/qr-code.ts')
  assert.match(qr, /^import \{ escapeHtml \} from '\.\.\/viewer\/html\.ts'$/m)
  assert.doesNotMatch(qr, /replace\(\/&\/g/, 'no escape of its own')
  const { qrCodeSvg } = await loadCompiledQrCode()
  assert.match(qrCodeSvg('https://scan.example/scanner.html', { label: `Kim's "scanner" & <b>` }), /aria-label="Kim&#39;s &quot;scanner&quot; &amp; &lt;b&gt;"/)
})

test('an icon\'s label and class are escaped, by iconLabel, icon and lucideIcon alike', () => {
  const labelled = iconLabel('box', '<img src=x onerror=alert(1)>', { className: '" onload="x' })
  assert.match(labelled, /<span>&lt;img src=x onerror=alert\(1\)&gt;<\/span><\/span>$/)
  assert.match(labelled, /<svg class="&quot; onload=&quot;x" /)
  assert.doesNotMatch(labelled, /<img|onload="/)
  assert.match(icon('box', { className: `a' b` }), /^<svg class="a&#39; b" /)
  const lucide = lucideIcon('map-pin', { className: '"><script>x</script>' })
  assert.match(lucide, /^<svg class="&quot;&gt;&lt;script&gt;x&lt;\/script&gt;" /)
  assert.doesNotMatch(lucide, /<script/)
  assert.equal(iconLabel('box', 'Export GLB', { size: '15px' }).replace(/<[^>]+>/g, ''), 'Export GLB', 'a plain label is drawn as before')
  assert.match(lucideIcon('map-pin', { size: '20px', className: 'fp-icon' }), /^<svg class="fp-icon" width="20px" height="20px" /)
})

test('only an http or https address has a reach, so a javascript: Memory address gets no button to open it', () => {
  for (const address of [
    'javascript://memory.example.ts.net/%0aalert(document.domain)',
    'javascript://memory.example.com/%0aalert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file://memory.example.ts.net/etc/passwd',
    'vbscript://memory.example.ts.net/x',
  ]) {
    assert.throws(() => addressReach(address), /http or https/, address)
  }
  assert.equal(addressReach('https://memory.example.ts.net'), 'tailnet')
  assert.equal(addressReach('http://100.101.102.103:8080'), 'tailnet')
  assert.equal(addressReach('https://memory.example.com'), 'public')
  // The Share sheet asks through reachOf, which reads a throw as no reach, and offers Open only for tailnet or public.
  const share = read('src/ui/fp/share.ts')
  assert.match(share, /const reach = address \? reachOf\(address\) : null/)
  assert.match(share, /\.\.\.\(address && \(reach === 'tailnet' \|\| reach === 'public'\)\n\s+\? \{ action: \{ label: SHARE_COPY\.openInMemory,/)
  assert.match(share, /function reachOf\(address: string\): ReturnType<typeof addressReach> \| null \{\n\s+try \{\n\s+return addressReach\(address\)\n\s+\} catch \{\n\s+return null/)
})
