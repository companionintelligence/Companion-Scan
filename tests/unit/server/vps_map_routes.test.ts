/**
 * A Place's visual map revisions over HTTP (wave 22 ticket 0004, ADR 0018 decision 3), with the real server
 * (server_core_harness.ts): the routes of server/vps/vps_map_routes.ts as server/main.ts wires them, behind the `/projects`
 * guard, with the member tokens read from the Place's world file.
 *
 *  - the owner's token works as `?token=` and as Bearer; with no token the write is a 401 on an open install too; a viewer's,
 *    commenter's, editor's or scanner's token is a 403, and so is a revoked or an expired owner token, and another world's;
 *    with sign-in on a session alone is a 401 and a session with the owner token is let in; the same with WORLD_STRICT_AUTH=1;
 *  - the order of the checks (the id, the Place, the token, the body), the 409 with what the Place holds, the replay, the
 *    refusal codes and a running job's 409;
 *  - a new frame generation through the frame route makes the maps stale in the same save, and the frame route's answer is
 *    as it was; the whole-record PUT neither writes nor erases them; a restart reads them back;
 *  - the other ways a map goes, as main.ts wires them: DELETE /sessions/:id, DELETE /projects/:id and the merge.
 *
 * The rules themselves are in vps_maps.test.ts, and every step of a deletion in vps_map_deletion.test.ts.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  type Reply,
  type RequestOptions,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  worldTokens,
} from './server_core_harness.ts'
import { vpsRevisionIdForJob } from '../../../src/world/vps-maps.ts'
import { frameIdOf } from '../../../src/world/frame-generations.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import type { Project, ProjectSpatialFrame, VpsMapRevision, VpsMapStatus } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import sharp from 'sharp'
import { evidence } from './vps_marker_fixture.ts'
import { VPS_WORKER_PIN } from '../../../server/vps/vps_worker.ts'

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────

const PLACE = 'proj-vps'
const S1 = 'sess-11111111-1111-4111-8111-111111111111'
const S2 = 'sess-22222222-2222-4222-8222-222222222222'
const S3 = 'sess-33333333-3333-4333-8333-333333333333'
const S4 = 'sess-44444444-4444-4444-8444-444444444444'

function frame(frameId: string, createdAt: string, separationM: number): ProjectSpatialFrame {
  return {
    version: 1,
    createdAt,
    method: 'two-point-ground',
    landmark: { x: 0, y: 0, z: 0 },
    headingMarker: { x: 0, y: 0, z: separationM },
    separationM,
    toleranceM: 0.15,
    anchorBearingDeg: null,
    frameId,
  } as ProjectSpatialFrame
}
const GEN_A = frame('gen-a', '2026-11-16T08:00:00.000Z', 2)
const GEN_B = frame('gen-b', '2026-11-16T09:00:00.000Z', 3)

const jobIdOf = (n: number) => `job-1764417600000-${String(n).padStart(8, '0')}`
const rev = (n: number) => vpsRevisionIdForJob(jobIdOf(n))!

function revision(n: number, projectId: string, status: VpsMapStatus, sessionId = S1): VpsMapRevision {
  const fitted = status !== 'building'
  return {
    revisionId: rev(n),
    projectId,
    frameId: 'gen-a',
    sources: [{ scanId: `scan-${n}`, sessionId, epoch: 0, frameFingerprint: `fingerprint-${n}` }],
    build: {
      upstream: { openvps: 'dd8df87d756e1417a66d4ea76c19c18cb02d8812', hloc: 'hloc-pin' },
      patches: ['inliers'],
      jobId: jobIdOf(n),
      features: 'superpoint_aachen',
      matcher: 'superpoint+lightglue',
      retrieval: 'netvlad',
      pairs: 'from_poses',
      preprocessing: null,
      counts: null,
      files: [],
    },
    fit: fitted
      ? { mapToPlace: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], scale: 1, residualM: 0.03, correspondenceCount: 40, heldOutResidualM: 0.08, heldOutHeadingDeg: 1.5, heldOutCount: 8 }
      : null,
    coverage: fitted ? { min: { x: -2, y: 0, z: -3 }, max: { x: 2, y: 2.5, z: 3 }, areaIds: ['area-kitchen'] } : null,
    status,
    createdAt: '2026-11-29T10:00:00.000Z',
  }
}

function placeRecord(projectId: string, vpsMaps: VpsMapRevision[], vpsMapsVersion: number): Project {
  return {
    projectId,
    name: `Place ${projectId}`,
    placeType: 'room',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    areas: [{ areaId: 'area-kitchen', name: 'Kitchen', kind: 'room', parentAreaId: null }],
    floors: [{ floorId: 'floor-1', name: 'Ground Floor', level: 0, rooms: [] }],
    spatialFrame: GEN_A,
    spatialFrameRevision: 1,
    vpsMaps,
    vpsMapsVersion,
  }
}

type Dirs = { scansDir: string; projectsFile: string }

/** The registry, and each map's folder in its Place's data folder (`<SCANS_DIR>/projects/<id>/vps-maps/`), with a partial download when asked. */
function seed(places: Project[], maps: Array<{ projectId: string; revisionId: string; partial?: boolean }>) {
  return async (dirs: Dirs): Promise<void> => {
    await fs.writeFile(dirs.projectsFile, JSON.stringify(places, null, 2))
    for (const map of maps) {
      const base = `${dirs.scansDir}/projects/${map.projectId}/vps-maps`
      await fs.mkdir(`${base}/${map.revisionId}`, { recursive: true })
      await fs.writeFile(`${base}/${map.revisionId}/features.h5`, 'camera-derived features')
      if (map.partial) {
        await fs.mkdir(`${base}/.${map.revisionId}.partial`, { recursive: true })
        await fs.writeFile(`${base}/.${map.revisionId}.partial/points3D.bin`, 'half a download')
      }
    }
  }
}

