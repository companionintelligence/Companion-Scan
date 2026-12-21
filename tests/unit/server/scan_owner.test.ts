/**
 * scan_owner.test.ts — who made a capture session or a scan (server/scan_owner.ts, LOGIN-08): the owner a signed-in
 * request records, the upload sidecar it is stored in, and the `?mine=1` filter. Run: node --test scan_owner.test.ts
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isAnotherAccounts, isAnotherAccountsWalk, isOwnedBy, OWNER_KEY, ownerFromRecord, ownerOf, recordSessionOwner, wantsOwnOnly, withOwner } from '../../../server/scan_owner.ts'
import { sanitiseUploadMetadata } from '../../../server/world/patch_validate.ts'
import { assertEquals } from './assert.ts'

const OWNER = { sub: 'portal-user-1', email: 'owner@example.com' }

test('ownerOf: the Portal user id and email of a signed-in request, nothing else; none without a session', () => {
  assertEquals(ownerOf({ sub: 'portal-user-1', email: 'owner@example.com', name: 'O', exp: 1, sid: 's', via: 'portal-device' } as never), OWNER)
  assertEquals(ownerOf(null), null)
  assertEquals(ownerOf(undefined), null)
})

test('ownerFromRecord: a well-formed owner, else none', () => {
  assertEquals(ownerFromRecord({ owner: { ...OWNER, extra: 1 } }), OWNER)
  for (const record of [{}, { owner: null }, { owner: 'x' }, { owner: [] }, { owner: { sub: '', email: 'e' } }, { owner: { sub: 's' } }, null, undefined]) {
    assertEquals(ownerFromRecord(record as never), null, JSON.stringify(record))
  }
})

test("withOwner: the signed-in uploader's owner goes in; one the client sent never stays", () => {
  assertEquals(JSON.parse(withOwner('{"scanName":"Kitchen"}', OWNER)!), { scanName: 'Kitchen', owner: OWNER })
  assertEquals(JSON.parse(withOwner('{"owner":{"sub":"forged","email":"x@y.z"},"a":1}', OWNER)!), { a: 1, owner: OWNER }, 'replaced')
  assertEquals(JSON.parse(withOwner('{"owner":{"sub":"forged","email":"x@y.z"},"a":1}', null)!), { a: 1 }, 'dropped with no uploader')
  // JSON may spell the key with an escape; it is still the key once parsed.
  assertEquals(JSON.parse(withOwner('{"\\u006fwner":{"sub":"forged","email":"x@y.z"}}', null)!), {}, 'an escaped key')
  assertEquals(withOwner(null, OWNER), JSON.stringify({ [OWNER_KEY]: OWNER }), 'no sidecar: one of the owner alone')
  assertEquals(withOwner(null, null), null, 'no sidecar and no owner: none, as before')
})

test('withOwner: with nothing to add or drop the text is kept byte for byte, as is one that is not a JSON object', () => {
  const sent = '{ "scanName" : "Kitchen",\n  "detectionCount": 3 }'
  assertEquals(withOwner(sent, null), sent)
  for (const other of ['not json', '[1,2]', 'null', '"text"', '']) {
    assertEquals(withOwner(other, null), other, `${JSON.stringify(other)} with sign-in off`)
  }
})

test('withOwner: a signed-in upload records its owner whatever its metadata; text that is not a JSON object becomes the owner alone', () => {
  // Nothing reads such text (main.ts readScanMeta reads it as {}), so it held no facts to keep.
  for (const other of ['not json', '{"scanName": "Kitch', '﻿{"scanName":"Kitchen"}', '[1,2]', 'null', '"text"', '']) {
    assertEquals(withOwner(other, OWNER), JSON.stringify({ [OWNER_KEY]: OWNER }), JSON.stringify(other))
  }
})

test('withOwner after the upload sanitiser: the owner goes in whatever the metadata, and nothing else the sanitiser decided changes', () => {
  // What /upload-scan stores: withOwner(sanitiseUploadMetadata(metadata).metadata, owner) (tests/unit/node/stitch_wiring.test.ts).
  for (const raw of ['x', '{"scanName": "Kitch', '﻿{"scanName":"Kitchen"}', '[1,2]', 'null', '{"scanName":"Kitchen"}']) {
    const sanitised = sanitiseUploadMetadata(raw).metadata
    assertEquals(ownerFromRecord(JSON.parse(withOwner(sanitised, OWNER)!) as Record<string, unknown>), OWNER, JSON.stringify(raw))
    assertEquals(withOwner(sanitised, null), sanitised, `${JSON.stringify(raw)} with sign-in off: as the sanitiser left it`)
  }
  // A transform the sanitiser set aside stays set aside, its flag stays the server's, and the client's owner goes.
  const sent = { scanName: 'Kitchen', projectTransform: [1, 2, 3], projectTransformRejected: { message: 'forged' }, owner: { sub: 'forged', email: 'x@y.z' } }
  const sanitised = JSON.parse(sanitiseUploadMetadata(JSON.stringify(sent)).metadata) as Record<string, unknown>
  const stored = JSON.parse(withOwner(JSON.stringify(sanitised), OWNER)!) as Record<string, unknown>
  assertEquals(stored['owner'], OWNER)
  delete stored['owner']
  delete sanitised['owner']
  assertEquals(stored, sanitised)
  assertEquals(stored['projectTransform'], null)
})

test("recordSessionOwner: writes the owner into the session's record, keeping the rest; false with no record", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'scan-owner-'))
  try {
    await fs.writeFile(join(dir, 'session.json'), JSON.stringify({ sessionId: 'sess-1', keyframeCount: 4 }))
    assertEquals(await recordSessionOwner(dir, OWNER), true)
    assertEquals(JSON.parse(await fs.readFile(join(dir, 'session.json'), 'utf8')), { sessionId: 'sess-1', keyframeCount: 4, owner: OWNER })
    await fs.writeFile(join(dir, 'session.json'), '[]')
    assertEquals(await recordSessionOwner(dir, OWNER), false, 'not a record')
    assertEquals(await recordSessionOwner(join(dir, 'missing'), OWNER), false, 'no record')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('mine: only ?mine=1 or true asks for it; a record is the caller\'s by Portal user id, and an unowned one is nobody\'s', () => {
  assertEquals(wantsOwnOnly('1'), true)
  assertEquals(wantsOwnOnly('true'), true)
  for (const value of [undefined, '', '0', 'false', 'yes']) assertEquals(wantsOwnOnly(value), false, String(value))
  assertEquals(isOwnedBy(OWNER, { sub: 'portal-user-1', email: 'changed@example.com' }), true, 'the same person after an email change')
  assertEquals(isOwnedBy(OWNER, { sub: 'portal-user-2', email: 'owner@example.com' }), false, 'another person with the same email')
  assertEquals(isOwnedBy(null, OWNER), false, 'a record from before owners, or from an open install')
  assertEquals(isOwnedBy(OWNER, null), false, 'a caller with no session owns nothing')
})

test('isAnotherAccounts: a record that names an owner is that account\'s alone; one that names none is no other account\'s', () => {
  const other = { sub: 'portal-user-2', email: 'other@example.com' }
  assertEquals(isAnotherAccounts({ owner: OWNER }, other), true)
  assertEquals(isAnotherAccounts({ owner: OWNER }, null), true, 'a caller with no session')
  assertEquals(isAnotherAccounts({ owner: OWNER }, { ...OWNER, email: 'changed@example.com' }), false, 'the same person')
  assertEquals(isAnotherAccounts({ owner: { sub: '' } }, OWNER), true, 'an owner that is not well formed is nobody\'s to use')
  for (const record of [{}, { sessionId: 'sess-1' }, null, undefined]) {
    assertEquals(isAnotherAccounts(record, other), false, JSON.stringify(record))
  }
})

test('isAnotherAccountsWalk: a walk is not the scan\'s when the scan\'s own sidecar records another account', () => {
  const other = { sub: 'portal-user-2', email: 'other@example.com' }
  assertEquals(isAnotherAccountsWalk({ owner: other }, { owner: OWNER }), true, 'an upload naming another account\'s walk')
  assertEquals(isAnotherAccountsWalk({ owner: OWNER }, { owner: { ...OWNER, email: 'changed@example.com' } }), false, 'the same person')
  assertEquals(isAnotherAccountsWalk({ owner: other }, { owner: { sub: '' } }), true, 'a walk whose owner is not well formed')
  assertEquals(isAnotherAccountsWalk({ owner: other }, { sessionId: 'sess-1' }), false, 'a walk that records no account')
  assertEquals(isAnotherAccountsWalk({ owner: other }, null), false, 'a walk whose record cannot be read')
  // A sidecar that records no account, or none that is well formed, can be any walk's: a walk's model, an older upload.
  for (const scan of [{}, { owner: { sub: '' } }, null]) {
    assertEquals(isAnotherAccountsWalk(scan, { owner: OWNER }), false, JSON.stringify(scan))
  }
})
