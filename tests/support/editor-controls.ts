/**
 * Where each control the editor had before wave 30 is now. tests/fixtures/editor-controls.json is the list, read from the
 * running page at `7fba98d` (2026-12-17) with a scan selected and then a thing. The rows' own buttons are added. Each of
 * its lines is in one of the three parts below, so a ticket of the wave that moves a control says where to. One that takes a control
 * away says what does its work.
 *
 * A line ending in `*` stands for every control that starts that way.
 */
import { expect, type Page } from '@playwright/test'
import { openEditorTab } from './editor-page'

/** Opens each folded section under `root`, as a person would one by one. */
const unfold = (page: Page, root: string): Promise<void> =>
  page.locator(root).evaluate((element) => { for (const fold of element.querySelectorAll('details')) fold.open = true })

const menu = (id: string) => async (page: Page): Promise<void> => {
  await page.locator(`#${id} > summary`).click()
  await expect(page.locator(`#${id}`)).toHaveJSProperty('open', true)
}

async function pickScan(page: Page): Promise<void> {
  await openEditorTab(page, 'scans', { room: 'Living room' })
  await page.locator('.scan-item:visible').first().click()
}

async function pickThing(page: Page): Promise<void> {
  await openEditorTab(page, 'things', { room: 'Living room' })
  await page.locator('#things-list .ed-row-main', { hasText: 'Sofa' }).click()
}

const right = (tab: 'world' | 'layers' | 'edit', pick: (page: Page) => Promise<void>) => async (page: Page): Promise<void> => {
  await pick(page)
  await openEditorTab(page, tab)
  await unfold(page, `#tab-${tab}`)
}

/** Each place to look, reached from the editor as it opens. */
export const SCREENS = {
  'the editor as it opens': async () => {},
  'the place menu': menu('place-menu'),
  View: menu('view-menu'),
  'the map of places': async (page) => { await menu('view-menu')(page); await page.locator('#view-toggle-map').click() },
  Navigate: menu('workspace-menu'),
  Share: menu('share-menu'),
  'Add a room': (page) => page.locator('#btn-add-room').click(),
  Things: async (page) => { await openEditorTab(page, 'things'); await unfold(page, '#tab-things') },
  Photos: (page) => openEditorTab(page, 'photos'),
  Notes: (page) => openEditorTab(page, 'notes'),
  'Scans of a room': pickScan,
  Project: async (page) => {
    await right('world', pickScan)(page)
    await page.locator('#project-place-type').selectOption('room')
    await page.locator('#georef-height-datum').selectOption('orthometric')
  },
  Layers: right('layers', pickScan),
  'Edit, with a scan': right('edit', pickScan),
  'Edit, with a thing': right('edit', pickThing),
  'Measuring an area': (page) => page.locator('#btn-measure-area').click(),
  Map: (page) => page.locator('#btn-schematic-map').click(),
} satisfies Record<string, (page: Page) => Promise<void>>

export type ScreenName = keyof typeof SCREENS

