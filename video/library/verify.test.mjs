import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseManifest, verifyCaptions } from './checks.mjs'

test('a supplied folder with a null manifest cannot fall back to checking the edit plan', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-video-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'qa'))
  writeFileSync(join(dir, 'qa/manifest.json'), 'null')
  const script = fileURLToPath(new URL('verify.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Expected a film list/)
})

test('require every planned film exactly once, regardless of order', () => {
  const edits = [{ id: 'a' }, { id: 'b' }]
  const valid = { films: [edits[1], edits[0]] }
  assert.deepEqual(parseManifest(JSON.stringify(valid), edits), valid)
  for (const bad of [false, 0, '', {}, { films: [] }, { films: [edits[0], edits[0]] }]) {
    assert.throws(() => parseManifest(JSON.stringify(bad), edits), assert.AssertionError)
  }
})

const shots = [['open', 31, 'One\ntwo'], ['end', 29, 'Three']]
const film = {
  id: 'example',
  cues: [{ start: 0.1, end: 31 / 30, text: 'One\ntwo' }, { start: 31 / 30, end: 2, text: 'Three' }],
}
const vtt = 'WEBVTT\n\n1\n00:00:00.100 --> 00:00:01.033\nOne\ntwo\n\n2\n00:00:01.033 --> 00:00:02.000\nThree\n'
const files = {
  'example.vtt': vtt,
  'example.srt': vtt.slice('WEBVTT\n\n'.length).replaceAll('.', ',').replaceAll('\n', '\r\n'),
}

test('accept rounded shot boundaries, multiline text and CRLF subtitles', () => {
  verifyCaptions(film, shots, (name) => files[name])
})

for (const file of Object.keys(files)) {
  test('reject a one-millisecond shift in ' + file + ' with unchanged text', () => {
    const read = (name) => name === file ? files[name].replace('100 -->', '101 -->') : files[name]
    assert.throws(() => verifyCaptions(film, shots, read), assert.AssertionError)
  })
}

test('reject invalid cue times before comparing subtitle files', () => {
  for (const end of [null, '0.2', 0.1, 1.034, Infinity]) {
    const changed = structuredClone(film)
    changed.cues[0].end = end
    assert.throws(() => verifyCaptions(changed, shots, () => { throw Error('Unexpected read') }), assert.AssertionError)
  }
})
