/**
 * The editor's "Match to neighbour" source (src/viewer/neighbour-match.ts, G22): which scan it matches the selected one
 * to, what it sends, and what it hands StitchTools back.
 *
 *  - The neighbour is the loaded scan whose footprint on the floor shares the most with the selected scan's, where the
 *    editor shows them now; never a scan filed under another area (the server would refuse it), a scan switched off,
 *    or the scan itself. With none overlapping, the nearest, so the server can say how far apart they are.
 *  - It sends the pair and the placement on screen to POST /worlds/<slug>/neighbour-match, and nothing else.
 *  - It sends nothing while the neighbour has a move that is not saved: the server reads the neighbour where it is
 *    saved, so the answer would line the scan up with something not on screen. The sentence names the neighbour.
 *  - A proposal comes back as a placement with the move and the fit in words, and the neighbour as it was drawn when the
 *    request went out; a refusal as the server's sentence; a request the server turned away as an error carrying its
 *    status and text, which StitchTools words.
 *
 * What StitchTools does with the answer is stitch_tools_dom.test.ts; the server's side is
 * tests/unit/server/neighbour_match*.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/neighbour_match_provider.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import {
  chooseNeighbour,
  createServerNeighbourMatch,
  footprintOf,
  NO_NEIGHBOUR_ON_SCREEN,
  proposalOf,
  scanInSentence,
  sharedFloor,
  unsavedNeighbourMessage,
  type NeighbourCandidate,
  type NeighbourMatchDeps,
} from '../../../src/viewer/neighbour-match.ts'
import { savedWhen } from '../../../src/ui/fp/finish-copy.ts'
import { scanWhen } from '../../../src/ui/fp/room-copy.ts'
import { scanListTitle } from '../../../src/viewer/picked-panel-model.ts'
import type { NeighbourMatchContext } from '../../../src/viewer/stitch-tools.ts'
import { ALREADY_LINED_UP, alreadyLinedUp, describeNeighbourFit, describeNeighbourMove, type NeighbourMatchAnswer, type NeighbourMatchRequest } from '../../../src/world/neighbour-match.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** A scan root at `x, z` holding a cloud that spans `width` by `depth` metres from its own origin. */
function loaded(x: number, z: number, width = 4, depth = 4) {
  const root = new THREE.Group()
  root.position.set(x, 0, z)
  const cloud = new THREE.Points(new THREE.BufferGeometry())
  cloud.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, width, 2.5, depth, width / 2, 1, depth / 2], 3))
  root.add(cloud)
  // Something under the root that is not a point of the scan: a label far away, which the footprint must not take in.
  const label = new THREE.Object3D()
  label.position.set(100, 0, 100)
  root.add(label)
  return { root, points: [cloud], loaded: true, visible: true }
}

function scan(scanId: string, over: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId, projectId: 'p', sessionId: null, filename: `${scanId}.glb`, name: scanId, glbUrl: '', localToWorld: [...IDENTITY],
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, accuracyM: null, geoDistanceM: null,
    capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready', ...over,
  } as ScanManifest
}

const footprint = (minX: number, minZ: number, size = 4) => ({ minX, maxX: minX + size, minZ, maxZ: minZ + size })
const candidate = (scanId: string, minX: number, minZ: number, areaId?: string): NeighbourCandidate =>
  ({ scan: { scanId, areaId }, footprint: footprint(minX, minZ) })

// ─── Footprints and the choice ───────────────────────────────────────────────

test('a footprint is where the scan\'s points lie on the floor as the scan is shown now, not where its other children are', () => {
  const { root, points } = loaded(10, -2, 4, 3)
  assert.deepEqual(footprintOf(root, points), { minX: 10, maxX: 14, minZ: -2, maxZ: 1 })
  root.position.x = 11
  assert.equal(footprintOf(root, points)!.minX, 11, 'a drag moves it')
  assert.equal(footprintOf(new THREE.Group()), null, 'nothing to measure')
  assert.equal(sharedFloor(footprint(0, 0), footprint(3, 3)), 1)
  assert.equal(sharedFloor(footprint(0, 0), footprint(4, 0)), 0, 'touching is not sharing')
})

