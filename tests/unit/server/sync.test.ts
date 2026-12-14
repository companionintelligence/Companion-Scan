/**
 * Drift guards for the classic (non-module) scripts that cannot import
 * shared/ constants and therefore keep hand-mirrored literal copies:
 *
 *   - public/test-fixtures/xr8-mock.js mirrors 4 of src/shared/cv-palette.ts's
 *     8 CV_PALETTE colours (its "keep in sync" comment, xr8-mock.js:19).
 *   - public/sw.js mirrors src/shared/storage-keys.ts's offline-queue DB
 *     name, cache name, and Background Sync tag.
 *
 * Both fixtures are read as text and their literals regex-extracted, in the
 * same spirit as scripts/generate-cv-images.mjs / generate-test-homes.mjs
 * reading src/shared/test-homes.ts — except here the fixture is the thing
 * being checked FOR drift, not the thing generating output.
 *
 *   node --test sync.test.ts
 */
import { assertEquals, assertMatch } from './assert.ts'
import { CV_PALETTE } from '../../../src/shared/cv-palette.ts'
import {
  OFFLINE_QUEUE_DB_NAME,
  SW_CACHE_NAME,
  SW_SYNC_TAG,
} from '../../../src/shared/storage-keys.ts'
import { QUEUED_OFFLINE_HEADER, isQueuedOffline } from '../../../src/shared/offline-queue.ts'
import { CROP_FIELD_PREFIX } from '../../../src/shared/scan-crops.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

// Anchored at the repo root rather than at this module, so call sites stay
// repo-relative and moving this file is a one-line change here instead of a
// silent NotFound in every test that reads a source file.
const REPO_ROOT = new URL('../../../', import.meta.url)

async function readRepoFile(relativePath: string): Promise<string> {
  return await fs.readFile(new URL(relativePath, REPO_ROOT), 'utf8')
}

// ─── CV palette sync (xr8-mock.js ↔ cv-palette.ts) ─────────────────────────

test('xr8-mock.js: every SCENE_OBJECTS colour matches CV_PALETTE for its label', async () => {
  const src = await readRepoFile('./public/test-fixtures/xr8-mock.js')

  // Matches entries like: { label: 'sofa', color: 'rgb(255,109,0)', ... }
  const entryPattern = /\{\s*label:\s*'([a-z]+)',\s*color:\s*'rgb\((\d+),\s*(\d+),\s*(\d+)\)'/g
  const found = [...src.matchAll(entryPattern)]

  // If the fixture is ever rewritten such that this pattern no longer
  // matches, fail loudly instead of silently checking zero entries.
  if (found.length === 0) {
    throw new Error(
      'sync.test.ts could not find any SCENE_OBJECTS colour entries in ' +
        'xr8-mock.js — the fixture format changed; update the regex in ' +
        'sync.test.ts to match.',
    )
  }

  for (const [, label, r, g, b] of found) {
    const paletteEntry = CV_PALETTE.find((p) => p.label === label)
    if (!paletteEntry) {
      throw new Error(
        `xr8-mock.js SCENE_OBJECTS has a '${label}' entry with no matching ` +
          `CV_PALETTE label in src/shared/cv-palette.ts`,
      )
    }
    const mockRgb = [Number(r), Number(g), Number(b)]
    assertEquals(
      mockRgb,
      paletteEntry.rgb,
      `xr8-mock.js '${label}' colour rgb(${mockRgb.join(',')}) no longer matches ` +
        `CV_PALETTE's rgb(${paletteEntry.rgb.join(',')}) — update xr8-mock.js:43-46 ` +
        `to match src/shared/cv-palette.ts`,
    )
  }
})

// ─── Service-worker literal sync (sw.js ↔ storage-keys.ts) ─────────────────

function extractSingleQuoted(src: string, pattern: RegExp, what: string): string {
  const m = src.match(pattern)
  if (!m) {
    throw new Error(
      `sync.test.ts could not find ${what} in public/sw.js — the file ` +
        `changed shape; update the regex in sync.test.ts to match.`,
    )
  }
  return m[1]
}

test('sw.js: CACHE_VERSION matches SW_CACHE_NAME', async () => {
  const src = await readRepoFile('./public/sw.js')
  const cacheVersion = extractSingleQuoted(src, /const CACHE_VERSION = '([^']+)'/, 'CACHE_VERSION')
  assertEquals(cacheVersion, SW_CACHE_NAME)
})

