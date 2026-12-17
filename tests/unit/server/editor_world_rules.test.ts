/// <reference lib="dom" />
/**
 * The rules both editors share (src/viewer/world-rules.ts, F-41, FN-083), and the editor pieces that moved out of
 * viewer.html and into code: the drawer layout (src/viewer/editor-layout.ts, FN-064) and the desktop app's scanner
 * entry (src/viewer/desktop-nav.ts, FN-019). Also the 4D layer's request path (src/viewer/splat4d-layer.ts), whose
 * manifest now carries the editor's token like every other request (F-10).
 */
import { assert, assertEquals } from './assert.ts'
import * as THREE from 'three'
import {
  applyLocalToWorld,
  fetchOptimizationManifest,
  fullScanGlbPath,
  newestPlace,
  optimizationManifestPath,
  previewScanGlb,
  unassignedWorldWithNewestScan,
  worldSlugFrom,
  type OptimizationManifest,
} from '../../../src/viewer/world-rules.ts'
import { worldSlugFrom as headsetSlug } from '../../../src/viewer/xr-world-model.ts'
import { addAccessToken } from '../../../src/shared/access-token.ts'
import { DESKTOP_SCAN_ENTRY, relabelScanEntryForDesktop } from '../../../src/viewer/desktop-nav.ts'
import { fetchPerson4DManifest } from '../../../src/viewer/splat4d-layer.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

test('worldSlugFrom: ?world=, else the Place world for ?project=, else default, and the headset reads the same rule', () => {
  assertEquals(worldSlugFrom('?world=house&project=p1'), 'house')
  assertEquals(worldSlugFrom('?project=p1'), 'project-p1')
  assertEquals(worldSlugFrom(''), 'default')
  assert(headsetSlug === worldSlugFrom, 'one function, re-exported for the headset editor')
})

test('newestPlace: the Place with the newest scan, skipping empty ones, null when none has a scan', () => {
  const at = (projectId: string, scanCount: number, capturedAt: string | null) => ({ projectId, scanCount, capturedAt })
  assertEquals(newestPlace([at('proj-default', 3, '2026-11-29T20:49:41Z'), at('proj-home', 1, '2026-11-28T10:00:00Z')]), 'proj-default')
  assertEquals(newestPlace([at('proj-default', 3, '2026-11-01T00:00:00Z'), at('proj-home', 1, '2026-11-28T10:00:00Z')]), 'proj-home')
  assertEquals(newestPlace([at('proj-default', 0, '2026-11-29T00:00:00Z'), at('proj-home', 2, null)]), null)
  assertEquals(newestPlace([]), null)
})

test('unassignedWorldWithNewestScan: the Unassigned Place world unless only the default world has the newer scan', () => {
  const scan = (capturedAt: string | null) => ({ capturedAt })
  assertEquals(unassignedWorldWithNewestScan([scan('2026-11-29T00:00:00Z')], [scan('2026-11-01T00:00:00Z')]), 'project-proj-default')
  assertEquals(unassignedWorldWithNewestScan([scan('2026-11-01T00:00:00Z')], [scan('2026-11-29T00:00:00Z')]), 'default')
  assertEquals(unassignedWorldWithNewestScan([], [scan(null)]), 'default')
  assertEquals(unassignedWorldWithNewestScan([scan(null)], []), 'project-proj-default')
  assertEquals(unassignedWorldWithNewestScan([], []), 'project-proj-default')
})

const MANIFEST: OptimizationManifest = {
  artifacts: {
    optimized: { filename: 'room.opt.glb', bytes: 100, draco: true, quantized: true },
    lods: [{ filename: 'room.lod0.glb', bytes: 10, points: 1000, voxelM: 0.05 }],
  },
}

test('the GLB lookup: the optimized artifact when there is one, the preview LOD, else the scan GLB', () => {
  const scan = { glbUrl: '/scans/room.glb' }
  assertEquals(fullScanGlbPath(scan, MANIFEST), '/scans/room.opt.glb')
  assertEquals(fullScanGlbPath(scan, null), '/scans/room.glb')
  assertEquals(previewScanGlb(MANIFEST), { path: '/scans/room.lod0.glb', bytes: 10 })
  assertEquals(previewScanGlb(null), null)
  assertEquals(previewScanGlb({ artifacts: { ...MANIFEST.artifacts, lods: [] } }), null)
  assertEquals(optimizationManifestPath('a b.glb'), '/scans/a%20b.glb/manifest')
})

