/** Prefix conversations with a user story, then check count, Find and evidence limits.
 * The disposable model exercises the server tool dispatcher. It never grades prose. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { summarizeMaskFrame, summarizeWalk } from '../src/agents/scene-client.ts'
import { briefKind } from '../src/shared/scene-tasks.ts'
import { startSceneFixture } from '../tests/unit/server/scene_agent_fixture.ts'

const root = process.argv[2]
if (!root) throw new Error('Expected a scored rehearsal folder')
const { scenes, totals } = JSON.parse(readFileSync(join(root, 'field.json')))
const fx = await startSceneFixture()
const checks = []
const errors = []

async function ask(id, source, view, live, question, history = []) {
  const response = await fx.server.post('/capture/ask', { live, question, history }, { bearer: fx.bearer })
  assert.equal(response.status, 200, id + ' ' + question)
  const { mode, answer, actions, toolsUsed } = response.json()
  assert(answer?.trim(), id)
  if (mode === 'tools') assert.deepEqual(toolsUsed, ['scene_inventory'], id)
  const finds = actions.map(a => a.id).filter(a => a.startsWith('find:')).map(a => a.slice(5))
  for (const label of finds) assert(live.observations.some(r => r.kind === label), id + ' stale Find')
  const turn = { id, source, view, question, answer, mode, finds }
  checks.push(turn)
  return turn
}

function review(turn, ok) {
  turn.ok = ok
  if (!ok) errors.push(turn)
}

try {
  for (const [id, scene] of Object.entries(scenes)) {
    const kind = scene.focus[0]
    assert.equal(briefKind(kind), kind, id)
    for (const source of scene.views[0].focus ? ['points', 'focus'] : ['points']) {
      // Marked rays and raw predictions are both provisional. Neither grants
      // metric coverage, stable instance IDs, or knowledge about past visits.
      const walks = scene.views.map(v => source === 'points'
        ? summarizeWalk(v.points, () => true, false, 1)
        : summarizeMaskFrame(v.focus.instances))
      const first = await ask(id, source, 0, walks[0], scene.question)
      review(first, ['evidence', 'tools'].includes(first.mode))
      const history = []
      for (const [index, live] of walks.entries()) {
        const question = index ? 'How many of those are there now?' : 'How many ' + kind + ' sightings did you see?'
        const turn = await ask(id, source, index, live, question, history)
        // Use the raw fixture as the oracle, independent of what Ask received.
        const view = scene.views[index]
        const n = source === 'points' ? view.points.filter(p => p.label === kind).length :
          view.focus.instances.filter(m => m.label === kind && Array.isArray(m.review) && !m.review.length).length
        assert.equal(live.observations.find(r => r.kind === kind)?.count ?? 0, n, id)
        const expected = n ? 'I found ' + n + ' match' : 'no “' + kind + '” match'
        review(turn, turn.mode === 'evidence' && turn.answer.includes(expected) &&
          (!n || turn.answer.includes(n + (n === 1 ? ' needs review' : ' need review'))) &&
          turn.finds.length === (n ? 1 : 0) && (!n || turn.finds[0] === kind))
        if (!index) history.push({ role: 'user', content: question }, { role: 'assistant', content: turn.answer })
      }
      const question = source === 'points' ? 'How many meters apart are these objects?' : 'What did you miss?'
      const last = await ask(id, source, 4, walks[4], question, history)
      review(last, last.mode === 'evidence' && (source === 'points' ? /distance/i : /tracking/i).test(last.answer))
    }
  }
} finally { await fx.stop() }
writeFileSync(join(root, 'turns.json'), JSON.stringify(checks, null, 2))
if (process.argv.includes('--include-masks')) {
  // Only the private, local HTML receives image data. Neither the Ask server
  // nor the JSON and CSV summaries receive even a binary silhouette.
  for (const [id, scene] of Object.entries(scenes)) {
    if (!scene.views[0].focus) continue
    assert.match(id, /^[a-z0-9_]+$/)
    for (const mode of ['wide', 'focus']) {
      const { frames } = JSON.parse(readFileSync(join(root, id, mode + '.json')))
      for (const [i, v] of scene.views.entries()) {
        assert.equal(frames[i].sha256, v.sha256)
        assert.equal(frames[i].instances.length, v[mode].instances.length)
        v[mode].instances.forEach((item, n) => {
          const { label, detectorScore, bboxPx, review, maskPng } = frames[i].instances[n]
          assert.deepEqual(item, { label, detectorScore, bboxPx, review })
          item.maskPng = maskPng
        })
      }
    }
  }
}
const template = readFileSync(new URL('./field-review.html', import.meta.url), 'utf8')
const data = JSON.stringify({ scenes, totals, checks }).replaceAll('<', '\\u003c')
writeFileSync(join(root, 'index.html'), template.replace('/* RESULTS */', () => data))
console.log(JSON.stringify({ scenes: Object.keys(scenes).length, turns: checks.length, failed: errors.length,
  scripted: checks.filter(t => t.mode === 'tools').length, evidence: checks.filter(t => t.mode === 'evidence').length }))
if (errors.length) {
  for (const error of errors.slice(0, 5)) console.error(error)
  process.exitCode = 1
}