test('the neighbour is the scan sharing the most floor, never one filed under another area, nor the scan itself', () => {
  const moving = candidate('moving', 0, 0, 'kitchen')
  const others = [
    candidate('moving', 0, 0, 'kitchen'),
    candidate('a little', 3, 3),
    candidate('most, other area', 0.5, 0, 'hall'),
    candidate('more', 1, 1, 'kitchen'),
  ]
  assert.equal(chooseNeighbour(moving, others)!.scan.scanId, 'more')
  // Unfiled on either side rules nothing out, as place-register's own areaRelation.
  assert.equal(chooseNeighbour({ ...moving, scan: { scanId: 'moving' } }, others)!.scan.scanId, 'most, other area')
  // None overlapping: the nearest.
  assert.equal(chooseNeighbour(moving, [candidate('far', 20, 20), candidate('near', 6, 0)])!.scan.scanId, 'near')
  assert.equal(chooseNeighbour(moving, [candidate('elsewhere', 0, 0, 'hall')]), null)
  assert.equal(chooseNeighbour(moving, []), null)
})

// ─── The answer ──────────────────────────────────────────────────────────────

/** The server's answer for neighbour_match.test.ts's known move (a 3 degree turn and a 30 cm, -20 cm shift), as measured there. */
const PROPOSED: NeighbourMatchAnswer = {
  status: 'proposed', scanId: 'b', referenceScanId: 'a', referenceName: 'Kitchen', from: IDENTITY,
  matrix: [0.9986, 0, 0.0523, 0, 0, 1, 0, 0, -0.0523, 0, 0.9986, 0, -0.3, 0, 0.2, 1],
  move: { translationM: 0.5446, yawDeg: -3.009, dyM: -0.0003, sizeRatio: 1 },
  fit: { inliers: 1199, cells: 1199, overlapFraction: 1, rmsM: 0.0248, score: 1 },
  reason: null, message: 'Lines up with "Kitchen". ...',
}

test('a proposal becomes a placement with the move and the fit in words; a refusal, the server\'s sentence', () => {
  const shown = proposalOf(PROPOSED)
  assert.ok(!('refused' in shown))
  assert.deepEqual(shown.matrix, PROPOSED.matrix)
  assert.equal(shown.label, 'a match to "Kitchen"')
  assert.equal(shown.move, describeNeighbourMove(PROPOSED.move!))
  assert.equal(shown.move, 'Moves it 54 cm and turns it 3.0°.')
  assert.equal(shown.fit, describeNeighbourFit(PROPOSED.fit!))
  assert.equal(shown.fit, '1199 of 1199 wall cells line up (100%), 2.5 cm apart (RMS).')
  assert.equal(shown.reference, undefined, 'no neighbour was named')
  const reference = { scanId: 'a', name: '"Kitchen"', matrix: [...IDENTITY] }
  const kept = proposalOf(PROPOSED, reference)
  assert.ok(!('refused' in kept))
  assert.deepEqual(kept.reference, reference, 'the neighbour as it was drawn, for StitchTools to hold the match to')
  const reason = 'Too little overlap: 48% of the smaller scan lines up with "Kitchen", and a match needs 60%.'
  assert.deepEqual(proposalOf({ ...PROPOSED, status: 'refused', matrix: null, reason: 'low-overlap', message: reason }), { refused: reason })
})

