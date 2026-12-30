/**
 * "The scan (GLB)" on the editor's scan page, and the row of a scan drawn with no GLB (src/viewer/viewer.ts). A splat, a
 * 4D person or placed objects give such a scan a root in the view (ensureScanRootInWorld) that counts as loaded, so the
 * scan page used to offer the scan's GLB, which the server answered with 404, and the row called every one a splat.
 *
 * viewer.ts runs its DOM code when it is imported, so node cannot load it. As in wp-splat-alignment-note.test.ts these
 * checks take ensureScanRootInWorld from the source and run it over stand-ins, and read the source for the rest.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/editor_scan_glb.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level declaration of viewer.ts, from its first line to the closing brace at column 0. */
function topLevel(start: RegExp): string {
  const from = source.search(start)
  assert.notEqual(from, -1, `viewer.ts declares ${start}`)
  const to = source.indexOf('\n}\n', from)
  assert.notEqual(to, -1, `viewer.ts ends ${start}`)
  return source.slice(from + 1, to + 3)
}

const fn = (name: string): string => topLevel(new RegExp(`\\n(?:async )?function ${name}\\(`))

interface Loaded { root: Group; loaded: boolean; glb: boolean; drawn?: string; visible: boolean }

class Group {
  name = ''
  parent: Group | null = null
  userData: Record<string, unknown> = {}
  visible = true
}

/** ensureScanRootInWorld over stand-ins for the scene, the scans and their rows. */
function editor() {
  const loadedScans = new Map<string, Loaded>()
  const rows = new Map<string, string>()
  const worldGroup = { add: (root: Group) => { root.parent = worldGroup as unknown as Group } }
  const scope = {
    THREE: { Group },
    worldGroup,
    loadedScans,
    setScanStatus: (scanId: string, status: string) => rows.set(scanId, status),
    applyMatrix: () => {},
    assignStableObjectIds: () => {},
    scanChosen: () => true,
    outsideDeskFloor: () => false,
    scanRendered: () => true,
  }
  const code = stripTypeScriptTypes([
    fn('ensureScanRootInWorld'),
    topLevel(/\nconst DRAWN_WITHOUT_GLB\b/),
    source.split('\n').find((line) => line.startsWith('const DRAWN_ORDER '))!,
  ].join('\n')) + '\nreturn { ensure: ensureScanRootInWorld, words: DRAWN_WITHOUT_GLB }'
  const run = new Function(...Object.keys(scope), code)(...Object.values(scope)) as {
    ensure: (scan: { scanId: string; filename: string; name: string; localToWorld: number[] }, drawn?: string) => Group | null
    words: Record<string, string>
  }
  const scan = (scanId: string) => ({ scanId, filename: `${scanId}.glb`, name: '', localToWorld: [] })
  return { ...run, scan, loadedScans, rows }
}

test('a splat, a 4D person or placed objects give a scan with no GLB a root, and its row says which', () => {
  const ui = editor()
  for (const drawn of ['splat', 'person', 'objects']) {
    const scan = ui.scan(drawn)
    // As loadScanIntoWorld leaves a scan whose GLB answered 404.
    ui.rows.set(scan.scanId, 'No geometry yet — ingested, awaiting reconstruction. Run a reconstruct job for this scan.')
    const root = ui.ensure(scan, drawn)
    assert.ok(root?.parent, `${drawn}: the root is in the view`)
    const loaded = ui.loadedScans.get(scan.scanId)!
    assert.deepEqual([loaded.loaded, loaded.glb], [true, false], `${drawn}: a root, and no GLB`)
    assert.equal(ui.rows.get(scan.scanId), ui.words[drawn], drawn)
  }
  assert.deepEqual(Object.values(ui.words), [
    'Photoreal splat only — no mesh geometry for this scan.',
    '4D person only. No mesh geometry for this scan.',
    'Placed objects only. No mesh geometry for this scan.',
  ])
  // A LiDAR layer's root (scanLayerRoot) names nothing, so the row keeps what it said.
  ui.rows.set('lidar', 'Loading GLB...')
  ui.ensure(ui.scan('lidar'))
  assert.equal(ui.rows.get('lidar'), 'Loading GLB...')
})

test('a scan with a splat and placed objects is named by its splat, whichever came first', () => {
  const ui = editor()
  const scan = ui.scan('kitchen')
  const root = ui.ensure(scan, 'objects')
  assert.equal(ui.rows.get('kitchen'), ui.words['objects'])
  assert.equal(ui.ensure(scan, 'splat'), root, 'the same root')
  assert.equal(ui.rows.get('kitchen'), ui.words['splat'])
  ui.ensure(scan, 'objects')
  assert.equal(ui.rows.get('kitchen'), ui.words['splat'], 'objects drawn again do not take the splat\'s place')
  // A GLB's root is the scan's own: what is drawn under it says nothing on the row.
  ui.rows.set('hall', 'Ready')
  const hall = new Group()
  hall.parent = new Group()
  ui.loadedScans.set('hall', { root: hall, loaded: true, glb: true, visible: true })
  assert.equal(ui.ensure(ui.scan('hall'), 'splat'), hall)
  assert.equal(ui.rows.get('hall'), 'Ready')
})

test('"The scan (GLB)" is offered only when the scan\'s own GLB is in the view', () => {
  assert.match(fn('scanPage'), /document\.getElementById\('scan-download-glb'\)!\.hidden = loadedScans\.get\(scan\.scanId\)\?\.glb !== true\n/)
  // The GLB or its preview: integrateScanRoot is the one place a root that came from a file is the scan's.
  assert.match(fn('integrateScanRoot'), /loadedScans\.set\(scan\.scanId, \{[^}]*loaded: true,\s*glb: true,\s*\}\)/)
  // A GLB that didn't come leaves none, and a load that fails after a preview keeps the preview's.
  const load = fn('loadScanIntoWorld')
  assert.match(load, /loadedScans\.set\(scan\.scanId, \{ \.\.\.previous, manifest: scan, error: message \}\)/)
  assert.match(load, /loaded: false,\s*glb: false,\s*error: message,/)
  // Every caller that draws with no GLB says what it draws.
  assert.match(fn('standSplat'), /ensureScanRootInWorld\(scan, 'splat'\)/)
  assert.match(fn('attachMacSplat'), /ensureScanRootInWorld\(scan, 'splat'\)/)
  assert.match(fn('ensureSplat4DLayer'), /ensureScanRootInWorld\(scan, 'person'\)/)
  assert.match(fn('ensureScanPanopticLayer'), /ensureScanRootInWorld\(scan, 'objects'\)/)
  assert.match(fn('scanLayerRoot'), /return ensureScanRootInWorld\(scan\)\n/)
})