test('sw.js: QUEUE_DB matches OFFLINE_QUEUE_DB_NAME', async () => {
  const src = await readRepoFile('./public/sw.js')
  const queueDb = extractSingleQuoted(src, /const QUEUE_DB = '([^']+)'/, 'QUEUE_DB')
  assertEquals(queueDb, OFFLINE_QUEUE_DB_NAME)
})

test('sw.js: CROP_FIELD_PREFIX matches the prefix of the photo parts of a scan upload', async () => {
  const src = await readRepoFile('./public/sw.js')
  assertEquals(extractSingleQuoted(src, /const CROP_FIELD_PREFIX = '([^']+)'/, 'CROP_FIELD_PREFIX'), CROP_FIELD_PREFIX)
})

test('sw.js: both Background Sync tag occurrences match SW_SYNC_TAG', async () => {
  const src = await readRepoFile('./public/sw.js')

  const listenerTag = extractSingleQuoted(
    src,
    /event\.tag === '([^']+)'/,
    "the 'sync' event listener's tag check",
  )
  const registerTag = extractSingleQuoted(
    src,
    /self\.registration\.sync\.register\('([^']+)'\)/,
    'registerFlushSync()\'s sync.register(...) call',
  )

  assertEquals(listenerTag, SW_SYNC_TAG, "sw.js's sync-event tag check drifted from SW_SYNC_TAG")
  assertEquals(registerTag, SW_SYNC_TAG, "sw.js's sync.register(...) call drifted from SW_SYNC_TAG")
})

// ─── pwa.ts / sw.js sync-tag pair ───────────────────────────────────────────

test('pwa.ts: imports SW_SYNC_TAG (no re-typed literal) and it matches sw.js', async () => {
  const pwaSrc = await readRepoFile('./src/pwa.ts')

  // src/pwa.ts is a real ES module — it must import the shared constant
  // rather than keep its own copy of 'companion-scan-flush'. Assert the
  // import exists...
  assertMatch(
    pwaSrc,
    /import\s*\{[^}]*\bSW_SYNC_TAG\b[^}]*\}\s*from\s*['"]\.\/shared\/storage-keys['"]/,
    'src/pwa.ts must import SW_SYNC_TAG from ./shared/storage-keys instead of ' +
      'hardcoding the Background Sync tag',
  )
  // ...and that it's actually used (not just imported and ignored), and no
  // duplicate literal snuck back in.
  assertMatch(pwaSrc, /\.register\(SW_SYNC_TAG\)/, 'src/pwa.ts must call .register(SW_SYNC_TAG)')
  assertEquals(
    pwaSrc.includes(`'${SW_SYNC_TAG}'`),
    false,
    'src/pwa.ts must not re-type the Background Sync tag as a literal',
  )

  // Because pwa.ts's sync tag is definitionally SW_SYNC_TAG (via the import
  // just verified), the pair pwa.ts/sw.js is equal iff SW_SYNC_TAG equals
  // sw.js's literal — already asserted above, re-checked here so this test
  // stands alone as the "the pair that must stay equal" guard.
  const swSrc = await readRepoFile('./public/sw.js')
  const swTag = extractSingleQuoted(
    swSrc,
    /self\.registration\.sync\.register\('([^']+)'\)/,
    "sw.js's registerFlushSync() sync tag",
  )
  assertEquals(SW_SYNC_TAG, swTag, "src/pwa.ts's sync tag (via SW_SYNC_TAG) must equal public/sw.js's sync tag")
})

