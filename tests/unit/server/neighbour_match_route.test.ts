/**
 * POST /worlds/:slug/neighbour-match on the real server (G22): who may ask, what the body must be, what it answers, and
 * that it changes nothing.
 *
 *  - Who: the patch route's checks, because the answer is the first half of a move a person then saves there. On an
 *    open install a caller with no credential may ask, as it may save a patch; a viewer's or commenter's token is
 *    refused with 403, a token the world does not know with 403. With sign-in on, no credential and a Companion session
 *    alone are 401, and an editor's or owner's token is needed. Each case is put to POST /patches as well, and the two
 *    routes must answer alike.
 *  - The body: over 4096 bytes is 413, not sent as JSON 415, a body that names no pair or a placement no scan may have
 *    400, a scan not in the Place 404.
 *  - The answer: a scan of the same room misplaced by a 3 degree turn and a 30 cm, -20 cm shift (its middle 54 cm off) is
 *    proposed back to within 5 cm and 1 degree; a scan of another room standing in the same place is refused for too
 *    little overlap, in a 200 with the reason.
 *  - Nothing is stored: no patch, no job, and no scan moves.
 *
 * The comparison itself is neighbour_match.test.ts; this is the route around it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/neighbour_match_route.test.ts
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  type Reply,
  type RequestOptions,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
} from './server_core_harness.ts'
import type { NeighbourMatchAnswer } from '../../../src/world/neighbour-match.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { matricesAgree } from '../../../src/world/register-proposal.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import { corners, makeRoom, misplacementMatrix, type Misplacement } from '../../fixtures/place-register/synthetic-room.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const ROOM = { width: 6, depth: 4, centre: { x: 3, z: 2 } } as const
const FURNITURE = [{ x: 1.9, z: 2.2, w: 0.8, d: 0.6, h: 0.9 }, { x: 4.5, z: 3.0, w: 1.2, d: 0.5, h: 0.5 }, { x: 5.0, z: 1.0, w: 0.7, d: 0.4, h: 1.2 }]
const ERROR: Misplacement = { yawDeg: 3, dx: 0.3, dz: -0.2 }

/**
 * Three scans on disk before the server starts, each calibrated with the identity, so the Place frame is the frame the
 * rooms are built in: the kitchen twice (the second sampled again, with other noise), and a hall of another shape
 * standing where the kitchen is.
 */
async function prepareScans(dirs: { scansDir: string }): Promise<void> {
  const scans: Array<[string, string, Float32Array]> = [
    ['1764000000000_kitchen.glb', 'Kitchen', makeRoom({ ...ROOM, noiseM: 0.02, seed: 1, boxes: FURNITURE })],
    ['1764000001000_kitchen-again.glb', 'Kitchen again', makeRoom({ ...ROOM, noiseM: 0.02, seed: 2, boxes: FURNITURE })],
    ['1764000002000_hall.glb', 'Hall', makeRoom({ width: 4, depth: 6, centre: { x: 3, z: 2 }, noiseM: 0.02, seed: 7 })],
  ]
  for (const [filename, scanName, points] of scans) {
    await fs.writeFile(`${dirs.scansDir}/${filename}`, await pointCloudGlb(points))
    await fs.writeFile(`${dirs.scansDir}/${filename.replace(/\.glb$/, '.json')}`, JSON.stringify({
      scanName,
      projectId: null,
      projectTransform: IDENTITY,
      calibrationMethod: 'two-point-ground',
      calibrationStatus: 'provisional',
      pointCount: points.length / 3,
      exportedAt: '2026-12-01T10:00:00.000Z',
    }))
  }
}

interface Scans {
  kitchen: string
  again: string
  hall: string
}

/** The scans of the default world, read as `opts` reads it: with sign-in on, the record needs a token or a session. */
async function scanIds(server: RunningServer, opts: RequestOptions = {}): Promise<{ ids: Scans; world: WorldProject }> {
  const reply = await server.get('/worlds/default', opts)
  assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
  const world = reply.json<WorldProject>()
  const id = (name: string): string => {
    const scan = world.scans.find((candidate) => candidate.name === name)
    assert(scan, `no scan named ${name}: ${world.scans.map((candidate) => candidate.name).join(', ')}`)
    return scan.scanId
  }
  return { ids: { kitchen: id('Kitchen'), again: id('Kitchen again'), hall: id('Hall') }, world }
}

const ask = (server: RunningServer, body: unknown, opts: RequestOptions = {}): Promise<Reply> =>
  server.post('/worlds/default/neighbour-match', body, opts)