const mapFolder = (server: RunningServer, projectId: string, revisionId: string) => `${server.scansDir}/projects/${projectId}/vps-maps/${revisionId}`
const exists = (path: string) => fs.lstat(path).then(() => true, () => false)

async function registry(server: RunningServer): Promise<Project[]> {
  return JSON.parse(await fs.readFile(server.projectsFile, 'utf8')) as Project[]
}

async function heldMaps(server: RunningServer, projectId = PLACE): Promise<{ vpsMaps: VpsMapRevision[]; vpsMapsVersion: number }> {
  const held = (await registry(server)).find((item) => item.projectId === projectId)
  return { vpsMaps: held?.vpsMaps ?? [], vpsMapsVersion: held?.vpsMapsVersion ?? 0 }
}

const statuses = async (server: RunningServer, projectId = PLACE) => (await heldMaps(server, projectId)).vpsMaps.map((item) => item.status)

/** The Place's world, built by its first read as `GET /projects/:id/world` builds it, and its member tokens. */
async function placeTokens(server: RunningServer, projectId = PLACE, opts: RequestOptions = {}): Promise<Record<string, string>> {
  const read = await server.get(`/projects/${projectId}/world`, opts)
  assertEquals(read.status, 200, `GET /projects/${projectId}/world: ${read.text}`)
  return await worldTokens(server, `project-${projectId}`)
}

/** Adds an owner whose token was revoked and one whose token has expired to the Place's world file. */
async function addRetiredOwners(server: RunningServer, projectId = PLACE): Promise<{ revoked: string; expired: string }> {
  const path = `${server.worldsDir}/project-${projectId}.json`
  const world = JSON.parse(await fs.readFile(path, 'utf8')) as { members: Array<Record<string, unknown>> }
  world.members.push(
    { memberId: 'owner-revoked', role: 'owner', token: 'owner-token-revoked', createdAt: '2026-11-01T00:00:00.000Z', revokedAt: '2026-11-02T00:00:00.000Z' },
    { memberId: 'owner-expired', role: 'owner', token: 'owner-token-expired', createdAt: '2026-11-01T00:00:00.000Z', expiresAt: '2026-11-02T00:00:00.000Z' },
  )
  await fs.writeFile(path, JSON.stringify(world, null, 2))
  return { revoked: 'owner-token-revoked', expired: 'owner-token-expired' }
}

/** Sets the Place's world jobs, as a job's own runner would have left them. */
async function setWorldJobs(server: RunningServer, jobs: Array<Record<string, unknown>>, projectId = PLACE): Promise<void> {
  const path = `${server.worldsDir}/project-${projectId}.json`
  const world = JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>
  const stamp = '2026-11-29T11:00:00.000Z'
  world['jobs'] = jobs.map((item) => ({ worldId: world['worldId'], capabilities: [], progress: 0, createdAt: stamp, updatedAt: stamp, ...item }))
  await fs.writeFile(path, JSON.stringify(world, null, 2))
}

async function worldJobIds(server: RunningServer, projectId = PLACE): Promise<string[]> {
  const world = JSON.parse(await fs.readFile(`${server.worldsDir}/project-${projectId}.json`, 'utf8')) as { jobs: Array<{ jobId: string }> }
  return world.jobs.map((item) => item.jobId)
}

