/**
 * Where each control the editor had before wave 30 is now. tests/fixtures/editor-controls.json is the list, read from the
 * running page at `7fba98d` (2026-12-17) with a scan selected and then a thing. The rows' own buttons are added. Each of
 * its lines is in one of the three parts below, so a ticket of the wave that moves a control says where to. One that takes a control
 * away says what does its work.
 *
 * A line ending in `*` stands for every control that starts that way.
 */
import { expect, type Page } from '@playwright/test'
import { openEditorTab, openPlaceSettings, openScanPanel, openThingPanel, openView, unfold } from './editor-page'

const menu = (id: string) => async (page: Page): Promise<void> => {
  await page.locator(`#${id} > summary`).click()
  await expect(page.locator(`#${id}`)).toHaveJSProperty('open', true)
}

const LIVING_ROOM = { room: 'Living room' }

/** A scan's page, with every fold in it open. */
async function scanPanel(page: Page): Promise<void> {
  await openScanPanel(page, LIVING_ROOM)
  await unfold(page, '#picked-scan')
}

async function thingPanel(page: Page): Promise<void> {
  await openThingPanel(page, 'Sofa', LIVING_ROOM)
  await unfold(page, '#picked-thing')
}

/** Each place to look, reached from the editor as it opens. */
export const SCREENS = {
  'the editor as it opens': async () => {},
  'the place menu': menu('place-menu'),
  View: openView,
  'the map of places': async (page) => { await menu('view-menu')(page); await page.locator('#view-toggle-map').click() },
  Navigate: menu('workspace-menu'),
  Share: menu('share-menu'),
  'Add a room': (page) => page.locator('#btn-add-room').click(),
  Things: (page) => openEditorTab(page, 'things'),
  Photos: (page) => openEditorTab(page, 'photos'),
  Notes: (page) => openEditorTab(page, 'notes'),
  'Scans of a room': (page) => openEditorTab(page, 'scans', LIVING_ROOM),
  'A thing': thingPanel,
  'Moving a thing': async (page) => {
    await thingPanel(page)
    await page.locator('#thing-move').click()
    await unfold(page, '#picked-move')
  },
  'A scan': scanPanel,
  'Lining a scan up': async (page) => {
    await scanPanel(page)
    await page.locator('#scan-line-up').click()
    await unfold(page, '#picked-lineup')
  },
  'A photo': async (page) => {
    await openEditorTab(page, 'photos', LIVING_ROOM)
    await page.locator('.photo-card').first().click()
  },
  'Place settings': async (page) => {
    await openPlaceSettings(page)
    await page.locator('#project-place-type').selectOption('room')
    await page.locator('#georef-height-datum').selectOption('orthometric')
  },
  'Measuring an area': (page) => page.locator('#btn-measure-area').click(),
  Map: (page) => page.locator('#btn-schematic-map').click(),
} satisfies Record<string, (page: Page) => Promise<void>>

export type ScreenName = keyof typeof SCREENS