test('the manifest is fetched through the caller, so it carries the caller\'s token', async () => {
  const asked: string[] = []
  const request = (path: string) => {
    asked.push(addAccessToken(path, 'T'))
    return Promise.resolve(new Response(JSON.stringify(MANIFEST), { headers: { 'Content-Type': 'application/json' } }))
  }
  assertEquals(await fetchOptimizationManifest('room.glb', request), MANIFEST)
  assertEquals(asked, ['/scans/room.glb/manifest?token=T'])
  // No optimized artifact, an error status, or a failed request: no manifest to use.
  const none = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }))
  assertEquals(await fetchOptimizationManifest('room.glb', none({ artifacts: {} })), null)
  assertEquals(await fetchOptimizationManifest('room.glb', none({}, 404)), null)
  assertEquals(await fetchOptimizationManifest('room.glb', () => Promise.reject(new TypeError('Failed to fetch'))), null)
})

test('applyLocalToWorld places by a column-major 4x4, and leaves the object alone for anything else', () => {
  const matrix = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5), new THREE.Vector3(1, 1, 1))
  const obj = new THREE.Object3D()
  applyLocalToWorld(obj, matrix.toArray())
  assertEquals(obj.position.toArray(), [1, 2, 3])
  const untouched = new THREE.Object3D()
  applyLocalToWorld(untouched, undefined)
  applyLocalToWorld(untouched, [1, 2, 3])
  assertEquals(untouched.position.toArray(), [0, 0, 0])
})

test('the 4D manifest is requested through the URL builder it is given (the editor passes its token-adding one)', async () => {
  const realFetch = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input))
    return Promise.resolve(new Response(JSON.stringify({ status: 'ok', frameCount: 3, fps: 5 }), { headers: { 'Content-Type': 'application/json' } }))
  }) as typeof fetch
  try {
    const manifest = await fetchPerson4DManifest('person.glb', (path) => addAccessToken(path, 'T'))
    assertEquals(manifest?.frameCount, 3)
    assertEquals(asked, ['/scans/person.4d-capture.manifest.json?token=T'])
  } finally {
    globalThis.fetch = realFetch
  }
})

// ── A small stand-in for the parts of the DOM the two layout modules touch ──────────────────────────────────

class FakeClassList {
  private readonly names = new Set<string>()
  constructor(initial: string[] = []) { for (const name of initial) this.names.add(name) }
  add(...names: string[]) { for (const name of names) this.names.add(name) }
  remove(...names: string[]) { for (const name of names) this.names.delete(name) }
  contains(name: string) { return this.names.has(name) }
  toggle(name: string, force?: boolean) {
    const on = force ?? !this.names.has(name)
    if (on) this.names.add(name)
    else this.names.delete(name)
    return on
  }
}

class FakeElement {
  textContent: string | null = ''
  parent: FakeElement | null = null
  readonly children: FakeElement[] = []
  readonly classList: FakeClassList
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Array<() => void>>()
  readonly id: string
  readonly tag: string
  constructor(id: string, classes: string[] = [], tag = 'div') {
    this.id = id
    this.tag = tag
    this.classList = new FakeClassList(classes)
  }
  appendChild(child: FakeElement) {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = this
    this.children.push(child)
    return child
  }
  get parentElement() { return this.parent }
  insertBefore(child: FakeElement, before: FakeElement) {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = this
    this.children.splice(this.children.indexOf(before), 0, child)
    return child
  }
  prepend(...children: FakeElement[]) {
    for (const child of children) this.appendChild(child)
    this.children.splice(this.children.length - children.length, children.length)
    this.children.unshift(...children)
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  addEventListener(type: string, listener: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]) }
  click() { for (const listener of this.listeners.get('click') ?? []) listener() }
  querySelector(selector: string): FakeElement | null {
    if (selector === ':scope > details.layer-tool') return this.children.find((child) => child.tag === 'details' && child.classList.contains('layer-tool')) ?? null
    return this.children.find((child) => child.tag === selector) ?? null
  }
}

function fakeDocument(elements: FakeElement[]) {
  const byId = new Map(elements.map((element) => [element.id, element]))
  return { getElementById: (id: string) => byId.get(id) ?? null }
}

