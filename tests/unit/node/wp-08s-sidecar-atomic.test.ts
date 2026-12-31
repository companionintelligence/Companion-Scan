/**
 * A scan's sidecar is rewritten whole by a rename, never in place (server/main.ts `writeJsonAtomic`).
 *
 * Why this is held by a test: a write in place truncates the file first, and a world read that lands in that gap sees an
 * empty sidecar, so a scan with no name, no Place and no account. The world refresh evicted such a scan, and the eviction
 * took its patches, comments and jobs with it: the verifier of the frame-identity package reproduced exactly that with a
 * 15 ms gap, and showed the same gap passes with a temporary file and a rename. A world now keeps the row of a scan whose
 * sidecar cannot be read (tests/unit/server/scan_record_unread.test.ts), whatever made it unreadable.
 * The behaviour itself is run by tests/unit/server/frame_generations_route.test.ts (the scan sent back and forth between two
 * Places while their worlds are read); this file keeps the writers from going back to the shape that loses records.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-08s-sidecar-atomic.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')

test('the atomic writer writes a temporary file beside the target and renames it over, and cleans up when it fails', () => {
  const start = main.indexOf('async function writeJsonAtomic(')
  assert.ok(start > 0, 'server/main.ts has writeJsonAtomic')
  const body = main.slice(start, main.indexOf('\n}\n', start))
  assert.match(body, /const tmp = `\$\{path\}\.\$\{crypto\.randomUUID\(\)\}\.tmp`/, 'a temporary name beside the target, unique per write, not ending in .json')
  assert.match(body, /await fs\.writeFile\(tmp, /)
  assert.match(body, /await replaceFile\(tmp, path\)/, 'the rename is the one step a reader can see')
  assert.match(body, /await fs\.rm\(tmp\)\.catch\(\(\) => \{\}\)/, 'a failed write leaves no temporary file behind')
  assert.match(body, /throw err/, 'and the failure is still the caller\'s')
})

test('every place that rewrites a scan sidecar goes through it', () => {
  // The six scan writers cover ingest, calibration, reassignment, merging, the consented Quest room and the street address.
  assert.equal(main.split('writeJsonAtomic(').length - 1, 16,
    'the definition, six scan writers, four Quest session or frame writers, one mask receipt, three walk records and the access upgrade')
  const prepare = main.slice(main.indexOf('async function prepareShareLinks('), main.indexOf('await prepareShareLinks()'))
  assert.match(prepare, /await withWorldLock\(slug,[^]*retireSharedLinks\(world\)[^]*await writeJsonAtomic\(path, world\)/,
    'the access upgrade saves the entire world under lock with the atomic writer')
  assert.match(main, /await writeJsonAtomic\(dir \+ '\/session\.json', \{ \.\.\.record, maskJobId: value\.jobId \}\)/,
    'pinning the mask job preserves the saved session and atomically adds its receipt')
  // A walk's record names its owner, so a read that lands in a write in place would find none (main.ts madeByAnotherAccount).
  assert.match(main, /await writeJsonAtomic\(`\$\{opts\.sessionDir\}\/session\.json`, \{\s*\.\.\.opts\.record,\s*source: STATION_DOME_SOURCE,/,
    'a station capture rewrites the walk record whole')
  assert.match(main, /record\['sync'\] = [^\n]+\n[^\n]+\n\s+\/\/ [^\n]+\n\s+await writeJsonAtomic\(`\$\{dir\}\/session\.json`, record\)/,
    'and so does a take\'s sync')
  assert.match(main, /withSessionRecordLock\(sessionId, async \(\) => \{\s*if \(await isSessionOpen\(sessionId\)\) return false\n\s+await writeJsonAtomic\(`\$\{SESSIONS_DIR\}\/\$\{sessionId\}\/session\.json`, record\)/,
    'a walk is opened with a whole record, and never over one that is there')
  assert.doesNotMatch(main, /fs\.writeFile\(`\$\{(opts\.sessionDir|dir)\}\/session\.json`/, 'no walk record is written in place there')
  assert.match(main,
    /writeJsonAtomic\(scanMetaPath\(scan\.filename\), \{\s*\.\.\.previous, sceneGraph: room, \.\.\.\(attach \? \{ roomMesh: mesh \} : \{\}\), \.\.\.boxes\?\.patch,\s*\}\)/,
    'attaching a room preserves the existing sidecar and atomically writes the map, optional mesh and reviewed boxes together')
  assert.equal(main.split('writeJsonAtomic(path, meta)').length - 1, 2, 'reassignment and merge stay atomic')
  assert.match(main, /writeJsonAtomic\(scanMetaPath\(filename\), meta\)/)
  assert.match(main, /writeJsonAtomic\(metaPath, withReplacedCalibration/)
  assert.match(main, /meta = JSON\.parse\(await fs\.readFile\(metaPath, 'utf8'\)\) as Record<string, unknown>\s+\} catch \(err\) \{\s+\/\/[^\n]+\n\s+if \(!isNotFound\(err\)\) throw err/,
    'and an alignment does not write its calibration over a sidecar it could not read')
  assert.match(main, /writeJsonAtomic\(recordPath, value\)/)
  assert.match(main, /writeJsonAtomic\(scanMetaPath\(filename\), value\)/)
  assert.match(main,
    /writeJsonAtomic\(scanMetaPath\(scan\.filename\), \{\s*\.\.\.previous,\s*geoAddress: found\.address,\s*geoDisplayAddress: found\.displayAddress,\s*geoAddressSource: source,\s*\}\)/,
    'naming a scan keeps the rest of its sidecar and writes the address atomically')
  assert.doesNotMatch(main, /fs\.writeFile\(scanMetaPath\(/, 'no sidecar is written in place through scanMetaPath')
  assert.doesNotMatch(main, /fs\.writeFile\((metaPath|path), JSON\.stringify\(meta/, 'nor through a path read from the scan directory')
})

test('a merge takes the frames\' photos before it removes the merged Place\'s folder, and a refused merge removes nothing', () => {
  const start = main.indexOf('const merged = await mutateProjects<{ target: ProjectRecord | null;')
  assert.ok(start > 0, 'server/main.ts has the merge\'s registry step')
  const merge = main.slice(start)
  const frames = merge.indexOf('placeMoves.mergeFrames(')
  const refused = merge.indexOf('if (mismatch) return')
  const removal = merge.indexOf('removePlaceMedia(PROJECT_MEDIA_DIR, sourceProjectId)')
  assert.ok(frames > 0 && refused > frames && removal > refused, 'mergeFrames (which copies the photos), then the refusal, then the removal')
  // The merged-away Place's visual maps (ADR 0018, wave 22 ticket 0004) are released from the worker after a refusal could
  // still keep everything, and before its folder goes with their files.
  const maps = merge.indexOf('releaseVpsMapsOfPlace(vpsMapDeletion, source)')
  assert.ok(maps > refused && removal > maps, 'the refusal, then the maps released, then the removal')
})
