/**
 * What docs/operations/PRIVACY.md and mobile/README.md say a person can delete and what the microphone is for, against the
 * code that does it: the store answers and the public notice are written from these texts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/privacy_deletes.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'

const root = new URL('../../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n')
const guide = read('docs/operations/PRIVACY.md')
const sources = (readdirSync(new URL('src/', root), { recursive: true }) as string[])
  .filter((name) => name.endsWith('.ts')).map((name) => read(`src/${name.replaceAll('\\', '/')}`))

test('the privacy guide names the button that deletes a scan from the server, and says that none deletes them all', () => {
  assert.equal(ROOM_COPY.deleteScan, 'Delete scan')
  for (const page of ['src/ui/fp/room-page.ts', 'src/viewer/viewer.ts']) {
    assert.ok(read(page).includes('ROOM_COPY.deleteScan'), `${page} has the button`)
    assert.ok(guide.includes(`\`${page}\``), `the guide says that ${page} has it`)
  }
  assert.ok(guide.includes('**Delete scan**'))
  assert.doesNotMatch(guide, /No button in the editor or the scanner/)
  assert.ok(guide.includes('No button sends `DELETE /scans?confirm=delete-all`.'))
  assert.ok(!sources.some((text) => text.includes('confirm=delete-all')))
})

test('the privacy guide and the shell\'s README say that Quick capture records voice notes', () => {
  assert.match(read('src/ui/fp/observation-media.ts'), /getUserMedia\(\{ audio: true, video: false \}\)/)
  assert.match(guide, /^### Quick capture$/m)
  assert.match(guide, /\n- a voice note: at most 45 seconds, recorded with the microphone/)
  const purposes = read('mobile/README.md').split('\n').find((line) => line.startsWith('| iOS purpose strings |')) ?? ''
  assert.match(purposes, /The microphone is for a voice note in Quick capture/)
  assert.doesNotMatch(purposes, /every `getUserMedia` call sets `audio: false`/)
})