const putStatus = (server: RunningServer, revisionId: string, json: unknown, opts: RequestOptions = {}, projectId = PLACE) =>
  server.request('PUT', `/projects/${projectId}/vps-maps/${revisionId}/status`, { ...opts, json })
const deleteMap = (server: RunningServer, revisionId: string, version: number | string | null, opts: RequestOptions = {}) =>
  server.request('DELETE', `/projects/${PLACE}/vps-maps/${revisionId}${version === null ? '' : `?expectedVersion=${version}`}`, opts)
const errorOf = (reply: Reply) => reply.json<{ error?: string }>().error ?? ''

test('OpenVPS only accepts scanner keys and current maps, checks quality and never forwards a worker GeoPose',async()=>{
  let inliers=65, calls=0, wrongMotion=false, retire=false
  let onRetire=async()=>{}
  const requests:string[]=[]
  const worker=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json')
    if (req.url==='/health') {
      res.end(JSON.stringify({...VPS_WORKER_PIN,status:'ok',stub:false,service:'vps-worker',
        localizer:{ready:true,loadedMaps:1,maxLoadedMaps:3},gpu:{cuda:true,name:'test'}}))
      return
    }
    let raw=''
    for await(const chunk of req) raw+=chunk
    const frame=JSON.parse(raw).sensorReadings.cameraReadings[0]
    requests.push(req.url+' '+req.headers.accept+' '+frame.params.model+' '+frame.size.join('x'))
    calls++
    if (retire) { retire=false; await onRetire() }
    const x=frame.timestamp===1000?0:wrongMotion?1:0.1
    res.end(JSON.stringify({geopose:{bogus:123},geoposes:[{bogus:123}],
      poses:[{frame_ref:{uuid:req.url!.split('/')[2],coord_convention:'CV'},
        pose:{t:{x,y:0,z:0}, q:{x:1,y:0,z:0,w:0}}}],quality:[{inliers,matches:123,reprojectionErrorPx:1.4}]}))
  })
  worker.listen(0,'127.0.0.1')
  await once(worker,'listening')
  const addr=worker.address()
  assert(addr && typeof addr!=='string')
  const place=placeRecord(PLACE,[revision(1,PLACE,'active')],1)
  const other=placeRecord('proj-other',[revision(2,'proj-other','active')],1)
  const server=await startServer({VPS_LOCALIZE:'1',VPS_WORKER_URL:'http://127.0.0.1:'+addr.port},seed([place,other],[]))
  try {
    const tokens=await placeTokens(server)
    const frames=await Promise.all([0,1].map(async i=>({
      timestampMs:1000+300*i,devicePose:{position:{x:i*.1,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}},
      intrinsics:{model:'PINHOLE',width:32,height:24,fx:30,fy:30,cx:16,cy:12},
      image:{mimeType:'image/jpeg',base64:(await sharp({create:{channels:3,width:32,height:24,background:i?'white':'blue'}}).jpeg().toBuffer()).toString('base64')},
    })))
    const path='/api/vps/localize', q={projectId:PLACE,frames,epoch:0}
    for(const role of ['owner','editor','viewer']) assertEquals((await server.post(path,q,{bearer:tokens[role]})).status,401)
    assertEquals((await server.post(path,q,{token:tokens.scanner})).status,401)
    const post=(data:unknown=q)=>server.post(path,data,{bearer:tokens.scanner})
    assertEquals((await post({...q,frames:[frames[0],frames[0]]})).status,400)
    assertEquals((await post({...q,frames:[frames[0],{...frames[1],epoch:1}]})).status,400)
    assertEquals((await post({...q,projectId:'proj-other'})).json<{reason:string}>().reason,'no-candidate')
    assertEquals((await post({...q,projectId:'no-such-place'})).json<{reason:string}>().reason,'no-candidate')
    assertEquals(calls,0)
    const answer=await post()
    assertEquals(answer.status,200,answer.text)
    assertEquals(answer.headers.get('cache-control'),'private, no-store')
    const body=JSON.parse(answer.text)
    assertEquals(body.outcome,'accepted',answer.text)
    assertEquals(body.poses[0].pose.position.x,.1)
    assertEquals(body.poses[0].trackingToPlace[12],0)
    assertEquals(body.poses[0].covariance.type,'COV_POSE6')
    assertFalse(/bogus|geopose|imageBytes/.test(answer.text))
    assertEquals(requests[0],'/maps/'+rev(1)+'/localize application/vnd.oscp+json;version=2.0 PINHOLE 32x24')
    const markerCheck = {
      frame: 'place', projectId: PLACE, frameId: 'gen-a', revisionId: rev(1), epoch: 0, timestampMs: 1200,
      trackingToPlace: body.poses[0].trackingToPlace, evidence,
    }
    const checked = await post({ ...q, markerCheck })
    assertEquals(checked.json<typeof body>().provenance.markerCheck, { distanceM: 0, angleDeg: 0 })
    assertFalse(/tagId|identityFrames/.test(checked.text))
    const shifted = markerCheck.trackingToPlace.slice()
    shifted[12] = .3
    for (const [patch, reason] of [
      [{ trackingToPlace: shifted }, 'marker-disagreement'],
      [{ epoch: 1 }, 'marker-stale'],
      [{ evidence: { ...evidence, identityFrames: 2 } }, 'marker-weak'],
    ] as const) {
      const result = await post({ ...q, markerCheck: { ...markerCheck, ...patch } })
      assertEquals(result.json<{reason: string}>().reason, reason)
    }
    const tokens2=await placeTokens(server,'proj-other')
    const both=await server.post(path,{epoch:0,frames,placeHint:[PLACE,'proj-other']},{bearer:tokens.scanner+','+tokens2.scanner})
    assertEquals(both.json<{reason:string}>().reason,'ambiguous')
    inliers=49
    assertEquals(JSON.parse((await post()).text).reason,'weak-match')
    inliers=50
    wrongMotion=true
    assertEquals(JSON.parse((await post()).text).reason,'disagreement')
    wrongMotion=false
    onRetire=async()=>{ await putStatus(server,rev(1),{status:'revoked',expectedVersion:1},{token:tokens.owner}) }
    retire=true
    assertEquals(JSON.parse((await post()).text).reason,'stale-revision')
    assertEquals(JSON.parse((await post()).text).reason,'no-candidate')
  } finally { worker.close(); await server.stop() }
})

