/**
 * Where each control the editor had before wave 30 is now. tests/fixtures/editor-controls.json is the list, read from the
 * running page at `7fba98d` (2026-12-17) with a scan selected and then a thing. The rows' own buttons are added. Each of
 * its lines is in one of the three parts below, so a ticket of the wave that moves a control says where to. One that takes a control
 * away says what does its work.
 *
 * A line ending in `*` stands for every control that starts that way.
 */
import { expect, type Page } from '@playwright/test'
import { openEditorTab, openPlaceSettings, openScanPanel, openShow, openThingPanel, unfold } from './editor-page'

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
  Show: async (page) => {
    await openShow(page)
    await page.locator('#show-scans').selectOption('ticked')
    // The colour is the dots' own, so it is there with them.
    await page.locator('[data-look="dots"]').click()
  },
  'the map of places': async (page) => {
    await menu('place-menu')(page)
    await page.locator('#place-menu-map').click()
  },
  Help: menu('help-menu'),
  Share: (page) => page.locator('#btn-share').click(),
  'an answer to Find a thing': async (page) => {
    await page.locator('#find-thing').fill('Sofa')
    await expect(page.locator('#find-results [role="option"]').first()).toBeVisible()
  },
  // Add a room asks for the new room's name. The ways to scan one are under a room's Scan, here the room with no scan.
  'Add a room': async (page) => {
    await openEditorTab(page, 'rooms')
    await page.locator('#rooms-list .ed-row', { hasText: 'Kids room' }).getByRole('button', { name: /^Scan/ }).click()
  },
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
  'Measuring an area': async (page) => {
    await page.locator('#btn-measure').click()
    await page.locator('#measure-area').click()
  },
} satisfies Record<string, (page: Page) => Promise<void>>

export type ScreenName = keyof typeof SCREENS

/** What is on each screen. A pair is a control with another name or another place now: what it was, then what it is. */
export const ON_SCREEN: Record<ScreenName, ReadonlyArray<string | readonly [was: string, now: string]>> = {
  'the editor as it opens': [
    '#toolbar-project', ['summary: View', '#show-menu > summary'], 'summary: Help', ['summary: Navigate', '#account-menu > summary'],
    ['summary: Share', '#btn-share'], ['#view-filter-objects', '#find-thing'], ['#catalogue-search', '#find-thing'],
    ['#sidebar-collapse-btn', '#btn-panel'], ['#sidebar-reopen-tab', '#btn-panel'], '#tab-btn-things', '#tab-btn-photos',
    '#btn-measure', '#btn-add-object', '#btn-reset-camera', ['#btn-schematic-map', '#btn-plan'], ['#schematic-map-add', '#btn-add-object'], ['#schematic-map-fit', '#btn-reset-camera'],
  ],
  'the place menu': ['#place-menu [data-place]', '#place-menu-settings', ['#view-toggle-map', '#place-menu-map']],
  Show: [
    ['#view-toggle-points', '[data-look="dots"]'], ['#layer-toggle-points', '[data-look="dots"]'], ['#btn-toggle-cloud', '[data-look="dots"]'],
    ['#view-toggle-mesh', '[data-look="model"]'], ['#layer-toggle-mesh', '[data-show="mesh"]'],
    ['#view-toggle-path', '[data-show="path"]'], ['#layer-toggle-cameraPath', '[data-show="path"]'],
    ['#view-toggle-frustums', '[data-show="photos"]'], ['#layer-toggle-cameraFrustums', '[data-show="photos"]'], ['#layer-toggle-rgbFrames', '[data-show="photos"]'],
    ['#view-toggle-detections', '[data-show="shapes"]'], ['#layer-toggle-detections', '[data-show="shapes"]'], ['#btn-toggle-bounds', '[data-show="shapes"]'],
    ['#view-toggle-floor', '[data-show="floor"]'], ['#layer-toggle-floor', '[data-show="floor"]'],
    ['#view-toggle-labels', '[data-show="things"]'], ['#layer-toggle-labels', '[data-show="things"]'], ['#btn-toggle-labels', '[data-show="names"]'],
    ['#view-toggle-grid', '[data-show="floor"]'], ['#view-toggle-map-plane', '[data-show="streetMap"]'],
    ['#view-toggle-anchors', '[data-show="marks"]'], ['#layer-toggle-anchor', '[data-show="marks"]'],
    ['#view-mode-select', '#show-colour'], ['#timeline-start', '#show-scans'], ['#timeline-end', '#show-scans'],
    ['summary: Scene layers', 'summary: More layers'], ['.scan-item input[type=checkbox]', '#show-ticks input'], 'summary: Scan layers', 'summary: Previous reference', '#frame-previous-toggle',
    'summary: Placed objects', '#panoptic-objects-toggle', 'summary: External splat', '#splat-url-input', '#btn-load-splat-url', '#splat-file-input',
  ],
  'the map of places': ['#geomap-close'],
  Help: ['#editor-help-link'],
  Share: [
    ['#share-entry-view', '#desk-sheets [role="radio"]'], ['#share-entry-comment', '#desk-sheets [role="radio"]'], ['#share-entry-edit', '#desk-sheets [role="radio"]'],
    ['#share-entry-device', '#desk-sheets .fp-btn-pair button:last-child'], ['#share-agents', '#share-ask'],
  ],
  'an answer to Find a thing': [],
  'Add a room': ['#scan-place-link', '#webxr-link', ['#workspace-menu .copy-link-btn', '#add-room .scanner-share .ed-btn.is-line']],
  Things: [],
  Photos: ['#photos-filter'],
  Notes: ['#review-comment-*'],
  'Scans of a room': ['#tab-btn-scans', '.scan-item', ['#btn-room-home', '#home-here button']],
  'A thing': [
    '#details-collapse-btn', ['#inspector-close', '#details-collapse-btn'], ['#edit-obj-rename', '#thing-rename'], ['#edit-rename-btn', '#thing-rename'],
    ['#edit-hide-object', '#thing-remove'], ['#details-delete', '#thing-remove'], ['#btn-move', '#thing-move'],
    ['#edit-notes', '#thing-add-note'],
    '#details-units', '#details-fill-ai', '#details-input-*', '#details-swatch',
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
    ['summary: Place location and heading', 'summary: On the map'], '#georef-*', 'summary: History', '#project-place-type', '#project-place-name', '#project-floor-name', '#project-building-name',
  ],
  'Measuring an area': [['#btn-measure-area', '#measure-area']],
}

