/**
 * A Place's own GeoPose says which north its bearing counts from (G31), as a scan's does. The phone makes the pose from its fix
 * (src/main.ts, `fixToGeoPose`) with `bearingReference` by the sidecar's rule: 'true' only when the fix says so (the iOS shell's
 * Core Location heading), 'magnetic' for any other compass, null with no bearing. The server keeps it on create and on a
 * whole-record PUT, and refuses a north it does not know, as it refuses other malformed fields (server/wp-a-projects.ts,
 * `placeBodyError`).
 *
 * The real server is spawned (./georef_server_support.ts) and sent the body New place sends (src/project/place-list.ts,
 * `createPlace`, given the pose by src/main.ts). src/main.ts cannot be
 * imported (it starts the app), and src/geo/compass-heading.ts is browser code, so `fixToGeoPose` and the `bearingReferenceOf`
 * it calls are read from their sources and run with the types erased.
 */
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { assert, assertEquals } from './assert.ts'
import { placeBodyError, placeFromBody } from '../../../server/wp-a-projects.ts'
import type { GeoPose, Project } from '../../../src/world/types.ts'
import { startServer } from './georef_server_support.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const MAIN = read('src/main.ts')

/** The fields of the phone's fix (`GeoFix`, src/geo/geo-tracker.ts) that `fixToGeoPose` reads. */
interface Fix {
  lat: number
  lng: number
  accuracy: number
  altitudeM: number | null
  bearing: number | null
  bearingReference?: 'true' | 'magnetic' | null
  fixedAt: string
  address: string | null
  displayAddress: string | null
}

/** A top-level function of a source file, from its signature to its closing brace, with `export` dropped. */
function functionSource(source: string, signature: string): string {
  const start = source.indexOf(signature)
  assert(start >= 0, `the source has \`${signature}\``)
  return source.slice(start, source.indexOf('\n}\n', start) + 2).replace(/^export /, '')
}

/** src/main.ts's own `fixToGeoPose`, as the phone runs it, over compass-heading.ts's own `bearingReferenceOf`. */
function phoneFixToGeoPose(): (fix: Fix | null) => GeoPose {
  const source = stripTypeScriptTypes([
    functionSource(read('src/geo/compass-heading.ts'), 'export function bearingReferenceOf('),
    functionSource(MAIN, 'function fixToGeoPose('),
  ].join('\n'))
  return new Function(`${source}\nreturn fixToGeoPose`)() as (fix: Fix | null) => GeoPose
}

// A placeholder place the repo's tests use.
const PAGE_FIX: Fix = {
  lat: 47.6062,
  lng: -122.3321,
  accuracy: 6,
  altitudeM: null,
  bearing: 211,
  bearingReference: 'magnetic',
  fixedAt: '2026-12-06T10:00:00.000Z',
  address: null,
  displayAddress: null,
}
const SHELL_FIX: Fix = { ...PAGE_FIX, bearing: 224.5, bearingReference: 'true' }

/** A fix written before the field: it names no north. */
function olderFix(): Fix {
  const fix = { ...PAGE_FIX }
  delete fix.bearingReference
  return fix
}

/** The body New place POSTs (src/project/place-list.ts, `createPlace`): the fix's pose when the phone has a fix, none without. */
function createBody(fix: Fix | null, name: string): { name: string; placeType: string; placeKind: string; geoPose?: GeoPose } {
  return { name, placeType: 'building', placeKind: 'home', ...(fix ? { geoPose: phoneFixToGeoPose()(fix) } : {}) }
}

const PLACE_LIST = read('src/project/place-list.ts')

const REFUSED = 'geoPose.bearingReference must be "true", "magnetic", or null'

test('New place sends the fix\'s pose with its north: true from the shell, magnetic from the page or a fix that names none, none with no bearing', () => {
  // The pose is the fix's own, with nothing laid over it, so its north goes as the fix gave it. With no fix there is no pose: A08
  // asks for no position. Nor is there one while Settings > Location > Suggest the nearest place is off, as it is at first.
  assert(MAIN.includes('newPlaceFix = () => (locationGranted ? geoTracker.placeFix(readWalkEndedHere()) : geoTracker.snapshot())'))
  assert(MAIN.includes('if (!readSuggestNearest()) return null'))
  assert(MAIN.includes('return fix ? fixToGeoPose(fix) : null'))
  assert(PLACE_LIST.includes('...(geoPose ? { geoPose } : {})'))
  const fixToGeoPose = phoneFixToGeoPose()
  assertEquals([fixToGeoPose(SHELL_FIX).bearing, fixToGeoPose(SHELL_FIX).bearingReference], [224.5, 'true'])
  assertEquals([fixToGeoPose(PAGE_FIX).bearing, fixToGeoPose(PAGE_FIX).bearingReference], [211, 'magnetic'])
  assertEquals(fixToGeoPose(olderFix()).bearingReference, 'magnetic')
  assertEquals(fixToGeoPose({ ...SHELL_FIX, bearing: null }).bearingReference, null, 'no bearing, no north, whatever the fix says')
  assertEquals(fixToGeoPose(null).bearingReference, null)
})

