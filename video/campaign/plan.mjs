// Editorial checks work in a clean Scan checkout, without any private inputs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export const edits = JSON.parse(readFileSync(new URL('edits.json', import.meta.url)))
export const formats = ['landscape', 'portrait']
export const destination = 'ci.computer/scan'
export const disclosure = 'SAMPLE SCENE'
export const voices = 'bf_lily=0.55,bf_alice=0.30,bf_emma=0.15'
const scenes = {
  move: 'studio-camera',
  ask: 'studio-ask',
  evidence: 'studio-evidence',
  confirm: 'studio-find',
  stars: 'window-camera',
  search: 'window-open',
  choose: 'window-picker',
  match: 'window-find',
  scope: 'studio-camera',
  place: 'access',
  expiry: 'clients',
  agents: 'clients',
  end: 'brand-mark',
}
export const plates = [...new Set(Object.values(scenes))]

export function validate(cuts) {
  assert.deepEqual(
    cuts.map((c) => c.id),
    ['desk-list', 'window-seat', 'one-room'],
  )
  for (const { id, title, score, shots } of cuts) {
    assert.ok(title && ['core', 'memory'].includes(score))
    assert.equal(shots.at(-1)[0], 'end')
    assert.equal(shots.at(-1)[1], 'brand-mark')
    assert.equal(shots.at(-1)[2], 'Explore Companion Scan.')
    assert.equal(new Set(shots.map((s) => s[0])).size, shots.length)
    let total = 0
    for (const [key, source, text, frames, read] of shots) {
      assert.match(key, /^[a-z0-9-]+$/)
      assert.ok(Object.hasOwn(scenes, key))
      assert.equal(source, scenes[key])
      assert.ok(Number.isInteger(frames) && frames >= 30)
      assert.equal(text.split('\n').length, key === 'end' ? 1 : 2)
      for (const line of text.split('\n')) assert.ok(line.trim() && line.length <= 24, line)
      assert.doesNotMatch(
        text + ' ' + (read ?? ''),
        /https?:|\bchatgpt\b|download now|available now|released|[<>]/i,
      )
      total += frames
    }
    assert.equal(total, 450, id)
  }
}

validate(edits)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(
    'Campaign timing and copy OK. Three stories, two exports each, 450 frames each. No media rendered.',
  )
}