/** In the editor, and shown once something more is there than the sample home has: what that is. */
export const NEEDS: Readonly<Record<string, ReadonlyArray<string | readonly [was: string, now: string]>>> = {
  'a phone, with something picked': ['#details-reopen-tab'],
  'a build with live rooms': ['#btn-livefeed'],
  'a build with the place composer': ['#tab-btn-places'],
  'the scene the server keeps for the place, with an object of it chosen': [
    '#sa-object', '#sa-focus', 'summary: Source observations', '#sa-name', '#sa-identity', '#sa-confirm', '#sa-request', '#sa-preview', '#sa-save',
    'summary: State & history', '#sa-key', '#sa-value', '#sa-source', '#sa-state [type=submit]', 'summary: Parts & relationships', '#sa-relation', '#sa-to', '#sa-proof',
    '#sa-link [type=submit]', '#sa-discard', 'summary: View overlays in AR', '#sa-vps', '#sa-first', '#sa-second', '#sa-ar',
  ],
  "a headset's tagged photos": ['[data-frame=*'],
  'the corners of an area': [['#measure-area-close', '#measure-close'], ['#measure-area-undo', '#measure-undo'], ['#measure-area-clear', '#measure-clear']],
  'a job with choices of its own': ['#mask-*', '#grounded-sam2-prompt', '#object-mesh-*'],
  'a scan with LiDAR points or a splat': ['#scan-layers-*'],
  'a scan with a 4D person in it, for its switch in Show': [['#layer-toggle-splat4d', '[data-show="person"]']],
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
  '#view-show-all': 'Show, whose switches are few enough to see at once',
  '#view-hide-all': 'Show, whose switches are few enough to see at once',
  '#btn-flush-tags': 'a change saves itself and Not saved, Try again in the top bar sends one that didn\'t get there',
  '#edit-save-notes': 'the note saves itself when it is left, Done closes it',
  '#details-save': 'each of a thing\'s details saves itself when it is left',
  '#details-discard': 'Undo',
  '#project-hierarchy-save': 'each of the place\'s fields saves itself when it is left',
  '#schematic-map-scope': 'Scans, in Show',
  '#schematic-map-zoom-in': 'The wheel or two fingers, on Plan as in 3D',
  '#schematic-map-zoom-out': 'The wheel or two fingers, on Plan as in 3D',
  '#schematic-map-close': 'Plan again, or Esc',
  '#catalogue-label-filter': 'Find a thing, which looks in the names',
  '#catalogue-scan-filter': 'Things in a room, and the groups in the whole place',
  '#tab-btn-world': "Place settings, under the place's name and the page of a scan",
  '#tab-btn-layers': 'The page of a scan (Make more from this scan, Download and Advanced) and View',
  '#tab-btn-edit': 'The page of a thing and Line up by hand on the page of a scan',
  '#edit-write-review-note': 'Notes, in the left panel',
}