/** How far the room's corners are from where they belong under `placement`, metres, and the turn left over, degrees. */
function drift(placement: readonly number[]): { positionM: number; yawDeg: number } {
  let worst = 0
  for (const [x, y, z] of corners(ROOM)) {
    const px = placement[0]! * x + placement[4]! * y + placement[8]! * z + placement[12]!
    const pz = placement[2]! * x + placement[6]! * y + placement[10]! * z + placement[14]!
    worst = Math.max(worst, Math.hypot(px - x, pz - z))
  }
  return { positionM: worst, yawDeg: (Math.atan2(-placement[2]!, placement[0]!) * 180) / Math.PI }
}

/** A patch body the patch route parses and refuses after its checks, so asking it changes nothing. */
const NOT_A_PATCH = {}

test('neighbour-match, open install: the patch route\'s checks, the body, the answer, and nothing stored', async (t) => {
  const server = await startServer({}, prepareScans)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const { ids, world: before } = await scanIds(server)
    for (const scan of before.scans) assert(matricesAgree(scan.localToWorld, IDENTITY), `${scan.name} sits where its calibration put it`)
    const pair = { scanId: ids.again, referenceScanId: ids.kitchen, placement: misplacementMatrix(ERROR) }

    await t.test('a scan of the same room misplaced by a 3 degree turn and a 30 cm, -20 cm shift, its middle 54 cm off, is proposed back to within 5 cm and 1 degree', async () => {
      const reply = await ask(server, pair)
      assertEquals(reply.status, 200, why('the match'))
      const answer = reply.json<NeighbourMatchAnswer>()
      assertEquals(answer.status, 'proposed', answer.message)
      assertEquals(answer.referenceName, 'Kitchen')
      assertEquals(answer.from, misplacementMatrix(ERROR), 'from the placement the editor sent')
      const left = drift(answer.matrix!)
      assert(left.positionM < 0.05 && Math.abs(left.yawDeg) < 1, `${(left.positionM * 100).toFixed(1)} cm and ${left.yawDeg.toFixed(2)} degrees left`)
      assert(answer.fit !== null && answer.fit.inliers > 0 && answer.fit.rmsM !== null, JSON.stringify(answer.fit))
      assertMatch(answer.message, /^Lines up with "Kitchen"\. Moves it \d+ cm/)
    })

    await t.test('a scan of another room standing in the same place is refused for too little overlap, with the numbers', async () => {
      const reply = await ask(server, { scanId: ids.hall, referenceScanId: ids.kitchen })
      assertEquals(reply.status, 200, why('a refusal is an answer'))
      const answer = reply.json<NeighbourMatchAnswer>()
      assertEquals(answer.status, 'refused')
      assertEquals(answer.reason, 'low-overlap')
      assertEquals(answer.matrix, null)
      assertMatch(answer.message, /^Too little overlap: \d+% of the smaller scan lines up with "Kitchen", and a match needs 60%\.$/)
    })

    await t.test('nothing is stored: no patch, no job, and no scan moved', async () => {
      const after = (await scanIds(server)).world
      assertEquals(after.editPatches ?? [], before.editPatches ?? [])
      assertEquals(after.jobs.filter((job) => job.type === 'place-register' || job.type === 'align-scan'), [])
      for (const scan of after.scans) assert(matricesAgree(scan.localToWorld, IDENTITY), `${scan.name} did not move`)
    })

    await t.test('who may ask is who may save a patch: no credential on an open install, an editor, an owner; not a viewer, a commenter or an unknown token', async () => {
      const callers: Array<[string, RequestOptions, number]> = [
        ['no credential', {}, 200],
        ['editor', { token: tokens.editor! }, 200],
        ['owner', { token: tokens.owner! }, 200],
        ['viewer', { token: tokens.viewer! }, 403],
        ['commenter', { token: tokens.commenter! }, 403],
        ['a token the world does not know', { token: 'not-a-member-token' }, 403],
      ]
      for (const [who, opts, status] of callers) {
        const reply = await ask(server, { scanId: ids.hall, referenceScanId: ids.kitchen }, opts)
        assertEquals(reply.status, status, why(who))
        const patch = await server.post('/worlds/default/patches', NOT_A_PATCH, opts)
        if (status === 200) assert(patch.status !== 401 && patch.status !== 403, why(`${who}: the patch route lets them by too (${patch.status})`))
        else {
          assertEquals(patch.status, status, why(`${who}: the patch route refuses them alike`))
          assertEquals(reply.json<{ error: string }>().error, patch.json<{ error: string }>().error, `${who}: in the same words`)
        }
      }
      assertMatch((await ask(server, pair, { token: tokens.viewer! })).text, /editor capability required/)
    })

    await t.test('a Place that does not exist is 404, and a scan that is not in it is 404', async () => {
      assertEquals((await server.post('/worlds/never-made/neighbour-match', pair)).status, 404)
      const missing = await ask(server, { scanId: 'scan-not-here', referenceScanId: ids.kitchen })
      assertEquals(missing.status, 404)
      assertEquals(missing.json<{ error: string }>().error, 'The scan to move is not in this Place.')
      const missingReference = await ask(server, { scanId: ids.again, referenceScanId: 'scan-not-here' })
      assertEquals(missingReference.status, 404)
      assertEquals(missingReference.json<{ error: string }>().error, 'The scan to match it to is not in this Place.')
    })

    await t.test('the body: too large, not JSON, no pair, the same scan twice, a placement no scan may have', async () => {
      const big = await server.request('POST', '/worlds/default/neighbour-match', {
        body: JSON.stringify({ ...pair, padding: 'x'.repeat(5000) }),
        headers: { 'Content-Type': 'application/json' },
      })
      assertEquals(big.status, 413, why('over 4096 bytes'))
      const plain = await server.request('POST', '/worlds/default/neighbour-match', {
        body: JSON.stringify(pair),
        headers: { 'Content-Type': 'text/plain' },
      })
      assertEquals(plain.status, 415, why('not sent as JSON'))
      const refused: Array<[unknown, RegExp]> = [
        [{ referenceScanId: ids.kitchen }, /^scanId is required/],
        [{ scanId: ids.again }, /^referenceScanId is required/],
        [{ scanId: ids.kitchen, referenceScanId: ids.kitchen }, /cannot be matched to itself/],
        [{ ...pair, placement: [1, 2, 3] }, /^The placement is not one a scan may have\./],
        [[pair], /must be a JSON object/],
      ]
      for (const [body, words] of refused) {
        const reply = await ask(server, body)
        assertEquals(reply.status, 400, why(JSON.stringify(body)))
        assertMatch(reply.json<{ error: string }>().error, words)
      }
    })

    await t.test('one match at a time: a request that finds one running is told to come back, with Retry-After', async () => {
      // Three at once: the first holds the match while it reads the two scans, and one that arrives meanwhile is turned
      // away. Which ones arrive meanwhile is up to the scheduler, so a few rounds are allowed for one to.
      let busy = 0
      for (let round = 0; round < 5 && busy === 0; round++) {
        const replies = await Promise.all([ask(server, pair), ask(server, pair), ask(server, pair)])
        assert(replies.some((reply) => reply.status === 200), why('one of them is answered'))
        for (const reply of replies.filter((candidate) => candidate.status !== 200)) {
          assertEquals(reply.status, 503, why('the only other answer is busy'))
          assertEquals(reply.headers.get('retry-after'), '5')
          assertEquals(reply.json<{ code: string; error: string }>().code, 'match-busy')
          assertMatch(reply.json<{ error: string }>().error, /Another match is running/)
          busy++
        }
      }
      assert(busy > 0, 'a request that arrived while a match ran was turned away')
      // Once they are done, the gate is open again.
      assertEquals((await ask(server, pair)).status, 200, why('after the busy ones'))
    })
  } finally {
    await server.stop()
  }
})

