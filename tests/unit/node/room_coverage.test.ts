import test from 'node:test'
import assert from 'node:assert/strict'
import type { ScenePlane } from '../../../src/world/types.ts'
import { roomCoverage } from '../../../src/capture/room-coverage.ts'
import { panelButtons, panelLines, panelTextArea, type PanelState } from '../../../src/ar/xr-panel-layout.ts'

function plane(label: string, epoch = 3): ScenePlane {
  return {
    id: label, semanticLabel: label, rawSemanticLabel: label, epoch,
    orientation: ['ceiling', 'floor'].includes(label) ? 'horizontal' : 'vertical',
    areaM2: 1, source: 'webxr', pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    polygon: [[0,0], [1,0], [1,1], [0,1]], outline: [[0,0,0], [1,0,0], [1,0,1], [0,0,1]],
  }
}
const scan = { epoch: 3, tracking: true, trackingOnly: false, photosSent: 2, setupAvailable: false }
const panel: PanelState = {
  mode: 'scan', streaming: false, sent: 0, captureBusy: false, status: 'Tracking', pose: 'pose: the eyes',
  consent: ['Share photos?'], consentAllow: 'Allow', consentDecline: 'Not now',
  scene: { planes: 6, meshes: 1, volumes: 1, roomSetup: 'offered' },
}

test('count only labeled, current-frame planes with a usable polygon and orientation', () => {
  const result = roomCoverage({ ...scan, planes: [
    plane('floor'), plane('wall'), plane('door'), plane('window'), plane('cabinet'), plane('wall', 2),
    { ...plane('ceiling'), orientation: 'vertical' }, { ...plane('ceiling'), areaM2: 0 },
    { ...plane('ceiling'), areaM2: NaN }, { ...plane('ceiling'), outline: [] },
  ] })
  assert.deepEqual(result.counts, { floors: 1, walls: 1, ceilings: 0 })
  assert.equal(result.summary, 'Planes · Floor 1 · Walls 1 · Ceiling 0')
  assert.match(result.next, /Missing ceiling/)
  assert.equal(result.photos, '2 photos sent for 3D.')
})

test('an unknown scene, lost tracking and incomplete scans yield different guidance', () => {
  assert.match(roomCoverage({ ...scan, planes: undefined }).summary, /^Your path so far$/)
  assert.match(roomCoverage({ ...scan, planes: undefined }).next, /can't be counted/)
  assert.match(roomCoverage({ ...scan, planes: [plane('floor')], tracking: false }).summary, /Waiting/)
  assert.match(roomCoverage({ ...scan, planes: [], setupAvailable: true }).next, /Set up room/)
  assert.match(roomCoverage({ ...scan, planes: [plane('ceiling')] }).next, /Missing floor/)
  const planes = [plane('ceiling'), plane('floor')]
  assert.match(roomCoverage({ ...scan, planes }).next, /Missing walls/)
  const full = roomCoverage({ ...scan, planes: [...planes, plane('wall'), plane('door')], photosSent: 1 })
  assert.match(full.next, /1 opening detected.*part of a surface/)
  assert.equal(full.photos, '1 photo sent for 3D.')
})

test('PICO preview shows plane evidence without offering photo actions or counting photo uploads', () => {
  const info = roomCoverage({ ...scan, trackingOnly: true, planes: [plane('floor')] })
  assert.match(info.photos, /Preview only/)
  const state: PanelState = { ...panel, roomPlanes: info.summary, camera: 'no-images' }
  assert.ok(panelLines(state).includes(info.summary))
  assert.ok(panelLines(state).includes('Camera images unavailable'))
  assert.ok(!panelButtons(state).some(b => ['capture', 'toggle-scan'].includes(b.action)))
})

test('room counts fit with two rows of controls and give way to consent and tagging', () => {
  const state: PanelState = {
    ...panel, camera: 'xr-access', roomPlanes: 'Planes · Floor 1 · Walls 4 · Ceiling 1',
    sweepHint: 'Tilt down. Trace the floor edge.', note: 'Placed: chair',
  }
  const lines = panelLines(state)
  assert.ok(lines.includes(state.roomPlanes!))
  assert.ok(lines.includes('XR camera access granted'))
  assert.ok(!lines.some(t => t.includes('REC')))
  const area = panelTextArea(state)
  assert.ok(area.top + (lines.length - 1) * area.lineHeight + area.fontPx <= area.bottom)
  assert.deepEqual(panelLines({ ...state, mode: 'consent' }), state.consent)
  assert.ok(!panelLines({ ...state, mode: 'tag' }).includes(state.roomPlanes!))
})