// ── Who may write ─────────────────────────────────────────────────────────────────────────────

test('an install open by design: the owner token as ?token= and as Bearer; no token is 401, and every other token 403', async () => {
  const server = await startServer({}, seed(
    [placeRecord(PLACE, [revision(1, PLACE, 'qualified'), revision(2, PLACE, 'qualified'), revision(3, PLACE, 'building')], 3)],
    [{ projectId: PLACE, revisionId: rev(1) }, { projectId: PLACE, revisionId: rev(2) }],
  ))
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    // The read asks for no token, as GET /projects/:id does, and answers the records as stored.
    const read = await server.get(`/projects/${PLACE}/vps-maps`)
    assertEquals(read.status, 200, why('GET vps-maps'))
    assertEquals(read.json(), await heldMaps(server))
    assertEquals((await server.get('/projects')).json<Project[]>().find((item) => item.projectId === PLACE)?.vpsMaps, (await heldMaps(server)).vpsMaps, 'GET /projects serves them as stored')

    const tokens = await placeTokens(server)
    const retired = await addRetiredOwners(server)
    const elsewhere = (await defaultWorldTokens(server))['owner']!
    const refused: Array<[string, RequestOptions, number]> = [
      ['no token', {}, 401],
      ['a viewer token', { token: tokens['viewer'] }, 403],
      ['a commenter token', { token: tokens['commenter'] }, 403],
      ['an editor token', { token: tokens['editor'] }, 403],
      ['an editor token in the header', { bearer: tokens['editor'] }, 403],
      ['a scanner token', { token: tokens['scanner'] }, 403],
      ['a revoked owner token', { token: retired.revoked }, 403],
      ['an expired owner token', { bearer: retired.expired }, 403],
      ['the owner token of another world', { token: elsewhere }, 403],
      ['a token of no world', { token: 'not-a-token-of-any-world' }, 403],
    ]
    for (const [who, opts, status] of refused) {
      assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 3 }, opts)).status, status, why(`${who}: PUT`))
      assertEquals((await deleteMap(server, rev(2), 3, opts)).status, status, why(`${who}: DELETE`))
    }
    assertEquals(await heldMaps(server), { vpsMaps: [revision(1, PLACE, 'qualified'), revision(2, PLACE, 'qualified'), revision(3, PLACE, 'building')], vpsMapsVersion: 3 }, 'nothing changed')
    assert(await exists(mapFolder(server, PLACE, rev(2))), 'and nothing was removed')

    const query = await putStatus(server, rev(1), { status: 'active', expectedVersion: 3 }, { token: tokens['owner'] })
    assertEquals(query.status, 200, why('the owner as ?token='))
    assertEquals(query.json<{ vpsMapsVersion: number; revision: VpsMapRevision }>().vpsMapsVersion, 4)
    assertEquals(query.json<{ revision: VpsMapRevision }>().revision.status, 'active')

    const header = await putStatus(server, rev(2), { status: 'active', expectedVersion: 4 }, { bearer: tokens['owner'] })
    assertEquals(header.status, 200, why('the owner as Bearer'))
    assertEquals(await statuses(server), ['qualified', 'active', 'building'], 'one active revision: the one before went back to qualified')

    const deleted = await deleteMap(server, rev(1), 5, { bearer: tokens['owner'] })
    assertEquals(deleted.status, 200, why('DELETE as the owner'))
    assertEquals(deleted.json(), { vpsMapsVersion: 7, removed: { revisionId: rev(1), jobsCancelled: 0, worker: 'unconfigured', files: 1 } })
    assertFalse(await exists(mapFolder(server, PLACE, rev(1))))
    assertEquals((await heldMaps(server)).vpsMaps.map((item) => item.revisionId), [rev(2), rev(3)])
  } finally {
    await server.stop()
  }
})

