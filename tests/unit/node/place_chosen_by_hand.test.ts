/**
 * The first run's Start keeps a Place for its walk only when the person picked it in Your places or made it there
 * (K-766, Companion-Scan#964). The kept choice says so with `chosen: true`. One Home opened by itself, or a choice a
 * build before this one kept, has no such mark, so that walk still goes on without a place and its save makes Home.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/place_chosen_by_hand.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { placeChosenByHand } from '../../../src/project/place-list.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

test('a kept choice names the person\'s place only with its mark', () => {
  assert.equal(placeChosenByHand('{"projectId":"flat-1","chosen":true}'), 'flat-1')
  assert.equal(placeChosenByHand('{"projectId":"flat-1"}'), null, 'opened by Home, or kept by an older build')
  assert.equal(placeChosenByHand('{"projectId":null}'), null, 'the first run\'s Start, or no place')
  assert.equal(placeChosenByHand('{"projectId":null,"chosen":true}'), null)
  assert.equal(placeChosenByHand('{"projectId":"flat-1","chosen":"yes"}'), null)
  assert.equal(placeChosenByHand(null), null)
  assert.equal(placeChosenByHand('not json'), null)
})

test('source shape: Your places marks its pick, main keeps the mark and the first walk keeps a marked place', () => {
  const home = read('src/ui/fp/home-screen.ts')
  assert.match(home, /const open = \(place: Project\): void => \{\n\s+options\.select\(place, true\)/, 'a pick in Your places, or a New place, is the person\'s')
  const main = read('src/main.ts')
  assert.match(main, /select: \(project, chosen\) => \{/)
  assert.match(main, /if \(samePlace\) \{\n\s+if \(chosen && project\) rememberPlaceSelection\(project\.projectId, true\)\n\s+return\n\s+\}/, 'picking the place Home already shows marks it')
  assert.match(main, /rememberPlaceSelection\(project\?\.projectId \?\? null, chosen === true\)/)
  assert.match(main, /JSON\.stringify\(chosen && projectId \? \{ projectId, chosen: true \} : \{ projectId \}\)/)
  const first = main.slice(main.indexOf('const chooseFirstDestination = (): void => {'), main.indexOf('/** The phone\'s fix for a new place'))
  assert.match(first, /const chosen = placeChosenByHand\(storedPlaceSelection\(\)\)\n\s+if \(chosen !== null && \(selectedProject \? selectedProject\.projectId === chosen && canEditPlace\(selectedProject\) : !placesRead\)\) return\n\s+sessionStorage\.setItem\(PLACE_SELECTION_SESSION_KEY, JSON\.stringify\(\{ projectId: null \}\)\)/, 'kept before the Start clears the choice, and left for later when no place is read yet')
  // Another server may not have the place, so changing server takes the mark off (the same address again doesn't).
  assert.match(main, /globalThis\.addEventListener\(SCAN_SERVER_CHANGE_EVENT, \(\) => \{\n\s+const server = savedServerAddress\(\)\n\s+if \(server === pickServer\) return\n\s+pickServer = server\n\s+const picked = placeChosenByHand\(storedPlaceSelection\(\)\)\n\s+if \(picked !== null\) rememberPlaceSelection\(picked\)\n/, 'a new server drops the mark')
  assert.match(main, /selectedProject = await resolveInitialProject\(projectStore\)\n\s+placesRead = true\n\s+if \(firstWalkRequested\) chooseFirstDestination\(\)/, 'a Start before the stores open is decided again once the kept place is restored')
})