/** What is on each screen. A pair is a control with another name or another place now: what it was, then what it is. */
export const ON_SCREEN: Record<ScreenName, ReadonlyArray<string | readonly [was: string, now: string]>> = {
  'the editor as it opens': [
    '#toolbar-project', 'summary: View', 'summary: Help', 'summary: Navigate', 'summary: Share',
    ['#sidebar-collapse-btn', '#btn-panel'], ['#sidebar-reopen-tab', '#btn-panel'], '#tab-btn-things', '#tab-btn-photos',
    '#btn-measure', '#btn-measure-area', '#btn-add-object', '#btn-reset-camera', '#btn-schematic-map', '#btn-toggle-*', '#btn-flush-tags',
  ],
  'the place menu': ['#place-menu [data-place]', '#place-menu-settings'],
  View: [
    '#view-show-all', '#view-hide-all', '#view-toggle-*', '#view-filter-objects', '#view-mode-select', '#timeline-*',
    'summary: Scene layers', '#layer-toggle-*', 'summary: Scan layers', 'summary: Previous reference', '#frame-previous-toggle',
    'summary: Placed objects', '#panoptic-objects-toggle', 'summary: External splat', '#splat-url-input', '#btn-load-splat-url', '#splat-file-input',
  ],
  'the map of places': ['#geomap-close'],
  Navigate: ['#editor-help-link'],
  Share: ['#share-*'],
  'Add a room': ['#scan-place-link', '#webxr-link', ['#workspace-menu .copy-link-btn', '#add-room .copy-link-btn']],
  Things: ['#catalogue-search'],
  Photos: ['#photos-filter'],
  Notes: ['#review-comment-*'],
  'Scans of a room': ['#tab-btn-scans', '.scan-item', '.scan-item input[type=checkbox]', ['#btn-room-home', '#home-here button']],
  'A thing': [
    '#details-collapse-btn', ['#inspector-close', '#details-collapse-btn'], ['#edit-obj-rename', '#thing-rename'], ['#edit-rename-btn', '#thing-rename'],
    ['#edit-hide-object', '#thing-remove'], ['#details-delete', '#thing-remove'], ['#btn-move', '#thing-move'],
    ['#edit-notes', '#thing-add-note'], ['#edit-save-notes', '#thing-add-note'],
    '#details-units', '#details-fill-ai', '#details-input-*', '#details-swatch', '#details-save', '#details-discard',
    '#own-field-*', '[data-tag=*', '#edit-clear-tag', 'summary: Spatial authoring', '#sa-numbers', '#sa-reload', '#sa-publish',
  ],
  'Moving a thing': [
    ['#transform-translate', '#move-right'], ['#transform-rotate', '#move-turn'], ['#transform-scale', '#move-size'],
    ['#edit-save-transform', '#move-done'], '#xf-*',
  ],
  'A scan': [
    ['.scan-item [data-scan-action="place"]', '#scan-on-map'], ['.scan-item [data-scan-action="details"]', '#scan-details'], ['.scan-item .scan-delete-btn', '#scan-delete'],
    '[data-workflow=*', '#btn-memory-summary', 'summary: Advanced queue', '#job-type', '#btn-queue-job', '#scan-tagged-glb',
    'summary: LingBot-Map', '#lingbot-map-*', '#live-cloud-download-las', 'summary: Floor plan', '#btn-floor-plan', '#btn-floor-plan-map',
    'summary: SenseNova Vision', '#sensenova-*', '#btn-sensenova-run', 'summary: Splat tools',
    '#btn-splat-*', '#splat-layer-toggle', '#splat-detect-*',
  ],
  'Lining a scan up': [
    '#stitch-x', '#stitch-z', '#stitch-y', '#stitch-yaw', '[data-nudge=*', '#stitch-snap', '#stitch-discard', '#stitch-reset', '#stitch-undo',
    'summary: Fix size', '#stitch-size-*', '[data-tint=*', '#stitch-ghost', '#stitch-tint-*', '#stitch-match',
  ],
  'A photo': [], // It had no controls in a panel of its own.
  'Place settings': [
    ['summary: Place location and heading', 'summary: On the map'], '#georef-*', 'summary: History', '#project-*',
  ],
  'Measuring an area': ['#measure-area-*'],
  Map: ['#schematic-map-*'],
}

/** In the editor, and shown once something more is there than the sample home has: what that is. */
export const NEEDS: Readonly<Record<string, readonly string[]>> = {
  'a phone, with something picked': ['#details-reopen-tab'],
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
  '#tab-btn-world': "Place settings, under the place's name, and the page of a scan",
  '#tab-btn-layers': 'The page of a scan (Make more from this scan, Download and Advanced), and View',
  '#tab-btn-edit': 'The page of a thing, and Line up by hand on the page of a scan',
  '#edit-write-review-note': 'Notes, in the left panel',
}
