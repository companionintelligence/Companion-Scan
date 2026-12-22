import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseManifest, verifyCaptions } from './checks.mjs'

const edits = JSON.parse(readFileSync(new URL('edits.json', import.meta.url)))
const dir = process.argv[2]
const read = (name) => readFileSync(join(dir, name))
const manifest = dir === undefined ? undefined : parseManifest(read('qa/manifest.json'), edits)
const totals = { library: 1066, garden: 931, cafe: 776, orbit: 632 }
assert.deepEqual(edits.map((film) => film.id), Object.keys(totals))

for (const { id, scene, title, shots } of edits) {
  const stages = shots.map(([stage]) => stage)
  assert.equal(stages[0], 'open')
  assert.equal(stages.at(-1), 'end')
  const frames = shots.reduce((sum, [, n, text]) => {
    assert.ok(Number.isInteger(n) && n > 0 && text.trim())
    return sum + n
  }, 0)
  assert.equal(frames, totals[id], id)
  if (id === 'library') {
    const order = ['connect', 'list', 'optin', 'answer', 'check']
    assert.deepEqual(stages.filter((x) => order.includes(x)), order)
  }
  if (manifest === undefined) continue

  const film = manifest.films.find((f) => f.id === id)
  assert.equal(film.title, title)
  verifyCaptions(film, shots, read)
  for (const shape of ['landscape', 'portrait']) {
    const v = film.versions[shape]
    assert.equal(v.frames, frames)
    assert.equal(v.fps, '30/1')
    assert.deepEqual(v.size, shape === 'portrait' ? [1080, 1920] : [1920, 1080])
    assert.equal(v.file, id + '-' + shape + '.mp4')
    const bytes = read(v.file)
    assert.equal(bytes.length, v.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), v.sha256)
    assert.ok(Math.abs(v.audio.I + 14) <= 0.5 && v.audio.TP <= -1)
  }
  if (id === 'orbit') continue
  const evidence = manifest.proof[scene]
  assert.equal(evidence.photoOffByDefault, true)
  assert.equal(evidence.searchMatches, 1)
  const replies = manifest.answers.filter((a) => a.scene === scene)
  assert.equal(replies.length, id === 'garden' ? 2 : 1)
  for (const reply of replies) assert.equal(reply.sha256, evidence.sha256)
}
console.log(manifest ? 'Eight exports match the library edit plan.' : 'Four edit plans checked. No exports supplied.')