test('WORLD_STRICT_AUTH=1: the same refusals, and the owner token is let in', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' }, seed([placeRecord(PLACE, [revision(1, PLACE, 'qualified')], 1)], []))
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await placeTokens(server)
    const retired = await addRetiredOwners(server)
    for (const [who, opts, status] of [
      ['no token', {}, 401],
      ['an editor token', { token: tokens['editor'] }, 403],
      ['a revoked owner token', { token: retired.revoked }, 403],
      ['an expired owner token', { token: retired.expired }, 403],
    ] as Array<[string, RequestOptions, number]>) {
      assertEquals((await putStatus(server, rev(1), { status: 'revoked', expectedVersion: 1 }, opts)).status, status, why(who))
    }
    assertEquals(await statuses(server), ['qualified'])
    assertEquals((await putStatus(server, rev(1), { status: 'revoked', expectedVersion: 1 }, { token: tokens['owner'] })).status, 200, why('the owner'))
    assertEquals(await statuses(server), ['revoked'])
  } finally {
    await server.stop()
  }
})

test('sign-in on: the session guard runs first; a session alone is 401, and a session with the owner token is let in', async () => {
  const server = await startServer(SIGN_IN_ON, seed([placeRecord(PLACE, [revision(1, PLACE, 'qualified'), revision(2, PLACE, 'qualified')], 2)], [{ projectId: PLACE, revisionId: rev(2) }]))
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const tokens = await placeTokens(server, PLACE, { bearer: session })
    const retired = await addRetiredOwners(server)
    assertEquals((await server.get(`/projects/${PLACE}/vps-maps`)).status, 401, why('the read is behind the session guard'))
    assertEquals((await server.get(`/projects/${PLACE}/vps-maps`, { bearer: session })).status, 200, why('and a session reads it'))

    const guard = await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { token: tokens['owner'] })
    assertEquals(guard.status, 401, why('the owner token alone is not a session'))
    const alone = await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { bearer: session })
    assertEquals(alone.status, 401, why('a session alone'))
    assertMatch(errorOf(alone), /owner token is required/, 'refused by the owner check, past the session guard')
    assertEquals((await deleteMap(server, rev(2), 2, { bearer: session })).status, 401, why('a session alone deletes nothing'))
    // A signed-in account holds a role on a Place's own routes (SSO-01), and on none of these: they ask for the owner's token,
    // and the first account on the allowlist, which is the owner of the server, is no token. By cookie as by Bearer.
    const cookie = `cs_session=${encodeURIComponent(session)}`
    const byCookie = await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { cookie })
    assertEquals(byCookie.status, 401, why('the owner account, by cookie'))
    assertMatch(errorOf(byCookie), /owner token is required/)
    assertEquals((await deleteMap(server, rev(2), 2, { cookie })).status, 401, why('the owner account deletes nothing by cookie'))
    assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { cookie, token: tokens['editor'] })).status, 403, why('the owner account and an editor token'))
    assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { bearer: session, token: tokens['editor'] })).status, 403, why('a session and an editor token'))
    // A revoked or expired owner token is no member token, and beside a valid session it is not "an invalid world token" either
    // (F-05): the request reads as one with no member token, which the owner's routes refuse.
    for (const [who, token] of [['a revoked owner token', retired.revoked], ['an expired owner token', retired.expired]] as const) {
      assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { bearer: session, token })).status, 401, why(`a session and ${who}`))
    }
    assertEquals(await statuses(server), ['qualified', 'qualified'])
    assert(await exists(mapFolder(server, PLACE, rev(2))))

    // The editor sends the Place's token as ?token= and leaves the header to a native shell's session.
    const both = await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { bearer: session, token: tokens['owner'] })
    assertEquals(both.status, 200, why('a session and the owner token'))
    assertEquals(await statuses(server), ['active', 'qualified'])
    assertEquals((await deleteMap(server, rev(2), 3, { bearer: session, token: tokens['owner'] })).status, 200, why('and the delete'))
    assertFalse(await exists(mapFolder(server, PLACE, rev(2))))
  } finally {
    await server.stop()
  }
})

