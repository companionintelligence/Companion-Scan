/**
 * What the editor does when there is nothing to look around in: no scans, a Place that didn't open, rooms that all
 * failed. The first visit's hint about moving the view waits for a view with something in it. After a Place that
 * didn't open, the Place menu still lists the server's Places.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string, prefix = 'function'): string {
  const from = VIEWER.indexOf(`\n${prefix} ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

type Calls = string[]

function noScans(canEdit: boolean) {
  const calls: Calls = []
  new Function('calls', 'canEdit', `
    const endHint = (seen = true) => calls.push('endHint ' + seen)
    const showPlaceholder = (text) => calls.push('placeholder ' + text)
    const setText = () => {}
    const roomView = null
    const noScansHint = () => 'Scan a room.'
    const openScanner = () => {}
    ${viewerFunction('showNoScans')}
    showNoScans()`)(calls, () => canEdit)
  return calls
}

test('a place with no scans says so and holds back how to look around, for the next visit', () => {
  for (const canEdit of [true, false]) {
    const calls = noScans(canEdit)
    assert.ok(calls.includes('endHint false'), calls.join(' | '))
    assert.ok(calls.includes('placeholder No scans here yet'))
  }
})

function failure(status: number | undefined, read: boolean) {
  const calls: Calls = []
  new Function('calls', 'read', 'status', `
    const endHint = (seen = true) => calls.push('endHint ' + seen)
    const showPlaceholder = (text) => calls.push('placeholder ' + text)
    const setText = (id, text) => calls.push('text ' + id + ' ' + text)
    const placeIsRead = () => read
    const homePanel = { refresh: () => calls.push('panel') }
    const findBox = { refresh: () => calls.push('find') }
    const listPlacesAfter = (gen) => calls.push('list ' + gen)
    const offerSignIn = () => {}
    const loadWorldProject = () => {}
    const roomView = null
    let worldLoadFailed = false
    ${viewerFunction('showWorldLoadFailure')}
    showWorldLoadFailure(status, 7)`)(calls, read, status)
  return calls
}

test('a Place that did not open holds back the hint whether or not one was open before', () => {
  for (const read of [true, false]) {
    for (const status of [404, 500, 401, undefined]) {
      assert.ok(failure(status, read).includes('endHint false'), `${status} ${read}`)
    }
  }
})

test('with no Place open after a failure, the menu reads the server\'s Places again and search names no Place', () => {
  const calls = failure(404, false)
  assert.ok(calls.includes('text toolbar-project-name No Place open'))
  assert.ok(calls.includes('list 7'), calls.join(' | '))
  assert.ok(calls.includes('find'))
  assert.ok(!failure(404, true).includes('list 7'), 'a Place still open keeps its menu')
})

async function listed(stale: boolean) {
  const state = { drawn: 0, projectLocations: [] as unknown[], placesListed: false, knownProjects: [] as unknown[] }
  const fetchJson = async (path: string) => (path === '/projects' ? [{ projectId: 'proj-flat', name: 'Test flat' }] : [{ projectId: 'proj-flat', name: 'Test flat' }])
  await new Function('state', 'fetchJson', 'stale', `
    let worldGen = 3
    let projectLocations = [], placesListed = false, knownProjects = []
    const renderPlaceMenu = () => { state.drawn++; Object.assign(state, { projectLocations, placesListed, knownProjects }) }
    ${viewerFunction('listPlacesAfter', 'async function')}
    const run = listPlacesAfter(3)
    if (stale) worldGen++
    return run`)(state, fetchJson, stale)
  return state
}

test('the Places read after a failure fill the menu, unless another load has started since', async () => {
  const now = await listed(false)
  assert.equal(now.drawn, 1)
  assert.equal(now.placesListed, true)
  assert.deepEqual(now.projectLocations, [{ projectId: 'proj-flat', name: 'Test flat' }])
  assert.equal((await listed(true)).drawn, 0)
})

test('rooms that all failed to open, or nothing that could be drawn, hold back the hint too', () => {
  const load = VIEWER.slice(VIEWER.indexOf('\nasync function loadWorldProject('), VIEWER.indexOf('\nfunction showPlaceholder('))
  for (const shown of ['showPlaceholder(roomDidntOpen(', "showPlaceholder('Nothing could be drawn'"]) {
    const at = load.indexOf(shown)
    assert.ok(at > 0, shown)
    assert.match(load.slice(at - 120, at), /endHint\(false\)\s*$/, shown)
  }
  // The search's place name is none while no Place is open.
  assert.match(VIEWER, /placeName: \(\) => \(worldLoadFailed && !placeIsRead\(\) \? '' : homePanelHost\.placeName\(\)\)/)
})
