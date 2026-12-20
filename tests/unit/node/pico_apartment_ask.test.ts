import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { askScene, summarizeWalk } from '../../../src/agents/scene-client.ts'
import { buttonAt, panelButtons, type PanelState } from '../../../src/ar/xr-panel-layout.ts'
import { readWalk } from '../../../src/ar/xr-walk-hud.ts'
import { evidenceAnswer } from '../../../server/scene_agent/evidence.ts'
import { liveFacts } from '../../../server/scene_agent/scene.ts'

// Toren1BD's mesh groups, in the converter's order. Keep vendor assets local.
// SCAN_PICO_APARTMENT selects the Scan export sidecar, not the .room.json input.
const groups = [
  'Couch', 'Cat', 'Beagle', 'Dining Table', 'Dining Chairs', 'Side Table', 'Media Console',
  'Entryway Table', 'Television', 'Mug', 'Area Rug', 'Doormat', 'Kitchen',
]
function apartment(): { label: string }[] {
  const file = process.env.SCAN_PICO_APARTMENT
  if (!file) return groups.map(label => ({ label }))
  const side = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(side.simulated, true)
  assert.equal(side.simulation.source, 'pico')
  assert.equal(side.simulation.depth, 'simulator-geometry')
  assert.deepEqual(side.detections.map((d: { label: string }) => d.label), groups)
  return side.detections
}

test('PICO moving day · find each group locally, then guide instead of highlighting a missing box', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Camera commands must stay local'))
  const tags = apartment()
  const walkLabels = () => tags.map(d => d.label.toLowerCase())
  const live = summarizeWalk(tags, () => false, true, 0)
  const ask = (question: string) => askScene({ live, walkLabels }, question, [], new AbortController().signal)
  for (const label of walkLabels()) {
    const reply = await ask('Find the ' + label)
    assert.equal(reply.local, true)
    assert.equal(reply.cameraAction, 'find:' + label)
  }
  const missing = await ask('Find the moving box')
  assert.equal(missing.cameraAction, undefined)
  assert.ok(missing.actions?.some(a => a.id === 'guide'))
  assert.equal((await ask('Guide me')).cameraAction, 'guide')
})

test('PICO handoff · count the console, keep a group of chairs and a room out of individual counts', () => {
  const live = summarizeWalk(apartment(), () => false, true, 0)
  assert.equal(live.planes, null)
  assert.equal(live.photos, 0)
  const grouped = live.observations.find(row => row.kind === 'object')
  assert.equal(grouped?.count, 2)
  assert.equal(live.observations.length, 12)
  assert.doesNotMatch(JSON.stringify(live), /kitchen|chair|Toren1BD|worldPos|objectId|simulatorAnchor/i)
  const facts = liveFacts(live, 'inventory')
  const reply = evidenceAnswer(facts, 'How many media consoles are there?')
  assert.equal(reply?.kind, 'media console')
  assert.match(reply!.answer, /1 match/)
  assert.match(evidenceAnswer(facts, 'How many chairs are there?')!.answer, /no .*match.*missed/)
})

test('PICO inventory · reach the last group in preview and keep Finish available on every page', () => {
  const labels = apartment().map(d => d.label)
  const hud = { querySelector: (s: string) => s === '.fp-guide' ? { hidden: true } : null } as unknown as HTMLElement
  const state: PanelState = {
    mode: 'scan', camera: 'no-images', streaming: false, captureBusy: false, sent: 0,
    consent: [], consentAllow: 'Allow', consentDecline: 'Not now', status: 'Tracking', pose: 'eyes',
  }
  const seen: string[] = []
  for (let index = 0; index < 4; index++) {
    const walk = readWalk(hud, 'things', labels, index)
    const buttons = panelButtons({ ...state, walk })
    assert.equal(walk.pageCount, 4)
    assert.ok(buttons.some(b => b.action === 'finish-scan' && b.enabled !== false))
    assert.equal(buttons.find(b => b.action === 'things-next')?.enabled, index < 3)
    for (const b of buttons) {
      assert.equal(buttonAt(b.x + b.w / 2, b.y + b.h / 2, buttons), b)
      if (b.find) seen.push(b.find)
    }
  }
  assert.deepEqual(seen, groups.map(label => label.toLowerCase()))
})