// ── The answers ───────────────────────────────────────────────────────────────────────────────

test('the checks in order (the id, the Place, the token, the body), the 409s, the replay and a running job', async () => {
  const server = await startServer({}, seed(
    [placeRecord(PLACE, [revision(1, PLACE, 'qualified'), revision(2, PLACE, 'active'), revision(3, PLACE, 'building')], 3)],
    [{ projectId: PLACE, revisionId: rev(2), partial: true }],
  ))
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await placeTokens(server)
    const owner = { token: tokens['owner'] }

    // The id first, then the Place, both before the token; the token before the body.
    assertEquals((await putStatus(server, 'not-a-revision', { status: 'active', expectedVersion: 3 }, {}, 'proj-none')).status, 400)
    assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 3 }, {}, 'proj-none')).status, 404)
    assertEquals((await server.get('/projects/proj-none/vps-maps')).status, 404)
    assertEquals((await server.request('PUT', `/projects/${PLACE}/vps-maps/${rev(1)}/status`, { body: '{nope' })).status, 401, why('no token, a bad body'))

    const send = (text: string) => server.request('PUT', `/projects/${PLACE}/vps-maps/${rev(1)}/status`, { ...owner, body: text, headers: { 'Content-Type': 'application/json' } })
    assertEquals([(await send('{nope')).status, errorOf(await send('{nope'))], [400, 'Invalid JSON'])
    assertEquals((await send('null')).status, 400)
    assertEquals((await send(JSON.stringify({ status: 'active', expectedVersion: 3, padding: 'p'.repeat(1_100_000) }))).status, 413, why('the Place body cap'))
    assertEquals((await putStatus(server, rev(1), { status: 'qualified', expectedVersion: 3 }, owner)).status, 400)
    assertEquals((await putStatus(server, rev(1), { status: 'active' }, owner)).status, 400)
    assertEquals((await putStatus(server, rev(9), { status: 'active', expectedVersion: 3 }, owner)).status, 404, why('a revision the Place does not hold'))

    // A write from an older read is told what the Place holds, and the replay of an accepted one is not a conflict.
    const stale = await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, owner)
    assertEquals(stale.status, 409)
    assertEquals(stale.json<{ current: unknown }>().current, await heldMaps(server))
    const building = await putStatus(server, rev(3), { status: 'active', expectedVersion: 3 }, owner)
    assertEquals([building.status, building.json<{ code: string }>().code], [409, 'not-qualified'])
    assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 3 }, owner)).status, 200)
    const replay = await putStatus(server, rev(1), { status: 'active', expectedVersion: 3 }, owner)
    assertEquals([replay.status, replay.json<{ unchanged?: boolean; vpsMapsVersion: number }>().unchanged, replay.json<{ vpsMapsVersion: number }>().vpsMapsVersion], [200, true, 4])
    assertEquals(await statuses(server), ['active', 'qualified', 'building'])

    // The delete's own checks.
    assertEquals((await deleteMap(server, rev(2), null, owner)).status, 400, why('no version named'))
    assertEquals((await deleteMap(server, rev(2), 'x', owner)).status, 400)
    const lost = await deleteMap(server, rev(2), 3, owner)
    assertEquals([lost.status, lost.json<{ current: { vpsMapsVersion: number } }>().current.vpsMapsVersion], [409, 4])
    assertEquals((await deleteMap(server, rev(9), 4, owner)).status, 404)

    // A job working on the map: 409 with its id and type, and the map revoked. Once it has finished, the retry finishes.
    await setWorldJobs(server, [{ jobId: 'job-register-2', type: 'vps-map-register', status: 'processing', payload: { revisionId: rev(2) } }])
    const running = await deleteMap(server, rev(2), 4, owner)
    assertEquals(running.status, 409, why('a running job'))
    assertEquals(running.json<{ code: string; jobs: unknown }>().code, 'job-running')
    assertEquals(running.json<{ jobs: unknown }>().jobs, [{ jobId: 'job-register-2', type: 'vps-map-register' }])
    assertEquals(await statuses(server), ['active', 'revoked', 'building'])
    assert(await exists(mapFolder(server, PLACE, rev(2))))

    await setWorldJobs(server, [
      { jobId: 'job-register-2', type: 'vps-map-register', status: 'completed', payload: { revisionId: rev(2) } },
      { jobId: 'job-register-2b', type: 'vps-map-register', status: 'queued', payload: { revisionId: rev(2) } },
    ])
    const done = await deleteMap(server, rev(2), 4, owner)
    assertEquals(done.status, 200, why('the retry'))
    assertEquals(done.json(), { vpsMapsVersion: 6, removed: { revisionId: rev(2), jobsCancelled: 1, worker: 'unconfigured', files: 2 } })
    assertEquals(await worldJobIds(server), ['job-register-2'], 'its queued job left the world')
    assertFalse(await exists(mapFolder(server, PLACE, rev(2))))
    assertFalse(await exists(`${server.scansDir}/projects/${PLACE}/vps-maps/.${rev(2)}.partial`))
  } finally {
    await server.stop()
  }
})