/** What is on each screen. A pair is a control with another name or another place now: what it was, then what it is. */
export const ON_SCREEN: Record<ScreenName, ReadonlyArray<string | readonly [was: string, now: string]>> = {
  'the editor as it opens': [
    '#toolbar-project', 'summary: View', 'summary: Help', 'summary: Navigate', 'summary: Share',
    ['#sidebar-collapse-btn', '#btn-panel'], ['#sidebar-reopen-tab', '#btn-panel'], '#tab-btn-things', '#tab-btn-photos', '#details-reopen-tab',
    '#btn-move', '#btn-measure', '#btn-measure-area', '#btn-add-object', '#btn-reset-camera', '#btn-schematic-map', '#btn-toggle-*', '#btn-flush-tags',
  ],
  'the place menu': ['#place-menu [data-place]', '#place-menu-settings'],
  View: ['#view-show-all', '#view-hide-all', '#view-toggle-*', '#view-filter-objects', '#view-mode-select', '#timeline-*'],
  'the map of places': ['#geomap-close'],
  Navigate: ['#editor-help-link'],
  Share: ['#share-*'],
  'Add a room': ['#scan-place-link', '#webxr-link', ['#workspace-menu .copy-link-btn', '#add-room .copy-link-btn']],
  Things: ['#catalogue-search', 'summary: Spatial authoring', '#sa-numbers', '#sa-reload', '#sa-publish'],
  Photos: ['#photos-filter'],
  Notes: ['#review-comment-*'],
  'Scans of a room': ['#tab-btn-scans', '.scan-item*', ['#btn-room-home', '#home-here button'], '#inspector-close'],
  Project: [
    '#tab-btn-world', '#details-collapse-btn', '#project-*', '[data-workflow=*', '#btn-memory-summary', 'summary: Place location and heading', '#georef-*',
    'summary: History', 'summary: Advanced queue', '#job-type', '#btn-queue-job', '#scan-tagged-glb',
  ],
  Layers: [
    '#tab-btn-layers', 'summary: Scene layers', '#layer-toggle-*', 'summary: Scan layers', 'summary: Previous reference', '#frame-previous-toggle',
    'summary: LingBot-Map', '#lingbot-map-*', '#live-cloud-download-las', 'summary: Floor plan', '#btn-floor-plan', '#btn-floor-plan-map',
    'summary: SenseNova Vision', '#sensenova-*', '#btn-sensenova-run', 'summary: Placed objects', '#panoptic-objects-toggle', 'summary: Splat tools',
    '#btn-splat-*', '#splat-layer-toggle', '#splat-detect-*', 'summary: External splat', '#splat-url-input', '#btn-load-splat-url', '#splat-file-input',
  ],
  'Edit, with a scan': [
    '#tab-btn-edit', '#transform-*', '#edit-save-transform', '#stitch-x', '#stitch-z', '#stitch-y', '#stitch-yaw', '[data-nudge=*', '#stitch-snap', '#stitch-discard',
    '#stitch-reset', '#stitch-undo', 'summary: Fix size', '#stitch-size-*', '[data-tint=*', '#stitch-ghost', '#stitch-tint-*', '#stitch-match', '#edit-write-review-note',
  ],
  'Edit, with a thing': [
    '#edit-obj-rename', '#edit-rename-btn', '#details-units', '#details-fill-ai', '#details-input-*', '#details-swatch', '#details-save', '#details-discard', '#details-delete',
    '#own-field-*', '#xf-*', '[data-tag=*', '#edit-clear-tag', '#edit-notes', '#edit-save-notes', '#edit-hide-object',
  ],
  'Measuring an area': ['#measure-area-*'],
  Map: ['#schematic-map-*'],
}

/** In the editor, and shown once something more is there than the sample home has: what that is. */
export const NEEDS: Readonly<Record<string, readonly string[]>> = {
  'a build with live rooms': ['#btn-livefeed'],
  'a build with the place composer': ['#tab-btn-places'],
  'the scene the server keeps for the place, with an object of it chosen': [
    '#sa-object', '#sa-focus', 'summary: Source observations', '#sa-name', '#sa-identity', '#sa-confirm', '#sa-request', '#sa-preview', '#sa-save',
    'summary: State & history', '#sa-key', '#sa-value', '#sa-source', '#sa-state [type=submit]', 'summary: Parts & relationships', '#sa-relation', '#sa-to', '#sa-proof',
    '#sa-link [type=submit]', '#sa-discard', 'summary: View overlays in AR', '#sa-vps', '#sa-first', '#sa-second', '#sa-ar',
  ],
  "a headset's tagged photos": ['[data-frame=*'],
  'a job with choices of its own': ['#mask-*', '#grounded-sam2-prompt', '#object-mesh-*'],
  'a scan with LiDAR points or a splat': ['#scan-layers-*'],
  'a floor plan': ['#floor-plan-download-*'],
  'the Mac app': ['#btn-mac-splat-*', '#mac-splat-show'],
  'a trained splat': ['#splat-download-*'],
  'an edit to take back': ['#edit-undo-btn'],
  'a detail the person changed': ['[data-revert=*'],
  'a place set on the map': ['summary: Global position · WGS84', '#earth-*', '#apply-earth', '.map-plane-panel *'],
  'a match with the next scan': ['#stitch-proposal-*'],
  'a click on a surface, after Add': ['#add-object-*'],
  'a splat solved on an iPhone': ['#solved-splat-*'],
}

/** Taken away, with what does its work now. */
export const GONE: Readonly<Record<string, string>> = {
  '#catalogue-label-filter': 'Find a thing, which looks in the names',
  '#catalogue-scan-filter': 'Things in a room, and the groups in the whole place',
}