test('FN-064: the drawer layout moves the Project, Layers and Edit panels and the two layer controls, as the inline script did', async () => {
  const { arrangeDrawerPanels } = await import('../../../src/viewer/editor-layout.ts')
  const host = new FakeElement('details-panel-host')
  const panels = ['world', 'layers', 'edit'].map((name) => new FakeElement(`tab-${name}`, ['sidebar-panel', ...(name === 'world' ? ['active'] : [])]))
  const layerInfo = new FakeElement('sidebar-layer-info')
  const layersPanel = new FakeElement('layers-panel-content')
  const sceneLayers = new FakeElement('scene-layers', ['layer-tool'], 'details')
  layersPanel.appendChild(sceneLayers)
  const quality = new FakeElement('quality-section')
  arrangeDrawerPanels(fakeDocument([host, ...panels, layerInfo, layersPanel, quality]) as unknown as Document)
  assertEquals(host.children.map((child) => child.id), ['tab-world', 'tab-layers', 'tab-edit'])
  for (const panel of panels) {
    assert(panel.classList.contains('details-panel'))
    assert(!panel.classList.contains('sidebar-panel') && !panel.classList.contains('active'))
  }
  assertEquals(layerInfo.children.map((child) => child.id), ['quality-section', 'scene-layers'])
})

test('where the drawers are sheets the left rail\'s Layers and Project sections head their panels, and go back', async () => {
  const { arrangeDrawerPanels } = await import('../../../src/viewer/editor-layout.ts')
  const layerInfo = new FakeElement('sidebar-layer-info')
  const sidebar = new FakeElement('sidebar')
  const hierarchy = new FakeElement('project-hierarchy-editor')
  for (const node of [hierarchy, layerInfo]) sidebar.appendChild(node)
  const projectPanel = new FakeElement('tab-world', ['sidebar-panel'])
  projectPanel.appendChild(new FakeElement('world-panel-content'))
  const layersPanel = new FakeElement('layers-panel-content')
  const sceneLayers = new FakeElement('scene-layers', ['layer-tool'], 'details')
  layersPanel.appendChild(sceneLayers)
  layersPanel.appendChild(new FakeElement('floor-plan-tools'))
  const quality = new FakeElement('quality-section')
  let change = (_event: { matches: boolean }): void => {}
  const phone = { matches: true, addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => { change = listener } }
  const host = new FakeElement('details-panel-host')
  arrangeDrawerPanels(
    fakeDocument([host, layerInfo, layersPanel, quality, sidebar, hierarchy, projectPanel]) as unknown as Document,
    { matchMedia: () => phone as unknown as MediaQueryList },
  )
  assertEquals(layersPanel.children.map((child) => child.id), ['quality-section', 'scene-layers', 'floor-plan-tools'])
  assertEquals(projectPanel.children.map((child) => child.id), ['project-hierarchy-editor', 'world-panel-content'])
  assertEquals(layerInfo.children.length, 0)
  change({ matches: false })
  assertEquals(layerInfo.children.map((child) => child.id), ['quality-section', 'scene-layers'])
  assertEquals(sidebar.children.map((child) => child.id), ['project-hierarchy-editor', 'sidebar-layer-info'])
  change({ matches: true })
  assertEquals(layersPanel.children.map((child) => child.id), ['quality-section', 'scene-layers', 'floor-plan-tools'])
  assertEquals(projectPanel.children.map((child) => child.id), ['project-hierarchy-editor', 'world-panel-content'])
})

test('FN-064: each drawer collapses and reopens, keeping aria-expanded and its chevron in step, then resizes', async () => {
  const { wireDrawerCollapse, DRAWER_TRANSITION_MS } = await import('../../../src/viewer/editor-layout.ts')
  const sidebar = new FakeElement('sidebar')
  const collapse = new FakeElement('sidebar-collapse-btn')
  const reopen = new FakeElement('sidebar-reopen-tab')
  const details = new FakeElement('details-drawer')
  const detailsCollapse = new FakeElement('details-collapse-btn')
  const detailsReopen = new FakeElement('details-reopen-tab')
  const timers: number[] = []
  const events: string[] = []
  const win = {
    setTimeout: ((handler: () => void, ms: number) => { timers.push(ms); handler(); return 0 }) as unknown as Window['setTimeout'],
    dispatchEvent: (event: Event) => { events.push(event.type); return true },
  }
  wireDrawerCollapse(fakeDocument([sidebar, collapse, reopen, details, detailsCollapse, detailsReopen]) as unknown as Document, win)
  collapse.click()
  assert(sidebar.classList.contains('collapsed'))
  assertEquals([collapse.textContent, collapse.getAttribute('aria-expanded'), reopen.getAttribute('aria-expanded')], ['▶', 'false', 'false'])
  reopen.click()
  assert(!sidebar.classList.contains('collapsed'))
  assertEquals([collapse.textContent, collapse.getAttribute('aria-expanded')], ['◀', 'true'])
  detailsCollapse.click()
  assertEquals([details.classList.contains('collapsed'), detailsCollapse.textContent], [true, '◀'])
  assertEquals(timers, [DRAWER_TRANSITION_MS, DRAWER_TRANSITION_MS, DRAWER_TRANSITION_MS])
  assertEquals(events, ['resize', 'resize', 'resize'])
})