test('neighbour-match, sign-in on: an editor\'s or owner\'s token, or a signed-in account, is needed, as for a patch', async () => {
  const server = await startServer(SIGN_IN_ON, prepareScans)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const { ids } = await scanIds(server, { token: tokens.viewer! })
    const session = await companionSession()
    const body = { scanId: ids.hall, referenceScanId: ids.kitchen }
    const callers: Array<[string, RequestOptions, number]> = [
      ['no credential', {}, 401],
      ['a Companion session alone: an account is an editor', { bearer: session }, 200],
      ['a token the world does not know', { token: 'not-a-member-token' }, 403],
      ['viewer', { token: tokens.viewer! }, 403],
      ['commenter', { token: tokens.commenter! }, 403],
      ['editor', { token: tokens.editor! }, 200],
      ['editor beside a session', { token: tokens.editor!, bearer: session }, 200],
      ['owner', { token: tokens.owner! }, 200],
    ]
    for (const [who, opts, status] of callers) {
      const reply = await ask(server, body, opts)
      assertEquals(reply.status, status, why(who))
      const patch = await server.post('/worlds/default/patches', NOT_A_PATCH, opts)
      if (status === 200) {
        assertEquals(reply.json<NeighbourMatchAnswer>().status, 'refused', 'the hall is not the kitchen')
        assert(patch.status !== 401 && patch.status !== 403, why(`${who}: the patch route lets them by too (${patch.status})`))
      } else {
        assertEquals(patch.status, status, why(`${who}: the patch route refuses them alike`))
      }
    }
  } finally {
    await server.stop()
  }
})
