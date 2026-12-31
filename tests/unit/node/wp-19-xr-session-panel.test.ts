/**
 * Wave 19, 0002: the in-session panel's geometry and content (src/ar/xr-panel-layout.ts). Where the card goes, which
 * button a ray finds, and what the card says; the drawing and the page's controls are in tests/mock-webxr-session-panel.spec.ts.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-19-xr-session-panel.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buttonAt,
  GROUP_PAGES,
  NAMED_THINGS,
  PANEL_DISTANCE_M,
  PANEL_DROP_M,
  PANEL_PX,
  panelButtons,
  panelLines,
  panelPlacement,
  panelPointToWorld,
  panelTextArea,
  rayPanelHit,
} from '../../../src/ar/xr-panel-layout.ts'
import type { PanelState } from '../../../src/ar/xr-panel-layout.ts'
import { TAG_MENU, TAG_MENU_LABELS } from '../../../src/shared/thing-categories.ts'
import { readWalk } from '../../../src/ar/xr-walk-hud.ts'

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

const SCAN: PanelState = {
  mode: 'scan',
  streaming: false,
  sent: 0,
  captureBusy: false,
  status: 'Tracking',
  pose: 'pose: the eyes, no camera model set',
  consent: [],
  consentAllow: 'Allow',
  consentDecline: 'Not now',
}

test('the card goes ahead of the viewer, level, a little below the eyes, facing it', () => {
  const ahead = panelPlacement({ position: { x: 1, y: 1.6, z: 2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
  assert.ok(close(ahead.position.x, 1) && close(ahead.position.y, 1.6 - PANEL_DROP_M) && close(ahead.position.z, 2 - PANEL_DISTANCE_M))
  assert.ok(close(ahead.yaw, 0))
  // Looking down at 60°: the card still goes level ahead, not into the floor.
  const pitch = (-60 * Math.PI) / 360
  const down = panelPlacement({ position: { x: 0, y: 1.6, z: 0 }, rotation: { x: Math.sin(pitch), y: 0, z: 0, w: Math.cos(pitch) } })
  assert.ok(close(down.position.z, -PANEL_DISTANCE_M, 1e-6) && close(down.position.y, 1.6 - PANEL_DROP_M))
  // Turned to face +X: the card is at +X, and its normal points back at the viewer (-X).
  const s = Math.SQRT1_2
  const right = panelPlacement({ position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: -s, z: 0, w: s } })
  assert.ok(close(right.position.x, PANEL_DISTANCE_M, 1e-6) && close(right.position.z, 0, 1e-6))
  assert.ok(close(Math.sin(right.yaw), -1, 1e-6))
})

test('a ray from the viewer at a button finds that button; a miss, a parallel ray and the back face find none', () => {
  const placement = panelPlacement({ position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
  const buttons = panelButtons(SCAN)
  for (const button of buttons) {
    const target = panelPointToWorld(button.x + button.w / 2, button.y + button.h / 2, placement)
    const origin = { x: 0.1, y: 1.3, z: 0 }
    const d = { x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z }
    const len = Math.hypot(d.x, d.y, d.z)
    const hit = rayPanelHit(origin, { x: d.x / len, y: d.y / len, z: d.z / len }, placement)
    assert.ok(hit, `a ray at ${button.action} hits the card`)
    assert.equal(buttonAt(hit.u * PANEL_PX.width, hit.v * PANEL_PX.height, buttons)?.action, button.action)
    assert.ok(close(hit.distance, len, 1e-6))
  }
  assert.equal(rayPanelHit({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 1, z: 0 }, placement), null, 'straight up misses')
  assert.equal(rayPanelHit({ x: 0, y: 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, placement), null, 'parallel to the card')
  assert.equal(rayPanelHit({ x: 0, y: 1.4, z: -2 }, { x: 0, y: 0, z: 1 }, placement), null, 'from behind the card')
  assert.equal(rayPanelHit({ x: 0, y: 1.4, z: 0 }, { x: 0, y: 0, z: 1 }, placement), null, 'pointing away')
  // The card's middle, above the buttons, is the card but no button.
  const middle = rayPanelHit({ x: 0, y: placement.position.y, z: 0 }, { x: 0, y: 0, z: -1 }, placement)
  assert.ok(middle && close(middle.u, 0.5) && close(middle.v, 0.5))
  assert.equal(buttonAt(middle.u * PANEL_PX.width, middle.v * PANEL_PX.height, buttons), null)
})

test('the buttons are the scanner\'s controls, and say what a press will do', () => {
  assert.deepEqual(panelButtons(SCAN).map((b) => [b.action, b.label]), [['toggle-scan', 'Start photos'], ['capture', 'Capture'], ['finish-scan', 'Finish & exit']])
  assert.deepEqual(panelButtons({ ...SCAN, streaming: true, captureBusy: true }).map((b) => b.label), ['Stop photos', 'Capturing…', 'Finish & exit'])
  const consent = { ...SCAN, mode: 'consent' as const, consent: ['Send camera frames?', 'While you scan, …'] }
  assert.deepEqual(panelButtons(consent).map((b) => [b.action, b.label]), [['consent-allow', 'Allow'], ['consent-decline', 'Not now']])
  // Side by side, inside the card, not overlapping.
  const [a, b] = panelButtons(SCAN)
  assert.ok(a!.x + a!.w < b!.x && b!.x + b!.w <= PANEL_PX.width && a!.y + a!.h <= PANEL_PX.height)
})

test('the card\'s words: the scan\'s state, the scanner\'s status and what a keyframe\'s pose is; or the whole consent question', () => {
  assert.deepEqual(panelLines(SCAN), ['Photos for 3D off', 'Tracking', 'pose: the eyes, no camera model set'])
  assert.deepEqual(panelLines({ ...SCAN, streaming: true, sent: 1, status: '' }), ['Photos for 3D: 1 sent', 'pose: the eyes, no camera model set'])
  assert.equal(panelLines({ ...SCAN, streaming: true, sent: 12 })[0], 'Photos for 3D: 12 sent')
  const question = ['Send camera frames?', 'While you scan, …', 'Server: scan.example']
  assert.deepEqual(panelLines({ ...SCAN, mode: 'consent', consent: question }), question)
})

// ─── The room, the export and Add tag (the WP-2B headset panel) ────────────

const ROOM: PanelState = {
  ...SCAN,
  scene: { planes: 6, meshes: 1, volumes: 3, roomSetup: 'offered' },
  camera: 'live',
  exportButton: { ready: true, busy: false },
}

/** No two buttons overlap, and each is inside the card. */
function laidOut(buttons: ReturnType<typeof panelButtons>): boolean {
  const inside = buttons.every((b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= PANEL_PX.width && b.y + b.h <= PANEL_PX.height)
  const apart = buttons.every((a, i) => buttons.every((b, j) => i === j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y))
  return inside && apart
}

test('a camera timeout preserves exit and stopping a stream but cannot start new captures', () => {
  const timedOut = { ...ROOM, camera: 'timeout' as const }
  assert.match(panelLines(timedOut).join(' '), /timed out.*restart/i)
  for (const streaming of [false, true]) {
    const buttons = panelButtons({ ...timedOut, streaming })
    assert.ok(laidOut(buttons))
    assert.ok(buttons.some(b => b.action === 'finish-scan'))
    assert.equal(buttons.some(b => b.action === 'capture'), false)
    assert.equal(buttons.some(b => b.action === 'toggle-scan'), streaming)
  }
})

test('local Ask and Things keep one ray target per label and both pages reachable with camera images off', () => {
  const hud = { querySelector: (s: string) => s === '.fp-guide' ? { hidden: true } : null } as unknown as HTMLElement
  const labels = [' Table ', 'TABLE', '', 'sofa', 'stool', 'speaker', 'lamp']
  const state = { ...ROOM, camera: 'no-images' as const }
  const ask = panelButtons({ ...state, walk: readWalk(hud, 'ask', labels, 0) })
  assert.ok(laidOut(ask))
  assert.deepEqual(ask.map(b => b.action), ['back', 'find-0', 'find-1', 'things', 'guide', 'finish-scan'])
  assert.deepEqual(ask.filter(b => b.find).map(b => b.label), ['table × 2', 'sofa'])
  const withRepeats = [...labels, 'Lamp']
  const review = readWalk(hud, 'ask', withRepeats, 1)
  assert.deepEqual(review.labels, ['table', 'lamp'])
  assert.deepEqual(review.labelCounts, [2, 2])
  assert.deepEqual(readWalk(hud, 'things', withRepeats, 1).labels, ['lamp'])
  const single = panelButtons({ ...state, walk: readWalk(hud, 'ask', ['desk'], 0) })
  assert.ok(laidOut(single))
  assert.deepEqual(single.filter(b => b.find).map(b => b.find), ['desk'])
  const empty = panelButtons({ ...state, walk: readWalk(hud, 'ask', [], 0) })
  assert.deepEqual(empty.map(b => b.action), ['back', 'add-tag', 'guide', 'finish-scan'])
  const things = readWalk(hud, 'things', labels, 0)
  assert.equal(things.pageCount, 2)
  assert.deepEqual(things.labels, ['table', 'sofa', 'stool', 'speaker'])
  assert.deepEqual(things.labelCounts, [2, 1, 1, 1])
  const buttons = panelButtons({ ...state, walk: things })
  assert.ok(laidOut(buttons))
  for (const button of buttons) assert.equal(buttonAt(button.x + button.w / 2, button.y + button.h / 2, buttons), button)
  assert.equal(buttons.find(b => b.find === 'table')?.label, 'table × 2')
  const last = readWalk(hud, 'things', labels, 99)
  assert.deepEqual(last.labels, ['lamp'])
  assert.ok(laidOut(panelButtons({ ...state, walk: last })))
  assert.equal(readWalk(hud, 'things', labels.slice(0, 1), 1).pageIndex, 0)
})

test('room guidance fits alongside the recording status and never interrupts consent or tagging', () => {
  const sweepHint = 'Tilt up and follow the ceiling along the walls.'
  const state = { ...ROOM, sweepHint, note: 'Placed: chair' }
  const lines = panelLines(state)
  assert.equal(lines[2], sweepHint)
  assert.ok(lines.includes('Camera: on (REC)'))
  assert.equal(lines.at(-1), state.note)
  const area = panelTextArea(state)
  assert.ok(area.top + (lines.length - 1) * area.lineHeight + area.fontPx <= area.bottom)
  assert.ok(!panelLines({ ...state, mode: 'consent' }).includes(sweepHint))
  assert.ok(!panelLines({ ...state, mode: 'tag' }).includes(sweepHint))
})

test('with a room and an Export button, a second row offers Set up room, Export and Add a thing above the scan row', () => {
  const buttons = panelButtons(ROOM)
  assert.deepEqual(buttons.map((b) => [b.action, b.label]), [
    ['room-setup', 'Set up room'], ['export', 'Export'], ['add-tag', 'Add a thing'],
    ['toggle-scan', 'Start photos'], ['capture', 'Capture'], ['finish-scan', 'Finish & exit'],
  ])
  assert.ok(laidOut(buttons))
  assert.ok(buttons[0]!.y < buttons[3]!.y, 'the extra row is above the scan row')
  // A ray still finds each one.
  const placement = panelPlacement({ position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
  for (const button of buttons) {
    const target = panelPointToWorld(button.x + button.w / 2, button.y + button.h / 2, placement)
    const d = { x: target.x, y: target.y - 1.3, z: target.z }
    const len = Math.hypot(d.x, d.y, d.z)
    const hit = rayPanelHit({ x: 0, y: 1.3, z: 0 }, { x: d.x / len, y: d.y / len, z: d.z / len }, placement)
    assert.equal(hit && buttonAt(hit.u * PANEL_PX.width, hit.v * PANEL_PX.height, buttons)?.action, button.action)
  }
  // Once room setup has been asked for it is not offered again; an Export with nothing to export is there but dim.
  const later = panelButtons({ ...ROOM, scene: { ...ROOM.scene!, roomSetup: 'started' }, exportButton: { ready: false, busy: false } })
  assert.deepEqual(later.map((b) => b.action), ['export', 'add-tag', 'toggle-scan', 'capture', 'finish-scan'])
  assert.equal(later[0]!.enabled, false)
  assert.equal(panelButtons({ ...ROOM, exportButton: { ready: true, busy: true } })[1]!.label, 'Exporting…')
  // Export alone, on a headset session with no room: one extra button.
  assert.deepEqual(panelButtons({ ...SCAN, exportButton: { ready: true, busy: false } }).map((b) => b.action), ['export', 'toggle-scan', 'capture', 'finish-scan'])
})

test('the card says whether the camera records and what the room holds, and the lines fit above the buttons', () => {
  const lines = panelLines(ROOM)
  assert.deepEqual(lines, ['Photos for 3D off', 'Tracking', 'pose: the eyes, no camera model set', 'Camera: on (REC)', 'Room: 6 planes, 1 mesh, 3 objects'])
  assert.equal(panelLines({ ...ROOM, camera: 'off' })[3], 'Camera: off, so nothing can be captured')
  assert.equal(panelLines({ ...ROOM, camera: 'stalled' })[3], 'Camera: stalled, restart the scan')
  assert.equal(panelLines({ ...ROOM, scene: { planes: 1, meshes: 0, volumes: 1, roomSetup: 'started' } })[4], 'Room: 1 plane, 0 meshes, 1 object (room setup started)')
  assert.equal(panelLines({ ...ROOM, note: 'Placed: chair' }).at(-1), 'Placed: chair')
  const area = panelTextArea(ROOM)
  const highest = Math.min(...panelButtons(ROOM).map((b) => b.y))
  assert.ok(area.bottom < highest && area.top < area.bottom)
  // Seven lines of the two-row card fit between the title and the buttons.
  assert.ok(area.top + 6 * area.lineHeight + area.fontPx <= area.bottom, JSON.stringify(area))
  assert.deepEqual(panelTextArea(SCAN), { top: 96, bottom: PANEL_PX.height - 40 - 120 - 12, lineHeight: 36, fontPx: 28 }, 'the one-row card as before')
})

test('tag mode: a grid of the named things, the menu\'s groups behind More, then what a press places', () => {
  const finish = ['finish-scan', 'Finish & exit']
  const things: PanelState = { ...ROOM, mode: 'tag', tag: { grid: 'things', page: 0, group: 'Furniture', label: null, aim: null } }
  const first = panelButtons(things)
  assert.deepEqual(first.map((b) => b.label), ['Chair', 'Table', 'Sofa', 'Bed', 'Lamp', 'TV', 'Shelf', 'Desk', 'Plant', 'Door', 'Window', 'More', 'Done', 'Finish & exit'])
  assert.deepEqual([...NAMED_THINGS].sort(), [...TAG_MENU_LABELS].sort(), 'every label of the one menu is a press away')
  assert.ok(laidOut(first))
  assert.deepEqual(panelLines(things), ['Add a thing'])
  assert.deepEqual(panelLines({ ...things, note: 'Choose a thing first' }), ['Add a thing', 'Choose a thing first'])

  // The groups' pages hold every group once, whole names, with the way back and Finish on each.
  const seen: string[] = []
  for (let page = 0; page < GROUP_PAGES; page++) {
    const groups: PanelState = { ...things, tag: { ...things.tag!, grid: 'groups', page } }
    const buttons = panelButtons(groups)
    assert.ok(laidOut(buttons), `page ${page + 1}`)
    assert.deepEqual(panelLines(groups), ['Add a thing', `${page + 1} of ${GROUP_PAGES}`])
    assert.deepEqual(buttons.filter((b) => !b.action.startsWith('pick-')).map((b) => [b.action, b.label, b.enabled !== false]), [
      ['tag-back', 'Back', true], ['tag-prev', 'Previous', page > 0], ['tag-next', 'Next', page + 1 < GROUP_PAGES], [...finish, true],
    ])
    for (const b of buttons.filter((b) => b.action.startsWith('pick-'))) {
      assert.equal(b.action, `pick-${seen.length}`)
      seen.push(b.label)
    }
  }
  assert.deepEqual(seen, TAG_MENU.map((group) => group.category ?? 'Something else'))

  const placing: PanelState = { ...things, tag: { ...things.tag!, label: 'sofa', aim: 'floor' } }
  assert.deepEqual(panelButtons(placing).map((b) => [b.action, b.label]), [['tag-back', 'Change'], ['tag-done', 'Done'], finish])
  assert.ok(laidOut(panelButtons(placing)))
  assert.deepEqual(panelLines(placing), ['Add a thing', 'Sofa', 'Aiming at: floor', 'Pinch or pull the trigger to place it there'])
  assert.equal(panelLines({ ...placing, tag: { ...placing.tag!, aim: null } })[2], 'Aim at the floor, a wall or a piece of furniture')
  assert.equal(panelLines({ ...placing, tag: { ...placing.tag!, group: 'Food', label: 'other' } })[1], 'Food', 'a thing with no name of its own goes by its group')
  // The consent question wins over everything.
  assert.deepEqual(panelButtons({ ...ROOM, mode: 'consent' }).map((b) => b.action), ['consent-allow', 'consent-decline'])
})

test('a headset preview without images offers only supported room actions', () => {
  const state: PanelState = { ...SCAN, camera: 'no-images', status: 'Capturing…', captureBusy: true }
  assert.deepEqual(panelButtons(state).map(b => b.action), ['finish-scan'])
  assert.deepEqual(panelLines(state), ['Headset preview', 'Camera images unavailable', 'Finish & exit returns to the browser to review your scan.'])
  const room: PanelState = { ...ROOM, camera: 'no-images' }
  assert.ok(panelButtons(room).some(b => b.action === 'add-tag'))
  assert.ok(!panelButtons(room).some(b => b.action === 'toggle-scan' || b.action === 'capture'))
  assert.ok(panelLines(room).some(line => line.startsWith('Room:')))
})

test('The phone walk keeps Finish within reach on every page, with only available actions in More', () => {
  const walk = {
    page: 'walk' as const, timer: '2:17', sending: 'Sending', coach: 'Look slowly from side to side.',
    hint: '', context: 'New room', blocked: false, ready: false, things: 9, labels: [], pageIndex: 0, pageCount: 3,
  }
  const state = { ...ROOM, walk }
  assert.deepEqual(panelButtons(state).map(b => b.action), ['more', 'things', 'finish-scan'])
  for (const page of ['walk', 'things', 'more'] as const) {
    const buttons = panelButtons({ ...state, walk: { ...walk, page } })
    assert.ok(laidOut(buttons))
    assert.equal(buttons.filter(b => b.action === 'finish-scan').length, 1)
    for (const b of buttons) assert.equal(buttonAt(b.x + b.w / 2, b.y + b.h / 2, buttons)?.action, b.action)
  }
  // Lining up two walks is in More, as on the phone.
  const synced = { ...state, syncStatus: 'ready' as const }
  assert.equal(panelButtons(synced).some(b => b.action === 'tag-sync'), false)
  assert.equal(panelButtons({ ...synced, walk: { ...walk, page: 'more' } }).find(b => b.action === 'tag-sync')?.label, 'Sync point')
  const first = panelButtons({ ...state, walk: { ...walk, page: 'things' } })
  assert.equal(first.find(b => b.action === 'things-prev')?.enabled, false)
  assert.equal(first.find(b => b.action === 'things-next')?.enabled, true)
  const last = panelButtons({ ...state, walk: { ...walk, page: 'things', pageIndex: 2 } })
  assert.equal(last.find(b => b.action === 'things-next')?.enabled, false)
  const preview = panelButtons({ ...state, camera: 'no-images', streaming: false, walk: { ...walk, page: 'more' } })
  assert.ok(!preview.some(b => b.action === 'toggle-scan' || b.action === 'capture'))
})