test('a move too small for the match to measure is marked lined up: the scan\'s farthest wall moves 2 cm at most', () => {
  assert.deepEqual(ALREADY_LINED_UP, { shiftM: 0.02 })
  const fit = (rmsM: number | null) => ({ inliers: 453, cells: 453, overlapFraction: 1, rmsM, score: 1 })
  const move = (translationM: number, yawDeg: number, maxShiftM?: number, dyM = 0, sizeRatio = 1) =>
    ({ translationM, yawDeg, dyM, sizeRatio, ...(maxShiftM === undefined ? {} : { maxShiftM }) })
  // A second match on a scan the first one placed, as the server answered it on a test Place: 0.52 cm at the matcher's
  // pivot and 0.11 degrees, which move the farthest wall 1.26 cm, with the walls 0.95 cm apart.
  const second = { ...PROPOSED, move: move(0.0052, -0.111, 0.0126), fit: fit(0.0095) }
  const settled = proposalOf(second)
  assert.ok(!('refused' in settled))
  assert.equal(settled.linedUp, true)
  assert.equal(settled.move, 'Moves it 1 cm and turns it 0.1°.', 'the words are the same')
  assert.equal((proposalOf(PROPOSED) as { linedUp?: boolean }).linedUp, undefined, '54 cm and 3 degrees is a move')

  assert.equal(alreadyLinedUp(move(0.01, 0.1, 0.017)), true, '1 cm and 0.1 degrees with the farthest wall 4 m from the pivot: 1.7 cm')
  assert.equal(alreadyLinedUp(move(0.01, 0, 0.02)), true, '2 cm, the edge')
  assert.equal(alreadyLinedUp(move(0.01, 0, 0.0201)), false, 'over 2 cm')
  // An 18 m room: 1.8 cm at the pivot and 0.24 degrees, each small on its own, move the far wall 9 cm.
  assert.equal(alreadyLinedUp(move(0.018, 0.24, 0.09, 0, 0.996)), false, 'the far wall of an 18 m room, 9 cm')
  assert.equal(alreadyLinedUp(move(0, 0.6, 0.015)), true, 'a turn counts by how far it moves the walls: 0.6 degrees in a room 3 m across')
  assert.equal(alreadyLinedUp(move(0.012, 0, 0.012, 0.012)), true, 'up or down counts with the move across: 1.7 cm')
  assert.equal(alreadyLinedUp(move(0.015, 0, 0.015, 0.015)), false, 'and 2.1 cm is over')
  // A loose fit, 4.5 cm apart, the loosest the server accepts: its 4.5 cm move is a move.
  assert.equal(alreadyLinedUp(move(0.045, 0, 0.045)), false, 'a 4.5 cm move')
  const loose = proposalOf({ ...PROPOSED, move: move(0.045, 0.1, 0.05), fit: fit(0.045) })
  assert.ok(!('refused' in loose))
  assert.equal(loose.linedUp, undefined, 'offered, to accept')
  assert.equal(alreadyLinedUp(move(0.001, 0)), false, 'an answer that does not say how far the scan moves')
  assert.equal(alreadyLinedUp(move(0, 0, 0.001, 0, 0.99)), false, 'a change of size is never nothing')
  assert.equal(alreadyLinedUp(move(0, 0, Number.NaN)), false, 'nor a move that cannot be read')
})

test('the other scan is named as the editor lists it: a scan listed by its time is "the scan from" it, a name is quoted', async () => {
  assert.equal(scanInSentence('Today at 2:16', 'Today at 2:16'), 'the scan from today at 2:16')
  assert.equal(scanInSentence('Yesterday at 9:05', 'Yesterday at 9:05'), 'the scan from yesterday at 9:05')
  assert.equal(scanInSentence('9 Dec at 21:20', '9 Dec at 21:20'), 'the scan from 9 Dec at 21:20', 'a date keeps its month')
  // The Scans tab's title for a time, in the words a sentence uses for when a scan was saved.
  const now = new Date(2026, 11, 25, 15, 0).getTime()
  for (const at of [new Date(2026, 11, 25, 3, 44), new Date(2026, 11, 24, 9, 5), new Date(2026, 11, 9, 21, 20), new Date(2025, 2, 1, 8, 0)].map(Number)) {
    assert.equal(scanInSentence(scanWhen(at, now), scanWhen(at, now)), `the scan from ${savedWhen(at, now)}`)
  }
  assert.equal(scanInSentence('Kitchen corner', 'Today at 2:16'), '"Kitchen corner"', 'a name someone gave')
  assert.equal(scanInSentence('room-scan-2026-12-25T02-16-48', null), '"room-scan-2026-12-25T02-16-48"', 'nothing says when')

  // The editor's name for the scan replaces the server's, the file name, in the label, the reference and a refusal.
  const fileName = 'room-scan-2026-12-25T02-16-48'
  const listed = (scan: ScanManifest) => scanInSentence(scan.scanId === 'a' ? 'Today at 2:16' : scan.scanId, scan.scanId === 'a' ? 'Today at 2:16' : null)
  const proposed = deps(() => Response.json({ ...PROPOSED, referenceName: fileName }), { scanName: listed })
  const shown = await createServerNeighbourMatch(proposed.provided).propose('b', context(IDENTITY))
  assert.ok(shown && !('refused' in shown))
  assert.equal(shown.label, 'a match to the scan from today at 2:16')
  assert.equal(shown.reference?.name, 'the scan from today at 2:16', 'what the toast after Accept match says: "Living room lined up with the scan from today at 2:16."')
  const refusal = `Too little overlap: 48% of the smaller scan lines up with "${fileName}", and a match needs 60%.`
  const refused = deps(() => Response.json({ ...PROPOSED, referenceName: fileName, status: 'refused', matrix: null, reason: 'low-overlap', message: refusal }), { scanName: listed })
  assert.deepEqual(await createServerNeighbourMatch(refused.provided).propose('b', context(IDENTITY)),
    { refused: 'Too little overlap: 48% of the smaller scan lines up with the scan from today at 2:16, and a match needs 60%.' })
  const unsaved = deps(() => Response.json(PROPOSED), { scanName: listed })
  assert.deepEqual(await createServerNeighbourMatch(unsaved.provided).propose('b', context([...IDENTITY], new Set([unsaved.scenes.get('a')!.root]))),
    { refused: unsavedNeighbourMessage('the scan from today at 2:16') })

  // A sentence that opens with the scan opens with a capital letter. A quoted name is left as it is.
  assert.equal(unsavedNeighbourMessage('the scan from today at 2:16'),
    'The scan from today at 2:16 has a move that is not saved. Save it or discard it, then match: a match lines up with where a scan is saved.')
  const opens = deps(() => Response.json({ ...PROPOSED, referenceName: fileName, status: 'refused', matrix: null, reason: 'no-geometry', message: `"${fileName}" has no points to compare.` }), { scanName: listed })
  assert.deepEqual(await createServerNeighbourMatch(opens.provided).propose('b', context(IDENTITY)), { refused: 'The scan from today at 2:16 has no points to compare.' })
  const bare = deps(() => Response.json(PROPOSED), { scanName: (scan) => scanInSentence('Today at 2:17', scan.scanId === 'b' ? 'Today at 2:17' : null) })
  bare.scenes.set('b', { root: new THREE.Group(), points: [], loaded: true, visible: true })
  assert.deepEqual(await createServerNeighbourMatch(bare.provided).propose('b', context(IDENTITY)), { refused: 'The scan from today at 2:17 has no points on screen to compare.' })

  // When both scans go by one name, a refusal that names it may mean either scan, so the server's sentence is kept.
  const twins = deps(() => Response.json({ ...PROPOSED, referenceName: 'Living room', status: 'refused', matrix: null, reason: 'no-geometry', message: '"Living room" has no points to compare.' }), { scanName: listed })
  for (const one of twins.provided.world()!.scans) if (one.scanId === 'a' || one.scanId === 'b') one.name = 'Living room'
  assert.deepEqual(await createServerNeighbourMatch(twins.provided).propose('b', context(IDENTITY)), { refused: '"Living room" has no points to compare.' })
})