test('sw.js: the queued-offline header matches QUEUED_OFFLINE_HEADER', async () => {
  const src = await readRepoFile('./public/sw.js')

  // The synthesized queue response is 202, which is inside 2xx — so this
  // header is the only signal separating "queued" from "delivered". If the
  // literal drifts from the constant, every caller silently reads a queued
  // write as a successful one again, which is the bug this guards.
  const found = [...src.matchAll(/'(X-Companion-[A-Za-z-]+)':\s*'1'/g)].map((m) => m[1])

  assertEquals(found.length > 0, true, 'sw.js should still set a queued-offline header')
  for (const header of found) {
    assertEquals(header, QUEUED_OFFLINE_HEADER)
  }
})

// ─── Queued-offline predicate (offline-queue.ts ↔ the response sw.js builds) ──

test('isQueuedOffline: a queued 202 is recognised despite resp.ok being true', () => {
  // Byte-for-byte the response public/sw.js synthesizes in networkOrQueue().
  const queued = new Response(
    JSON.stringify({ ok: false, queuedOffline: true, queueId: 'x', message: 'Saved offline' }),
    { status: 202, headers: { 'Content-Type': 'application/json', [QUEUED_OFFLINE_HEADER]: '1' } },
  )

  // The trap this predicate exists for: the queued response IS ok.
  assertEquals(queued.ok, true)
  assertEquals(isQueuedOffline(queued), true)
})

test('isQueuedOffline: a real server response is not mistaken for a queued one', () => {
  const delivered = new Response(JSON.stringify({ filename: 'scan.glb' }), { status: 200 })
  assertEquals(isQueuedOffline(delivered), false)

  // A failure is not "queued" either — it has no durable copy behind it.
  assertEquals(isQueuedOffline(new Response('nope', { status: 500 })), false)
})

// ─── prompt.ts parity (root ↔ src/inference/) ──────────────────────────────
// server-side code (inference.ts) imports the root copy; browser/on-device code
// (resolver.ts, webgpu.worker.ts, router.ts's server.ts) imports the
// src/inference/ copy. Each file's own header comment explains why the split
// exists and is allowed to differ; everything past that header must stay
// byte-identical by hand — this is the check that would have caught it not
// staying that way.

test('prompt.ts: root and src/inference/ copies match past their header comments', async () => {
  const stripHeader = (src: string) => src.replace(/^\/\*\*[\s\S]*?\*\/\s*/, '')

  const root = await readRepoFile('./server/prompt.ts')
  const inference = await readRepoFile('./src/inference/prompt.ts')

  assertEquals(
    stripHeader(inference),
    stripHeader(root),
    'prompt.ts and src/inference/prompt.ts have drifted — every export ' +
      '(CORE_LABELS, SPATIAL_DETECTION_PROMPT, DESCRIBE_PROMPT, describePrompt, cleanLabelHint, RawObjectFacts, ' +
      'RawDetection, parseDetections, normalizeDetections, parseDescription, and their private helpers) must stay ' +
      'identical between the two copies; only the header doc-comment may differ.',
  )
})

test('prompt.ts: an /infer reply with attributes survives the client\'s second pass unchanged', async () => {
  // The browser client runs normalizeDetections again on the array /infer returns (src/inference/server.ts), so an
  // attribute the server copy keeps and the client copy dropped would never reach the scanner.
  const server = await import('../../../server/prompt.ts')
  const client = await import('../../../src/inference/prompt.ts')
  const reply = server.parseDetections(JSON.stringify([
    { label: 'sofa', bbox: [0.1, 0.2, 0.6, 0.7], confidence: 0.9, description: 'grey sofa', attributes: { name: 'grey sofa', colors: ['grey'], mass: '45 kg' } },
    { label: 'lamp', bbox: [0.7, 0.1, 0.8, 0.5], confidence: 0.8, description: 'lamp' },
  ]))
  const again = client.normalizeDetections(JSON.parse(JSON.stringify(reply)))
  assertEquals(again, reply)
  assertEquals(again[0]?.attributes, { name: 'grey sofa', colors: ['grey'], mass: '45 kg' })
  // A describe reply (one object, bbox [0, 0, 1, 1]) also survives it while its confidence is at the client's floor.
  const described = server.parseDescription(JSON.stringify({ label: 'chair', confidence: 0.5, name: 'black chair' }))!
  assertEquals(client.normalizeDetections([JSON.parse(JSON.stringify(described))]), [described])
})
