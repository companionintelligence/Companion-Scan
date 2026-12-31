/**
 * What the editor does when there is nothing to look around in: no scans, a Place that didn't open, rooms that all
 * failed. The first visit's hint about moving the view waits for a view with something in it. After a Place that
 * didn't open, the Place menu still lists the server's Places. Share makes no links until the Place switched to is
 * read.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as shellMenu from '../../../src/viewer/shell-menu.ts'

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

function failure(status: number | undefined, read: boolean, signInAsked = false, { app = false, server = '' } = {}) {
  const calls: Calls = []
  new Function('calls', 'read', 'status', 'signInAsked', 'isNativeShell', 'apiBase', 'NO_SERVER_COPY', `
    const endHint = (seen = true) => calls.push('endHint ' + seen)
    const showPlaceholder = (text, hint, action) => {
      calls.push('placeholder ' + text, 'hint ' + hint)
      if (action) offer(action.label, action.run)
    }
    const offer = (label, run) => { calls.push('offers ' + label); run() }
    const changeServer = () => calls.push('the server dialog')
    const offerRoomFile = () => calls.push('offers a room file')
    const setText = (id, text) => calls.push('text ' + id + ' ' + text)
    const placeIsRead = () => read
    const homePanel = { refresh: () => calls.push('panel') }
    const findBox = { refresh: () => calls.push('find') }
    const listPlacesAfter = (gen) => calls.push('list ' + gen)
    const offerSignIn = () => {}
    const loadWorldProject = () => calls.push('tries again')
    const roomView = null
    const SIGN_IN_TO_OPEN = 'Sign in to open this Place'
    const SERVER_PROBLEM_COPY = { signIn: 'Sign in' }
    const serverProblemText = () => 'Scan asks you to sign in again.'
    const roomServerName = () => 'Scan'
    const signInToServer = () => {}
    let worldLoadFailed = false
    ${viewerFunction('showWorldLoadFailure')}
    showWorldLoadFailure(status, 7, signInAsked)`)(calls, read, status, signInAsked, () => app, () => server, shellMenu.NO_SERVER_COPY)
  return calls
}

test('an app with no Scan server says that none is set and offers what can help, not Try again', () => {
  // The app's own files answered, so the request has no status.
  const calls = failure(undefined, false, false, { app: true })
  assert.deepEqual(calls.filter((call) => /^(placeholder|hint|offers|the server|tries)/.test(call)), [
    'placeholder No Scan server set', 'hint Places and scans live on one.',
    'offers Set a Scan server', 'the server dialog', 'offers a room file',
  ])
  // One that is set and silent, and a browser on its server's own site, can be tried again.
  for (const page of [{ app: true, server: 'https://scan.test' }, { app: false }]) {
    const silent = failure(undefined, false, false, page)
    assert.ok(silent.includes('placeholder The Scan server did not answer'), silent.join(' | '))
    assert.ok(silent.includes('offers Try again') && silent.includes('tries again'), silent.join(' | '))
  }
})

test('a Place that did not open holds back the hint whether or not one was open before', () => {
  for (const read of [true, false]) {
    for (const status of [404, 500, 401, undefined]) {
      assert.ok(failure(status, read).includes('endHint false'), `${status} ${read}`)
    }
    // A login in front of the server asking for a sign-in says so in the view, which is empty too.
    const asked = failure(401, read, true)
    assert.ok(asked.includes('endHint false'), `sign-in asked ${read}`)
    assert.ok(asked.includes('placeholder Sign in to open this Place'), asked.join(' | '))
  }
})

test('with no Place open after a failure, the menu reads the server\'s Places again and search names no Place', () => {
  const calls = failure(404, false)
  assert.ok(calls.includes('text toolbar-project-name No Place open'))
  assert.ok(calls.includes('list 7'), calls.join(' | '))
  assert.ok(calls.includes('find'))
  assert.ok(!failure(404, true).includes('list 7'), 'a Place still open keeps its menu')
})

const FLAT = { projectId: 'proj-flat', name: 'Test flat' }
const LOFT = { projectId: 'proj-loft', name: 'Test loft' }

async function listed(stale: boolean, answers = true, before: unknown[] = []) {
  const state = { drawn: 0, projectLocations: [] as unknown[], placesListed: false, knownProjects: [] as unknown[] }
  const fetchJson = async () => {
    if (!answers) throw new TypeError('Failed to fetch')
    return [FLAT]
  }
  await new Function('state', 'fetchJson', 'stale', 'before', `
    let worldGen = 3
    let projectLocations = before, placesListed = true, knownProjects = before
    const renderPlaceMenu = () => { state.drawn++; Object.assign(state, { projectLocations, placesListed, knownProjects }) }
    ${viewerFunction('listPlacesAfter', 'async function')}
    const run = listPlacesAfter(3)
    if (stale) worldGen++
    return run`)(state, fetchJson, stale, before)
  return state
}

test('the Places read after a failure fill the menu, unless another load has started since', async () => {
  const now = await listed(false)
  assert.equal(now.drawn, 1)
  assert.equal(now.placesListed, true)
  assert.deepEqual(now.projectLocations, [FLAT])
  assert.deepEqual(now.knownProjects, [FLAT])
  assert.equal((await listed(true)).drawn, 0)
})

test('a server that stops answering during a switch leaves the Places the menu listed', async () => {
  const kept = await listed(false, false, [LOFT])
  assert.equal(kept.drawn, 1)
  assert.deepEqual(kept.projectLocations, [LOFT])
  assert.deepEqual(kept.knownProjects, [LOFT])
  assert.equal(kept.placesListed, true)
  // With none listed before, the menu says they couldn't be listed.
  const none = await listed(false, false)
  assert.deepEqual(none.projectLocations, [])
  assert.equal(none.placesListed, false)
})

function hint(seenBefore: boolean) {
  const calls: Calls = []
  const run = new Function('calls', 'seenBefore', `
    const DESK_ON = true
    const EDITOR_HINT_KEY = 'hint'
    const hintSeen = () => seenBefore
    const markHintSeen = () => calls.push('marked')
    const strips = { hint: (on) => calls.push('strip ' + on) }
    let hinting = DESK_ON && !hintSeen(EDITOR_HINT_KEY)
    let hintWaits = false
    ${viewerFunction('endHint')}
    ${viewerFunction('hintAgain')}
    return { endHint, hintAgain }`)(calls, seenBefore) as { endHint: (seen?: boolean) => void; hintAgain: () => void }
  return { calls, ...run }
}

test('the hint held back by an empty view is said once a scan is drawn. A drag then marks it seen', () => {
  const { calls, endHint, hintAgain } = hint(false)
  endHint(false)
  assert.deepEqual(calls, ['strip false'])
  // A drag of the empty view: the hint wasn't over it, so it isn't seen.
  endHint()
  assert.deepEqual(calls, ['strip false'])
  hintAgain()
  assert.deepEqual(calls, ['strip false', 'strip true'])
  endHint()
  assert.deepEqual(calls, ['strip false', 'strip true', 'marked', 'strip false'])
  // Seen, it doesn't come back.
  hintAgain()
  endHint(false)
  assert.equal(calls.length, 4)
})

test('a hint already seen stays away. A drawn scan says a waiting hint (loadScanIntoWorld)', () => {
  const { calls, endHint, hintAgain } = hint(true)
  endHint(false)
  hintAgain()
  endHint()
  assert.deepEqual(calls, [])
  const load = viewerFunction('loadScanIntoWorld', 'async function')
  assert.match(load, /told = true\s+(\/\/[^\n]*\n\s+)?hintAgain\(\)/)
})

/** The hosts openShareSheet gave the share sheet, with `world` still the Place left (world `flat`). */
function shared(placeRead: string | null, activeProjectId: string | null, switched = false): unknown[] {
  const opened: unknown[] = []
  const source = viewerFunction('openShareSheet').replace("import('../ui/fp/share')", 'loadShare()')
  assert.ok(source.includes('loadShare()'), 'openShareSheet loads ../ui/fp/share')
  new Function('opened', 'placeRead', 'activeProjectId', 'switched', `
    let worldGen = 1
    const world = { shareSlug: 'flat' }
    const location = { href: 'https://scan.test/viewer.html' }
    const apiUrl = (path) => path
    const homePanelHost = { placeName: () => 'Test loft' }
    const roomServerName = () => 'Scan'
    const canEdit = () => true
    const accessToken = ''
    const withAccessToken = (path) => path
    const say = () => {}
    const cantReach = () => ''
    const noQueueHeaders = () => ({})
    const signInHere = () => {}
    const document = {}
    const loadShare = () => ({
      then: (run) => { if (switched) worldGen++; run({ openShare: (doc, host) => opened.push(host) }); return { catch: () => {} } },
    })
    ${source}
    openShareSheet({ scanId: null })`)(opened, placeRead, activeProjectId, switched)
  return opened
}

test('Share makes no links while the Place switched to is not read. A page that names no Place still shares', () => {
  // Test flat was left for Test loft, whose record hasn't come (or failed): its links would be Test flat's.
  assert.equal(shared(null, 'proj-loft').length, 0)
  assert.equal(shared('proj-loft', 'proj-loft').length, 1)
  assert.equal(shared('proj-loft', 'proj-loft', true).length, 0, 'Place changed during import')
  // viewer.html?world=default reads its world with no Place, so placeRead stays null.
  assert.equal(shared(null, null).length, 1)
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