test('a new frame generation through the frame route makes the maps stale in the same save; the whole-record PUT keeps them; a restart reads them', async () => {
  const held = await makeTempDir({ prefix: 'vps-map-restart-' })
  const server = await startServer({}, seed([placeRecord(PLACE, [revision(1, PLACE, 'qualified'), revision(2, PLACE, 'building')], 2)], [{ projectId: PLACE, revisionId: rev(2) }]))
  const why = (what: string) => `${what}\n${server.log()}`
  let restarted: RunningServer | null = null
  try {
    const tokens = await placeTokens(server)
    assertEquals((await putStatus(server, rev(1), { status: 'active', expectedVersion: 2 }, { token: tokens['owner'] })).status, 200)
    const staleCopy = (await server.get(`/projects/${PLACE}`)).json<Project>()

    const replaced = await server.request('PUT', `/projects/${PLACE}/spatial-frame`, {
      json: { frame: GEN_B, expectedRevision: 1, replaces: { frameId: 'gen-a', reason: 'override' } },
    })
    assertEquals(replaced.status, 200, why('the frame route'))
    assertEquals(replaced.json(), { revision: 2, frame: GEN_B }, 'the frame route answers as it always did')
    const onDisk = (await registry(server)).find((item) => item.projectId === PLACE)!
    assertEquals([frameIdOf(onDisk.spatialFrame), onDisk.vpsMaps!.map((item) => item.status), onDisk.vpsMapsVersion], ['gen-b', ['stale', 'stale'], 4], 'one save holds the frame and the staleness')
    const again = await putStatus(server, rev(1), { status: 'active', expectedVersion: 4 }, { token: tokens['owner'] })
    assertEquals([again.status, again.json<{ code: string }>().code], [409, 'stale'])

    // A copy read before the frame was replaced, sent back whole: the rest is replaced, the maps are not.
    const renamed = await server.request('PUT', `/projects/${PLACE}`, { json: { ...staleCopy, name: 'Renamed from a stale copy' } })
    assertEquals(renamed.status, 200, why('the whole-record PUT'))
    assertEquals(renamed.json<Project>().name, 'Renamed from a stale copy')
    assertEquals([renamed.json<Project>().vpsMaps!.map((item) => item.status), renamed.json<Project>().vpsMapsVersion], [['stale', 'stale'], 4])
    const claim = await server.request('PUT', `/projects/${PLACE}`, { json: { ...staleCopy, vpsMaps: [], vpsMapsVersion: 99 } })
    assertEquals([claim.json<Project>().vpsMaps!.length, claim.json<Project>().vpsMapsVersion], [2, 4])
    const before = await heldMaps(server)

    // A restart reads the records, the world and the map folders back.
    await fs.cp(server.projectsFile, `${held}/projects.json`)
    await fs.cp(server.worldsDir, `${held}/worlds`, { recursive: true })
    await fs.cp(`${server.scansDir}/projects`, `${held}/projects`, { recursive: true })
    await server.stop()
    restarted = await startServer({}, async (dirs) => {
      await fs.cp(`${held}/projects.json`, dirs.projectsFile)
      await fs.cp(`${held}/worlds`, dirs.worldsDir, { recursive: true })
      await fs.cp(`${held}/projects`, `${dirs.scansDir}/projects`, { recursive: true })
    })
    assertEquals((await restarted.get(`/projects/${PLACE}/vps-maps`)).json(), before)
    const deleted = await restarted.request('DELETE', `/projects/${PLACE}/vps-maps/${rev(2)}?expectedVersion=4`, { bearer: tokens['owner'] })
    assertEquals(deleted.status, 200, `the owner token is the world's, after a restart too\n${restarted.log()}`)
    assertFalse(await exists(mapFolder(restarted, PLACE, rev(2))))
  } finally {
    await server.stop()
    await restarted?.stop()
    await fs.rm(held, { recursive: true, force: true })
  }
})