test('the editor names a match\'s scan by the Scans tab\'s title: a name of its own in quotes, else the scan from when it was made', () => {
  const viewer = readFileSync(join(ROOT, 'src/viewer/viewer.ts'), 'utf8')
  assert.match(viewer, /scanName: \(scan\) => \{\s*const now = Date\.now\(\)\s*const at = Date\.parse\(scan\.capturedAt \?\? ''\)\s*return scanInSentence\(scanListTitle\(scan, now, scanNameAbout\(scan\)\), Number\.isFinite\(at\) \? scanWhen\(at, now\) : null\)/)
  // The same words as viewer.ts's scanName, for the scans the Scans tab lists by a name and by when they were made.
  const now = new Date(2026, 11, 25, 15, 0).getTime()
  const capturedAt = new Date(2026, 11, 25, 2, 16).toISOString()
  const named = (scan: Pick<ScanManifest, 'name' | 'filename' | 'capturedAt' | 'source'>, about: { room?: string | null, saved?: boolean } = {}) => {
    const at = Date.parse(scan.capturedAt ?? '')
    return scanInSentence(scanListTitle(scan, now, about), Number.isFinite(at) ? scanWhen(at, now) : null)
  }
  assert.equal(named({ name: 'Kitchen corner', filename: 'k.glb', capturedAt }), '"Kitchen corner"', 'a name someone gave')
  assert.equal(named({ name: 'room-scan-2026-12-25T02-16-48', filename: 'room-scan-2026-12-25T02-16-48.glb', capturedAt }), 'the scan from today at 2:16')
  assert.equal(named({ name: 'room-scan-2026-12-25T02-16-48', filename: 'room-scan-2026-12-25T02-16-48.glb', capturedAt: null }), '"room-scan-2026-12-25T02-16-48"', 'nothing says when')
  // A scan sent with no name is stored under its session's id, and one from the upload page is named after its room: no name of its own.
  const sent = { name: 'sess-photo-20261225-021648-6e580e31', filename: 's.glb', capturedAt, source: 'photo-ingest' as const }
  assert.equal(named(sent), 'the scan from today at 2:16')
  assert.equal(named({ ...sent, name: 'Kitchen' }, { room: 'Kitchen' }), 'the scan from today at 2:16')
  assert.equal(named({ ...sent, name: 'Kitchen' }, { room: 'Kitchen', saved: true }), '"Kitchen"', 'a name a person saved is its own')
})

// ─── The request ─────────────────────────────────────────────────────────────

function deps(reply: () => Response, over: Partial<NeighbourMatchDeps> = {}) {
  const sent: Array<{ path: string; body: NeighbourMatchRequest }> = []
  const scenes = new Map([
    ['b', loaded(0.3, 0)],
    ['a', loaded(0, 0)],
    ['far', loaded(30, 30)],
    ['off', loaded(0, 0.1)],
    ['hall', loaded(0, 0)],
  ])
  scenes.get('off')!.visible = false
  const world = {
    shareSlug: 'place one',
    scans: [scan('a', { areaId: 'kitchen' }), scan('b', { areaId: 'kitchen' }), scan('far'), scan('off'), scan('hall', { areaId: 'hall' })],
  }
  const provided: NeighbourMatchDeps = {
    world: () => world,
    loadedScan: (scanId) => scenes.get(scanId),
    loadedScanIds: () => [...scenes.keys()],
    post: async (path, body) => {
      sent.push({ path, body })
      return reply()
    },
    ...over,
  }
  return { provided, sent, scenes }
}

/** What StitchTools tells the provider: the placement on screen, and which roots have a move not saved (none by default). */
function context(placement: number[], unsaved: ReadonlySet<THREE.Object3D> = new Set()): NeighbourMatchContext {
  return { placement, isUnsaved: (root) => unsaved.has(root) }
}

test('it sends the pair and the placement on screen to the Place\'s neighbour-match route, and nothing else', async () => {
  const { provided, sent, scenes } = deps(() => Response.json(PROPOSED))
  const placement = [...IDENTITY]
  placement[12] = 0.3
  // The selected scan's own move not saved is where the match starts from, so it stops nothing.
  const answer = await createServerNeighbourMatch(provided).propose('b', context(placement, new Set([scenes.get('b')!.root])))
  assert.deepEqual(sent, [{ path: '/worlds/place%20one/neighbour-match', body: { scanId: 'b', referenceScanId: 'a', placement } }])
  assert.ok(answer && !('refused' in answer))
  assert.deepEqual(answer.matrix, PROPOSED.matrix)
  // The neighbour as it was drawn when the request went out, which StitchTools holds the match to.
  const drawn = scenes.get('a')!.root
  drawn.updateMatrix()
  assert.deepEqual(answer.reference, { scanId: 'a', name: '"a"', matrix: drawn.matrix.toArray() })
})

test('while the neighbour has a move that is not saved nothing is sent, and the sentence names it and says what to do', async () => {
  const { provided, sent, scenes } = deps(() => Response.json(PROPOSED))
  const unsaved = new Set<THREE.Object3D>([scenes.get('a')!.root])
  const answer = await createServerNeighbourMatch(provided).propose('b', context([...IDENTITY], unsaved))
  assert.deepEqual(answer, { refused: unsavedNeighbourMessage('"a"') })
  assert.equal(unsavedNeighbourMessage('"Kitchen"'),
    '"Kitchen" has a move that is not saved. Save it or discard it, then match: a match lines up with where a scan is saved.')
  assert.equal(sent.length, 0, 'the server reads the neighbour where it is saved, which is not where it is shown')
})

test('with no other scan of its area on screen nothing is sent, and the reason is said', async () => {
  const { provided, sent, scenes } = deps(() => Response.json(PROPOSED))
  for (const id of ['a', 'far', 'off']) scenes.delete(id)
  assert.deepEqual(await createServerNeighbourMatch(provided).propose('b', context(IDENTITY)), { refused: NO_NEIGHBOUR_ON_SCREEN })
  assert.equal(sent.length, 0)
  // A scan with no points to measure is said so too, and a scan the Place does not have is no match at all.
  const empty = deps(() => Response.json(PROPOSED))
  empty.scenes.set('b', { root: new THREE.Group(), points: [], loaded: true, visible: true })
  assert.deepEqual(await createServerNeighbourMatch(empty.provided).propose('b', context(IDENTITY)), { refused: '"b" has no points on screen to compare.' })
  assert.equal(await createServerNeighbourMatch(empty.provided).propose('not-here', context(IDENTITY)), null)
  assert.equal(empty.sent.length, 0)
})

test('a request the server turns away is an error with its status and words, which StitchTools says', async () => {
  const { provided } = deps(() => Response.json({ error: 'editor capability required' }, { status: 403 }))
  await assert.rejects(createServerNeighbourMatch(provided).propose('b', context(IDENTITY)), (error: Error & { status?: number }) => {
    assert.equal(error.status, 403)
    assert.equal(error.message, '403 {"error":"editor capability required"}')
    return true
  })
})
