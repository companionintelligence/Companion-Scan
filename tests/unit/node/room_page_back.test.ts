/**
 * The browser's Back from the editor, opened from a Room page, comes back to that page: the page names its room in the
 * address first (`/?project=<id>&room=<areaId>`), the address the 3D view's own Back already uses.
 *
 * main.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with a stand-in address and history.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const MAIN = read('src/main.ts')

function mainFunction(name: string): string {
  const from = MAIN.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `main.ts declares ${name}`)
  return stripTypeScriptTypes(MAIN.slice(from + 1, MAIN.indexOf('\n}\n', from) + 3))
}

/** main.ts's two address functions on a stand-in address and history that start at `href` with `state`. */
function addressAt(href: string, state: unknown) {
  const page = { href }
  const history = {
    state,
    replaceState(next: unknown, _title: string, url: URL | string) {
      this.state = next
      page.href = String(url)
    },
  }
  const shown: Array<(event: { persisted: boolean }) => void> = []
  const onShow = (type: string, handler: (event: { persisted: boolean }) => void, options?: { once?: boolean }) => {
    assert.equal(type, 'pageshow')
    assert.equal(options?.once, true)
    shown.push(handler)
  }
  const address = new Function('location', 'history', 'addEventListener', `
    ${mainFunction('putRoomInAddress')}
    ${mainFunction('takeRoomFirst')}
    return { putRoomInAddress, takeRoomFirst }`,
  )(page, history, onShow) as { putRoomInAddress(projectId: string, roomId: string): void, takeRoomFirst(): unknown }
  return { page, history, address, shown }
}

test('Back from the cache clears the room and only the project added for this trip to the editor', () => {
  for (const query of ['?mock=xr8', '?mock=xr8&project=flat']) {
    const home = `https://scan.example/${query}#top`
    const { page, history, address, shown } = addressAt(home, { fpDepth: 2 })
    address.putRoomInAddress('flat', 'kitchen')
    // The browser restores the open Room page without running Home's startup code.
    assert.equal(shown.length, 1)
    shown[0]?.({ persisted: true })
    assert.equal(page.href, home)
    assert.deepEqual(history.state, { fpDepth: 2 })
    assert.equal(address.takeRoomFirst(), null, 'a later reload must not reopen the old room')
  }
})

test('a Room page going to the editor leaves its room in the address so Back opens the page again', () => {
  const { page, history, address } = addressAt('https://scan.example/?project=flat', { home: true })
  address.putRoomInAddress('flat', 'kitchen')
  assert.equal(page.href, 'https://scan.example/?project=flat&room=kitchen')
  assert.deepEqual(history.state, { home: true }, 'the entry keeps its own state')
  // Back: Home reads the address again and opens the Kitchen's page.
  assert.deepEqual(address.takeRoomFirst(), { projectId: 'flat', roomId: 'kitchen' })
  assert.equal(page.href, 'https://scan.example/?project=flat', 'a reload then shows Home')
})

test('a project the Room page put in the address comes off with the room, so a place chosen later is the one a reload opens', () => {
  const { page, history, address } = addressAt('https://scan.example/', { fpDepth: 1 })
  address.putRoomInAddress('flat', 'kitchen')
  assert.equal(page.href, 'https://scan.example/?project=flat&room=kitchen')
  assert.deepEqual(history.state, { fpDepth: 1, roomProjectAdded: true })
  assert.deepEqual(address.takeRoomFirst(), { projectId: 'flat', roomId: 'kitchen' })
  assert.equal(page.href, 'https://scan.example/', 'the address is the one Home had')
  assert.deepEqual(history.state, { fpDepth: 1 }, 'the back stack still reads its depth')
})

test('the 3D view\'s Back keeps the project its address names', () => {
  const { page, history, address } = addressAt('https://scan.example/?project=flat&room=kitchen', null)
  assert.deepEqual(address.takeRoomFirst(), { projectId: 'flat', roomId: 'kitchen' })
  assert.equal(page.href, 'https://scan.example/?project=flat')
  assert.equal(history.state, null)
})

test('every way from a Room page to the editor names the room first', () => {
  const screen = read('src/ui/fp/home-screen.ts')
  const handlers = screen.slice(screen.indexOf('const roomHandlers = '), screen.indexOf('const openRoom = '))
  assert.match(handlers, /const toEditor = .*\n *if \(roomId !== null\) options\.roomInAddress\?\.\(place\.projectId, roomId\)\n *options\.openScan\?\.\(place\.projectId, scanId, edit, view\)\n/)
  assert.doesNotMatch(handlers, /options\.openScan\?\.\((?!place\.projectId, scanId, edit, view\))/, 'no handler opens the editor another way')
  for (const handler of ['lookAround', 'lineUp', 'openScan', 'addThing', 'openMade']) {
    assert.match(handlers, new RegExp(`\\n *${handler}: \\([^)]*\\) => toEditor\\(`), handler)
  }
  assert.match(MAIN, /\n *roomInAddress: putRoomInAddress,\n/)
})