// ── The other ways a map goes, as main.ts wires them ─────────────────────────────────────────

test('DELETE /sessions/:id takes the maps built from it; DELETE /projects/:id takes a Place\'s maps, refused while a job runs; a merge takes the merged-away Place\'s', async () => {
  const server = await startServer({}, seed([
    placeRecord(PLACE, [revision(1, PLACE, 'active', S1), revision(2, PLACE, 'qualified', S2)], 2),
    placeRecord('proj-src', [revision(3, 'proj-src', 'active', S3)], 1),
    placeRecord('proj-empty', [revision(4, 'proj-empty', 'qualified', S4)], 1),
  ], [
    { projectId: PLACE, revisionId: rev(1) },
    { projectId: PLACE, revisionId: rev(2) },
    { projectId: 'proj-src', revisionId: rev(3) },
    { projectId: 'proj-empty', revisionId: rev(4), partial: true },
  ]))
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    // A phone withdraws its consent and deletes the frames it sent: the map made from them goes first.
    const session = `${server.sessionsDir}/${S1}`
    await fs.mkdir(session, { recursive: true })
    await fs.writeFile(`${session}/session.json`, JSON.stringify({ sessionId: S1, startedAt: '2026-11-29T09:00:00.000Z' }))
    await fs.writeFile(`${session}/kf-00000.jpg`, 'a photograph of a room')
    const withdrawn = await server.request('DELETE', `/sessions/${S1}`)
    assertEquals(withdrawn.status, 200, why('DELETE /sessions/:id'))
    assertFalse(await exists(session))
    assertEquals((await heldMaps(server)).vpsMaps.map((item) => item.revisionId), [rev(2)])
    assertFalse(await exists(mapFolder(server, PLACE, rev(1))))

    // A Place with no scans and a map a job is working on: kept, and the job is named.
    await placeTokens(server, 'proj-empty')
    await setWorldJobs(server, [{ jobId: 'job-register-4', type: 'vps-map-register', status: 'processing', payload: { revisionId: rev(4) } }], 'proj-empty')
    const busy = await server.request('DELETE', '/projects/proj-empty')
    assertEquals(busy.status, 409, why('a running job keeps the Place'))
    assertEquals(busy.json<{ code: string; jobs: unknown }>().jobs, [{ jobId: 'job-register-4', type: 'vps-map-register' }])
    assert((await registry(server)).some((item) => item.projectId === 'proj-empty'))
    assert(await exists(mapFolder(server, 'proj-empty', rev(4))))

    await setWorldJobs(server, [{ jobId: 'job-register-4', type: 'vps-map-register', status: 'completed', payload: { revisionId: rev(4) } }], 'proj-empty')
    const gone = await server.request('DELETE', '/projects/proj-empty')
    assertEquals(gone.status, 200, why('DELETE /projects/:id'))
    assertFalse((await registry(server)).some((item) => item.projectId === 'proj-empty'), 'the records went with the Place')
    assertFalse(await exists(`${server.scansDir}/projects/proj-empty`), 'and every map file and partial download with its folder')

    // A merge: the merged-away Place's maps do not move to the target; they go with it, and the target's stay.
    const merged = await server.post(`/projects/${PLACE}/merge`, { sourceProjectId: 'proj-src' })
    assertEquals(merged.status, 200, why('the merge'))
    assertFalse((await registry(server)).some((item) => item.projectId === 'proj-src'))
    assertFalse(await exists(mapFolder(server, 'proj-src', rev(3))))
    assertEquals((await heldMaps(server)).vpsMaps.map((item) => item.revisionId), [rev(2)])
    assert(await exists(mapFolder(server, PLACE, rev(2))))
  } finally {
    await server.stop()
  }
})