test('on a phone both drawers start closed, with the buttons saying so; a wider window keeps them open', async () => {
  const { wireDrawerCollapse, SHEET_LAYOUT_QUERY } = await import('../../../src/viewer/editor-layout.ts')
  for (const phone of [true, false]) {
    const [sidebar, collapse, reopen] = ['sidebar', 'sidebar-collapse-btn', 'sidebar-reopen-tab'].map((id) => new FakeElement(id))
    const [details, detailsCollapse, detailsReopen] = ['details-drawer', 'details-collapse-btn', 'details-reopen-tab'].map((id) => new FakeElement(id))
    const win = {
      setTimeout: ((): number => 0) as unknown as Window['setTimeout'],
      dispatchEvent: () => true,
      matchMedia: ((query: string) => ({ matches: phone && query === SHEET_LAYOUT_QUERY })) as unknown as Window['matchMedia'],
    }
    wireDrawerCollapse(fakeDocument([sidebar!, collapse!, reopen!, details!, detailsCollapse!, detailsReopen!]) as unknown as Document, win)
    assertEquals([sidebar!.classList.contains('collapsed'), details!.classList.contains('collapsed')], [phone, phone])
    if (!phone) continue
    assertEquals([collapse!.textContent, detailsCollapse!.textContent], ['▶', '◀'])
    assertEquals([reopen!.getAttribute('aria-expanded'), detailsReopen!.getAttribute('aria-expanded')], ['false', 'false'])
    detailsReopen!.click()
    assert(!details!.classList.contains('collapsed') && sidebar!.classList.contains('collapsed'), 'one tap opens one sheet')
  }
  const css = (await fs.readFile(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  // The block at that width that holds the viewer's sheet: whole rules only up to it, so it cannot sit past the block.
  const query = SHEET_LAYOUT_QUERY.replace(/[()]/g, '\\$&')
  assert(
    new RegExp(`@media ${query} \\{(?:[^{}]*\\{[^{}]*\\})*?[^{}]*\\.page-viewer #details-drawer \\{`).test(css),
    'the width the sheets begin at is the one the stylesheet uses',
  )
})

/** Both drawers, open, with their buttons. */
function drawers() {
  const elements = ['sidebar', 'sidebar-collapse-btn', 'sidebar-reopen-tab', 'details-drawer', 'details-collapse-btn', 'details-reopen-tab']
    .map((id) => new FakeElement(id))
  const [sidebar, , reopen, details, , detailsReopen] = elements
  const shut = () => [sidebar!.classList.contains('collapsed'), details!.classList.contains('collapsed')]
  return { doc: fakeDocument(elements) as unknown as Document, reopen: reopen!, detailsReopen: detailsReopen!, shut }
}

test('a screen too short for two drawers starts with both closed, a narrow one with the right drawer closed', async () => {
  const { wireDrawerCollapse, SHORT_LAYOUT_QUERY, NARROW_LAYOUT_QUERY } = await import('../../../src/viewer/editor-layout.ts')
  // A phone held sideways is wider than the sheet layout begins at, and a tablet held upright is tall.
  for (const [matching, closed] of [[SHORT_LAYOUT_QUERY, [true, true]], [NARROW_LAYOUT_QUERY, [false, true]]] as const) {
    const page = drawers()
    wireDrawerCollapse(page.doc, {
      setTimeout: ((): number => 0) as unknown as Window['setTimeout'],
      dispatchEvent: () => true,
      matchMedia: ((query: string) => ({ matches: query === matching })) as unknown as Window['matchMedia'],
    })
    assertEquals(page.shut(), [...closed], matching)
  }
})

test('a panel somebody closed is closed the next time, and neither a sheet nor a short screen\'s panel is remembered', async () => {
  const { wireDrawerCollapse, keptSidebarTab, nameSidebarTab, NARROW_LAYOUT_QUERY, SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY } = await import('../../../src/viewer/editor-layout.ts')
  const kept = new Map<string, string>()
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } as unknown as Storage
  const open = (matching: string | null) => {
    const page = drawers()
    wireDrawerCollapse(page.doc, {
      setTimeout: ((): number => 0) as unknown as Window['setTimeout'],
      dispatchEvent: () => true,
      matchMedia: ((query: string) => ({ matches: query === matching })) as unknown as Window['matchMedia'],
      localStorage: storage,
    })
    return page
  }
  // A narrow window's right panel starts closed. Opened there, it is open the next time.
  open(NARROW_LAYOUT_QUERY).detailsReopen.click()
  assertEquals(open(NARROW_LAYOUT_QUERY).shut(), [false, false])
  for (const layout of [SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY]) open(layout).reopen.click()
  assertEquals(JSON.parse([...kept.values()][0]!), { drawers: { 'details-drawer': 'open' } })
  for (const layout of [SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY]) assertEquals(open(layout).shut(), [true, true], layout)

  const reopen = new FakeElement('sidebar-reopen-tab')
  reopen.appendChild(new FakeElement('word', [], 'span'))
  nameSidebarTab('things', 'Things', fakeDocument([reopen]) as unknown as Document, { localStorage: storage })
  assertEquals([reopen.children[0]!.textContent, reopen.getAttribute('aria-label')], ['Things', 'Show things'])
  assertEquals(keptSidebarTab({ localStorage: storage }), 'things')
  // A browser that keeps nothing, or a value from elsewhere, opens the editor as it always did.
  kept.set([...kept.keys()][0]!, 'not json')
  assertEquals([open(null).shut(), keptSidebarTab({ localStorage: storage })], [[false, false], null])
  assertEquals(keptSidebarTab({}), null)
})

test('a window that becomes as narrow as a phone shuts both drawers, so one sheet does not lie over the other', async () => {
  const { wireDrawerCollapse, SHEET_LAYOUT_QUERY } = await import('../../../src/viewer/editor-layout.ts')
  let change = (_event: { matches: boolean }): void => {}
  const sheets = { matches: false, addEventListener: (_type: string, listener: typeof change) => { change = listener } }
  const page = drawers()
  wireDrawerCollapse(page.doc, {
    setTimeout: ((): number => 0) as unknown as Window['setTimeout'],
    dispatchEvent: () => true,
    matchMedia: ((query: string) => (query === SHEET_LAYOUT_QUERY ? sheets : { matches: false })) as unknown as Window['matchMedia'],
  })
  assertEquals(page.shut(), [false, false])
  change({ matches: true })
  assertEquals(page.shut(), [true, true])
  assertEquals([page.reopen.getAttribute('aria-expanded'), page.detailsReopen.getAttribute('aria-expanded')], ['false', 'false'])
})

test('FN-064: viewer.html has no inline script left, and viewer.ts arranges the layout before anything else', async () => {
  const html = await fs.readFile(new URL('../../../viewer.html', import.meta.url), 'utf8')
  assertEquals([...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]), ['<script type="module" src="/src/viewer/viewer.ts">'])
  const source = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const body = source.slice(source.lastIndexOf('\nimport '))
  assert(body.indexOf('arrangeEditorLayout()') < body.indexOf('registerPWA()'), 'the layout runs first')
})

test('FN-019: in the desktop app the scanner entry says what a computer can do there', async () => {
  const title = new FakeElement('t', [], 'span')
  const detail = new FakeElement('d', [], 'small')
  title.textContent = 'Scan a Place'
  const link = new FakeElement('scan-place-link')
  link.appendChild(title)
  link.appendChild(detail)
  relabelScanEntryForDesktop(fakeDocument([link]) as never)
  assertEquals(title.textContent, DESKTOP_SCAN_ENTRY.title)
  assertEquals(detail.textContent, DESKTOP_SCAN_ENTRY.detail)
  // A page without the entry is left alone.
  relabelScanEntryForDesktop(fakeDocument([]) as never)
  const html = await fs.readFile(new URL('../../../viewer.html', import.meta.url), 'utf8')
  assert(html.includes('<a href="/" id="scan-place-link"'), 'the entry has the id the desktop app finds it by')
  const menu = await fs.readFile(new URL('../../../src/viewer/shell-menu.ts', import.meta.url), 'utf8')
  assert(/if \(isDesktopShell\(\)\) relabelScanEntryForDesktop\(doc\)/.test(menu), 'only the desktop app relabels it')
})
