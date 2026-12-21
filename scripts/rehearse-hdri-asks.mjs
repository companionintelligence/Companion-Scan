/** Turn one mask frame at a time into a provisional scanner summary. Send
 * only that summary to the local Scan fixture. Never pool across views. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { summarizeMaskFrame } from '../src/agents/scene-client.ts'
import { startSceneFixture } from '../tests/unit/server/scene_agent_fixture.ts'

const [root, scoreFile] = process.argv.slice(2)
if (!scoreFile) throw new Error('Expected a worker output directory and a verified score report')
const manifest = JSON.parse(readFileSync(new URL('../tests/fixtures/hdri-rehearsals.json', import.meta.url)))
const scores = JSON.parse(readFileSync(scoreFile))
const fx = await startSceneFixture()
const output = []
try {
  for (const [name, fixture] of Object.entries(manifest)) {
    const subject = fixture.focus[0]
    const views = scores.scenes[name].views
    assert.deepEqual(views.map(v => v.case), ['level', 'up', 'down', 'shadow', 'bright'])
    for (const mode of ['wide', 'focus']) {
      const { frames } = JSON.parse(readFileSync(join(root, name, mode + '.json')))
      assert.deepEqual(frames.map(f => f.sha256), views.map(v => v.sha256))
      let history = []
      for (const [i, { instances }] of frames.entries()) {
        const live = summarizeMaskFrame(instances)
        assert.ok(!live.observations.some(item => item.kind === 'object'), 'Review new detector categories in ' + name)
        const count = instances.filter(x => x.label === subject && Array.isArray(x.review) && !x.review.length).length
        const plural = subject + (subject.endsWith('ch') ? 'es' : 's')
        const question = i ? 'How many of those are there now?' : 'How many ' + plural + ' are there?'
        const response = await fx.server.post('/capture/ask', { live, history, question }, { bearer: fx.bearer })
        assert.equal(response.status, 200)
        const { answer, mode: source, actions } = response.json()
        const where = [name, mode, views[i].case, subject].join(' ')
        assert.equal(source, 'evidence', where)
        assert.ok(answer.includes(count ? 'I found ' + count + ' match' : 'no “' + subject + '” match'), where)
        if (count) assert.ok(answer.includes(count + (count === 1 ? ' needs review' : ' need review')), where)
        const finds = actions.map(a => a.id).filter(id => id.startsWith('find:'))
        assert.deepEqual(finds, count ? ['find:' + subject] : [], where)
        // Each alternate view follows the same initial question, independently.
        if (!i) history = [{ role: 'user', content: question }, { role: 'assistant', content: answer }]
        output.push({ name, mode, view: views[i].case, subject, count, question, answer, finds })
      }
    }
  }
  console.log(JSON.stringify(output, null, 2))
} finally { await fx.stop() }
