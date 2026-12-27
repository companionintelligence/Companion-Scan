/**
 * Two Places on disk, for the assist read tests (assist_route.test.ts, subsystems/scan-assist/test/): each with its own
 * world and member tokens, one with scans, Things and jobs that carry everything an assist reply must not.
 */
import * as fs from 'node:fs/promises'
import { TEST_EMAIL } from './server_core_harness.ts'
import { BAD_COLMAP, BAD_LINGBOT, GOOD_SUMMARY } from './capture_review_fixtures.ts'

export type AssistDirs = { root: string; scansDir: string; sessionsDir: string; worldsDir: string; projectsFile: string }

export const ROLES = ['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const
export type Role = (typeof ROLES)[number]

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const tokensFrom = (start: number) =>
  Object.fromEntries(ROLES.map((role, i) => [role, `${role}-${uuid(start + i)}`])) as Record<Role, string>

/** The member tokens of Place A's world, of Place B's, of the default world and of Unassigned's world. */
export const TOKENS_A = tokensFrom(100)
export const TOKENS_B = tokensFrom(200)
export const TOKENS_DEFAULT = tokensFrom(300)
export const TOKENS_UNASSIGNED = tokensFrom(500)
export const REVOKED_VIEWER_A = `viewer-${uuid(400)}`
export const EXPIRED_VIEWER_A = `viewer-${uuid(401)}`
/** A legacy agent key of Place A: a viewer member that expires, made for one agent (server/world/world_members.ts). */
export const AGENT_KEY_A = `viewer-${uuid(403)}`
/** The viewer of a world that has a projectId and is not that project's own world. */
export const VIEWER_OF_A_COPY = `viewer-${uuid(402)}`

export const PROJECT_A = 'proj-1700000000001'
export const PROJECT_B = 'proj-1700000000002'
/** A Place in the registry whose world has never been built. */
export const PROJECT_UNBUILT = 'proj-1700000000003'
export const SLUG_A = `project-${PROJECT_A}`
export const SLUG_B = `project-${PROJECT_B}`
/** Unassigned's own world: the walks nobody filed in a Place (DEFAULT_PROJECT, server/main.ts). */
export const SLUG_UNASSIGNED = 'project-proj-default'

/** Place A's stored address, and the name the scanner saves for a Place there (composeProjectName, src/main.ts). */
export const ADDRESS_A = '221B Baker Street'
export const PLACE_NAME_A = `${ADDRESS_A}-Flat`
/** Place B's, which only the registry holds. */
export const ADDRESS_B = '9 Elsewhere Road, Townsville'

/** Strings that sit in the fixtures and must appear in no reply, in any case. */
export const MUST_NOT_LEAK = [
  ...Object.values(TOKENS_A).filter((token) => !token.startsWith('viewer-')),
  ...Object.values(TOKENS_B),
  ...Object.values(TOKENS_DEFAULT),
  ...Object.values(TOKENS_UNASSIGNED),
  REVOKED_VIEWER_A,
  TOKENS_A.viewer,
  ADDRESS_A,
  ADDRESS_A.toLowerCase(),
  ADDRESS_B,
  PLACE_NAME_A,
  '51.523',
  '-0.158',
  '/srv/scan',
  'gpu-box.tail1234.ts.net',
  '10.1.2.3',
  'sk-live-abcdefghijklmnop',
  'owner@example.com',
  'PRIVATE-COMMENT',
  'PRIVATE-NOTE',
  'DESCRIPTION-OF-A-PHOTO',
  '/scans/10_good.glb',
  'Basement of Place B',
]

const AT = '2026-11-20T10:00:00.000Z'
const json = (path: string, value: unknown) => fs.writeFile(path, JSON.stringify(value))

const members = (tokens: Record<Role, string>) =>
  ROLES.map((role) => ({ memberId: `member-${tokens[role].slice(-12)}-${role}`, role, token: tokens[role],
    createdBy: { sub: 'assist-owner', email: TEST_EMAIL }, accountLink: true, createdAt: AT, expiresAt: null as string | null, revokedAt: null as string | null }))

const geoPose = { lat: 51.523, lng: -0.158, altitudeM: 30, bearing: 0, accuracyM: 5, address: '221B Baker Street', displayAddress: '221B Baker Street' }

function row(base: string, projectId: string, extra: Record<string, unknown> = {}) {
  return {
    scanId: `scan-${base}`, projectId, sessionId: null, filename: `${base}.glb`, name: base,
    glbUrl: `/scans/${base}.glb`, metadataUrl: `/scans/${base}.json`, geoPose, localToWorld: [], accuracyM: 5,
    geoDistanceM: 1, capturedAt: AT, pointCount: 10, detectionCount: 0, layerIndex: [], status: 'ready', ...extra,
  }
}

function job(jobId: string, type: string, status: string, scanId: string | undefined, extra: Record<string, unknown> = {}) {
  return { jobId, worldId: 'world-x', type, status, ...(scanId ? { scanId } : {}), capabilities: [], createdAt: AT, updatedAt: AT, ...extra }
}

function world(slug: string, projectId: string | null, name: string, tokens: Record<Role, string>, extra: Record<string, unknown> = {}) {
  return {
    worldId: `world-${slug}`, name, shareSlug: slug, projectId, originGeoPose: geoPose,
    localFrame: { type: 'ENU_Y_UP', origin: geoPose, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    scans: [], things: [], thingObservations: [], members: members(tokens), comments: [], jobs: [], editPatches: [],
    createdAt: AT, updatedAt: AT, ...extra,
  }
}

const thing = (thingId: string, label: string, extra: Record<string, unknown> = {}) => ({
  thingId, worldId: 'world-x', projectId: PROJECT_A, canonicalLabel: label, representativeTargetId: `${thingId}-target`,
  position: { x: 1.23456, y: 0, z: -2 }, firstSeenScanId: 'scan-10_good', lastSeenScanId: 'scan-10_good',
  observationIds: [], createdAt: AT, updatedAt: AT, origin: 'matcher', ...extra,
})

const observation = (thingId: string, scanId: string, confidence = 0.9) => ({
  observationId: `${thingId}-${scanId}`, thingId, scanId, sessionId: null, targetId: `${thingId}-target`,
  label: 'raw', canonicalLabel: 'raw', confidence, worldPos: { x: 0, y: 0, z: 0 }, observedAt: AT, origin: 'matcher',
})

async function scan(dirs: AssistDirs, base: string, sidecar: Record<string, unknown>) {
  await fs.writeFile(`${dirs.scansDir}/${base}.glb`, 'glb')
  await json(`${dirs.scansDir}/${base}.json`, sidecar)
}

async function session(dirs: AssistDirs, sessionId: string, frames: number, files: Record<string, unknown> = {}) {
  const dir = `${dirs.sessionsDir}/${sessionId}`
  await fs.mkdir(dir, { recursive: true })
  await json(`${dir}/session.json`, { sessionId, startedAt: AT, keyframeCount: frames })
  await fs.writeFile(`${dir}/keyframes.jsonl`, Array.from({ length: frames }, (_, index) => `${JSON.stringify({ index })}\n`).join(''))
  for (const [name, value] of Object.entries(files)) await json(`${dir}/${name}`, value)
}

export async function assistFixtures(dirs: AssistDirs): Promise<void> {
  await json(dirs.projectsFile, [PROJECT_A, PROJECT_B, PROJECT_UNBUILT].map((projectId, i) => ({
    projectId, name: i === 0 ? PLACE_NAME_A : `Place ${i + 1}`, address: projectId === PROJECT_B ? ADDRESS_B : ADDRESS_A,
    createdAt: 1, updatedAt: 1, floors: [],
  })))

  // 10_good: calibrated, one chair. 11_bad: judged unusable, with a skipped and a failed job.
  await scan(dirs, '10_good', {
    projectId: PROJECT_A, sessionId: 'sess-good', scaleKind: 'metric', qualitySummary: GOOD_SUMMARY,
    geoLat: 51.523, geoLng: -0.158, geoAddress: '221B Baker Street',
    detections: [
      { label: 'chair', confidence: 0.8, description: 'DESCRIPTION-OF-A-PHOTO', worldPos: { x: 0, y: 0, z: 0 }, imageUrl: '/scans/10_good.glb' },
      { label: 'chair', confidence: 0.9, worldPos: { x: 1, y: 0, z: 0 } },
    ],
  })
  await session(dirs, 'sess-good', 3)
  await scan(dirs, '11_bad', {
    projectId: PROJECT_A, sessionId: 'sess-bad', calibration: { scaleKind: 'arbitrary' },
    qualitySummary: { ...GOOD_SUMMARY, status: 'needs-rescan', recommendations: ['Scan again.'] },
  })
  await session(dirs, 'sess-bad', 0, {
    'colmap-poses.manifest.json': BAD_COLMAP,
    'lingbot-map.manifest.json': { ...BAD_LINGBOT, error: 'POST http://gpu-box.tail1234.ts.net:8123/run?token=abc failed for /srv/scan/sessions/sess-bad' },
  })
  // A row Place A's world still holds for a scan that is filed under Place B now.
  await scan(dirs, '12_moved', { projectId: PROJECT_B, scanName: 'Basement of Place B', detections: [{ label: 'safe', worldPos: { x: 0, y: 0, z: 0 } }] })
  await scan(dirs, '20_other', { projectId: PROJECT_B, scanName: 'Basement of Place B' })

  await json(`${dirs.worldsDir}/${SLUG_A}.json`, {
    ...world(SLUG_A, PROJECT_A, PLACE_NAME_A, TOKENS_A, {
      scans: [
        row('10_good', PROJECT_A, { name: `${PLACE_NAME_A} scan`, scaleKind: 'metric', calibrationStatus: 'verified' }),
        // A name carried over from Place B, and the same address typed in another case.
        row('11_bad', PROJECT_A, { name: `${ADDRESS_B}-Attic, ${ADDRESS_A.toLowerCase()}`, scaleKind: 'arbitrary', status: 'needs-rescan' }),
        row('12_moved', PROJECT_A, { name: 'Basement of Place B' }),
      ],
      things: [
        thing('thing-chair', 'chair'),
        thing('thing-mixed', 'table'),
        thing('thing-gone', 'Basement of Place B'),
        thing('thing-cleared', 'lamp'),
      ],
      thingObservations: [
        observation('thing-chair', 'scan-10_good'),
        observation('thing-mixed', 'scan-10_good', 0.4),
        observation('thing-mixed', 'scan-11_bad', 0.7),
        observation('thing-gone', 'scan-12_moved'),
        observation('thing-cleared', 'scan-10_good'),
      ],
      comments: [{ commentId: 'c', worldId: 'w', body: 'PRIVATE-COMMENT', actorId: 'a', actorRole: 'owner', createdAt: AT }],
      editPatches: [
        { patchId: 'p1', worldId: 'w', targetId: 'thing-chair', scope: 'thing', label: 'armchair', notes: 'PRIVATE-NOTE' },
        { patchId: 'p2', worldId: 'w', targetId: 'thing-cleared', scope: 'thing', label: 'heirloom' },
        { patchId: 'p3', worldId: 'w', targetId: 'thing-cleared', scope: 'thing', label: null },
      ],
      jobs: [
        job('job-skip', 'panoptic-scan', 'completed', 'scan-11_bad', {
          result: 'Panoptic scan skipped: set PANOPTIC_PYTHON',
          artifacts: [{ type: 'panoptic-skip', label: 'Setup required', url: '/scans/10_good.glb', metadata: { reason: 'no venv at /srv/scan/venv/bin/python', remediation: 'Set PANOPTIC_PYTHON.' } }],
        }),
        job('job-fail', 'memory-push', 'failed', 'scan-11_bad', {
          error: `401 from https://gpu-box.tail1234.ts.net/v1/events (Bearer sk-live-abcdefghijklmnop, ${TOKENS_A.owner}) at 10.1.2.3:3000, contact owner@example.com`,
        }),
        job('job-noop', 'semantic-pass', 'completed', 'scan-10_good', { result: 'No-op: no semantic pass ran. This job has no worker yet.' }),
        job('job-done', 'colmap-poses', 'completed', 'scan-10_good', { result: 'COLMAP registered 30 image(s)' }),
        job('job-moved', 'splat-train', 'failed', 'scan-12_moved', { error: 'Basement of Place B' }),
        job('job-world', 'export-world', 'completed', undefined, { result: 'World export written.' }),
      ],
    }),
    members: [
      ...members(TOKENS_A),
      { memberId: 'revoked', role: 'viewer', token: REVOKED_VIEWER_A, createdAt: AT, revokedAt: AT },
      { memberId: 'expired', role: 'viewer', token: EXPIRED_VIEWER_A, createdAt: AT, expiresAt: '2020-01-01T00:00:00.000Z' },
      { memberId: 'agent-key', createdBy: { sub: 'assistant', email: TEST_EMAIL }, role: 'viewer', token: AGENT_KEY_A, createdAt: AT, expiresAt: '2999-01-01T00:00:00.000Z', label: 'An assistant' },
    ],
  })
  await json(`${dirs.worldsDir}/${SLUG_B}.json`, world(SLUG_B, PROJECT_B, 'Basement of Place B', TOKENS_B, {
    scans: [row('20_other', PROJECT_B), row('12_moved', PROJECT_B)],
    jobs: [job('job-b', 'floor-plan', 'failed', 'scan-20_other', { error: 'Basement of Place B' })],
  }))
  await json(`${dirs.worldsDir}/default.json`, world('default', null, 'Default World Scan', TOKENS_DEFAULT, {
    jobs: [
      job('job-opt', 'optimize-scan', 'failed', undefined, { payload: { filename: '11_bad.glb' }, error: 'out of memory' }),
      job('job-opt-other', 'optimize-scan', 'failed', undefined, { payload: { filename: '20_other.glb' }, error: 'Basement of Place B' }),
      job('job-default', 'export-world', 'completed', undefined, { result: 'Basement of Place B' }),
    ],
  }))
  await json(`${dirs.worldsDir}/${SLUG_UNASSIGNED}.json`, world(SLUG_UNASSIGNED, 'proj-default', 'Unassigned', TOKENS_UNASSIGNED))
  const copy = world('copy-of-a', PROJECT_A, 'Copy', TOKENS_B)
  await json(`${dirs.worldsDir}/copy-of-a.json`, { ...copy, members: [{ memberId: 'v', role: 'viewer', token: VIEWER_OF_A_COPY, createdAt: AT }] })
}

/** Every file under `dir`, with its content: to show that reads wrote nothing. */
export async function tree(dir: string, under = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await fs.readdir(`${dir}/${under}`, { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, { [`${path}/`]: '' }, await tree(dir, path))
    else out[path] = await fs.readFile(`${dir}/${path}`, 'utf8')
  }
  return out
}
