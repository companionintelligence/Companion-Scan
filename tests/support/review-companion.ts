/** Turn a successful simulation run into an offline, portable review. No external assets. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rehearsals } from './companion-cases.ts'
import assert from 'node:assert/strict'

const folder = 'test-results/companion-sim'
const records = readFileSync(process.argv[2] || join(folder, 'replies.jsonl'), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line))
const dirs = readdirSync(folder).filter(d => d.startsWith('mock-companion-rehearsal-'))
const scenes = rehearsals.map((scene, i) => {
  const replies = [scene.question, scene.follow].map((question, index) => {
    const turn = records.find(r => r.title === scene.title && r.question === question)
    assert(turn?.status === 200 && typeof turn.answer === 'string', 'Missing reply for ' + scene.title)
    assert.deepEqual(turn.tags, index && 'after' in scene ? scene.after : scene.tags, 'Outdated scenario inputs for ' + scene.title)
    return { question, answer: turn.answer, engine: turn.engine, ms: turn.ms, mode: turn.mode, tools: turn.tools }
  })
  const prefix = String(i + 1).padStart(2, '0') + '-'
  const screens = ['scanner-chromium', 'phone-webkit'].map(browser => {
    const dir = dirs.find(d => d.endsWith(browser) && readdirSync(join(folder, d)).some(f => f.startsWith(prefix)))
    assert(dir, 'No screenshot for ' + scene.title + ' on ' + browser)
    return ['', 'evidence-', 'highlight-'].map(kind => {
      const filename = readdirSync(join(folder, dir)).find(f => f.startsWith(kind + prefix) && f.endsWith('.png'))
      assert(filename)
      return 'data:image/png;base64,' + readFileSync(join(folder, dir, filename)).toString('base64')
    })
  })
  return { title: scene.title, review: scene.review, tags: scene.tags,
    after: 'after' in scene ? scene.after : undefined, replies, screens }
})
const doc = readFileSync(new URL('./companion-review.html', import.meta.url), 'utf8')
const json = JSON.stringify(scenes).replaceAll('<', '\\u003c')
writeFileSync(join(folder, 'review.html'), doc.replace('/*SCENES*/', () => json))
console.log('Review the ' + scenes.length + ' rehearsals in ' + folder + '/review.html')