test('the real server: a Place made from the phone\'s fix is stored with the north of its bearing, and a whole-record PUT keeps it', async () => {
  const server = await startServer()
  try {
    const cases: Array<[string, Fix | null, GeoPose['bearingReference'] | undefined]> = [
      ['Shell', SHELL_FIX, 'true'],
      ['Page', PAGE_FIX, 'magnetic'],
      ['Older page', olderFix(), 'magnetic'],
      ['No bearing', { ...PAGE_FIX, bearing: null, bearingReference: null }, null],
      ['No fix', null, undefined],
    ]
    for (const [name, fix, north] of cases) {
      const created = await server.send('POST', '/projects', createBody(fix, name))
      assertEquals(created.status, 201, created.text)
      const place = created.json as Project
      assertEquals(place.geoPose?.bearingReference, north, `${name}: the reply`)
      const stored = (await server.registry()).find((candidate) => candidate.projectId === place.projectId)
      assertEquals([stored?.name, stored?.geoPose?.bearing, stored?.geoPose?.bearingReference], [name, fix ? fix.bearing ?? null : undefined, north], `${name}: the registry on disk`)
      assertEquals(((await server.send('GET', `/projects/${place.projectId}`)).json as Project).geoPose?.bearingReference, north, `${name}: GET /projects/:id`)
      // A Place's id is the time it was made, in milliseconds.
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    // One Place each, beside the default Place the registry always holds.
    assertEquals((await server.registry()).filter((candidate) => cases.some(([name]) => name === candidate.name)).length, cases.length)

    // A whole-record PUT, as a client sends back the Place it read (here a rename), keeps the pose and its north.
    const shell = (await server.registry()).find((candidate) => candidate.name === 'Shell')!
    const renamed = await server.send('PUT', `/projects/${shell.projectId}`, { ...shell, name: 'Shell, renamed' })
    assertEquals(renamed.status, 200, renamed.text)
    assertEquals((renamed.json as Project).geoPose?.bearingReference, 'true')
    const kept = (await server.registry()).find((candidate) => candidate.projectId === shell.projectId)
    assertEquals([kept?.name, kept?.geoPose], ['Shell, renamed', shell.geoPose])

    // A north the app does not know is refused, as any other malformed field is, and nothing is stored.
    const before = await server.registry()
    for (const bad of ['grid', 'True', '', true, 0, {}]) {
      const body = createBody(PAGE_FIX, 'Bad north')
      const post = await server.send('POST', '/projects', { ...body, geoPose: { ...body.geoPose, bearingReference: bad } })
      assertEquals([post.status, (post.json as { error?: string } | null)?.error], [400, REFUSED], `POST with ${JSON.stringify(bad)}`)
      const put = await server.send('PUT', `/projects/${shell.projectId}`, { ...kept, geoPose: { ...kept?.geoPose, bearingReference: bad } })
      assertEquals([put.status, (put.json as { error?: string } | null)?.error], [400, REFUSED], `PUT with ${JSON.stringify(bad)}`)
    }
    assertEquals(await server.registry(), before, 'the registry is as it was')
  } finally {
    await server.stop()
  }
})

test('placeBodyError takes a pose\'s north only as true, magnetic or none, on create and on a whole-record PUT, and placeFromBody keeps it', () => {
  const pose = (north?: unknown): Record<string, unknown> => ({
    lat: 47.6062,
    lng: -122.3321,
    altitudeM: null,
    bearing: 211,
    accuracyM: 6,
    ...(north === undefined ? {} : { bearingReference: north }),
  })
  const body = (geoPose: unknown) => ({ name: 'Kitchen', floors: [], geoPose })
  for (const mode of ['create', 'replace'] as const) {
    for (const north of [undefined, null, 'true', 'magnetic']) assertEquals(placeBodyError(body(pose(north)), mode), null, `${mode}: ${String(north)}`)
    for (const north of ['grid', 'TRUE', '', true, 1, ['true'], {}]) assertEquals(placeBodyError(body(pose(north)), mode), REFUSED, `${mode}: ${JSON.stringify(north)}`)
    assertEquals(placeBodyError(body(null), mode), null, `${mode}: a Place with no pose`)
    assertEquals(placeBodyError(body('north'), mode), 'geoPose must be an object', `${mode}: the pose's own shape is checked first`)
  }
  const stored = { projectId: 'proj-1', name: 'Kitchen', createdAt: 1, updatedAt: 1, floors: [] } as Project
  assertEquals(placeFromBody(body(pose('true')), 'proj-1', 2, stored).geoPose, pose('true') as unknown as GeoPose)
})
