import assert from 'node:assert/strict'

export function parseManifest(raw, edits) {
  const manifest = JSON.parse(raw)
  assert.ok(Array.isArray(manifest?.films), 'Expected a film list in qa/manifest.json')
  assert.deepEqual(manifest.films.map((f) => f.id).sort(), edits.map((e) => e.id).sort())
  return manifest
}

// The exporter numbers each cue and rounds the start and end to milliseconds.
function timestamp(ms, ext) {
  const time = new Date(ms).toISOString().slice(11, 23)
  return ext === 'srt' ? time.replace('.', ',') : time
}

export function verifyCaptions({ id, cues }, shots, read) {
  assert.equal(cues.length, shots.length, id)
  let frame = 0
  const timed = shots.map(([stage, count, text], i) => {
    const cue = cues[i]
    const label = id + ' / ' + stage
    assert.equal(cue.text, text, label)
    assert.ok(Number.isFinite(cue.start) && Number.isFinite(cue.end), label)
    const start = Math.round(cue.start * 1000)
    const end = Math.round(cue.end * 1000)
    const first = Math.round(frame * 1000 / 30)
    frame += count
    const last = Math.round(frame * 1000 / 30)
    assert.ok(first <= start && start < end && end <= last, 'Bad cue timing for ' + label)
    return { start, end, text }
  })
  for (const ext of ['vtt', 'srt']) {
    const name = id + '.' + ext
    const blocks = read(name).toString().replaceAll('\r\n', '\n').trimEnd().split('\n\n')
    if (ext === 'vtt') assert.equal(blocks.shift(), 'WEBVTT', name)
    assert.equal(blocks.length, timed.length, name)
    timed.forEach(({ start, end, text }, i) => {
      const range = timestamp(start, ext) + ' --> ' + timestamp(end, ext)
      assert.equal(blocks[i], [i + 1, range, text].join('\n'), name + ' cue ' + (i + 1))
    })
  }
}
