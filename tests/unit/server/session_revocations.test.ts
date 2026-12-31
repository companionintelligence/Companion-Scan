/**
 * session_revocations.test.ts — signing out ends one session on this server, and the list of signed-out sessions
 * outlasts a restart (server/session_revocations.ts, LOGIN-06). Run: node --test session_revocations.test.ts
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { signSession, verifySession } from '../../../server/portal_auth.ts'
import {
  forgetSessionRevocations,
  isSessionRevoked,
  keepSessionRevocationsIn,
  MAX_REVOCATIONS,
  newSessionId,
  parseRevocations,
  revokeSession,
  SESSION_REVOCATIONS_FILE,
} from '../../../server/session_revocations.ts'
import { assert, assertEquals } from './assert.ts'

const SECRET = 'revocation-test-secret'
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600

async function scratch(): Promise<string> {
  return await fs.mkdtemp(join(tmpdir(), 'scan-revocations-'))
}

/** The ids the kept list holds, sorted, or null when it is not a list. */
async function keptIds(file: string): Promise<string[] | null> {
  return parseRevocations(await fs.readFile(file, 'utf8'))?.map(({ id }) => id).sort() ?? null
}

/** Runs `body` with console.warn collected rather than printed, and gives back what was warned. */
async function warningsOf(body: () => Promise<void>): Promise<string[]> {
  const warnings: string[] = []
  const warn = console.warn
  console.warn = (...line: unknown[]) => {
    warnings.push(line.map(String).join(' '))
  }
  try {
    await body()
  } finally {
    console.warn = warn
  }
  return warnings
}

/** Node's FileHandle prototype, whose methods every handle the module opens uses: a test makes one of them fail. */
async function fileHandlePrototype(dir: string): Promise<Record<'writeFile' | 'sync', (...args: unknown[]) => Promise<void>>> {
  const probe = await fs.open(join(dir, 'probe'), 'w')
  await probe.close()
  await fs.rm(join(dir, 'probe'))
  return Object.getPrototypeOf(probe)
}

test('a session id is 128 random bits, new each time', () => {
  const a = newSessionId()
  assert(/^[0-9a-f]{32}$/.test(a), a)
  assert(a !== newSessionId(), 'unique')
})

test('a signed-out session no longer verifies; another session of the same person still does', async () => {
  try {
    const mine = await signSession({ sub: 'u1', email: 'a@b.c', exp: inAnHour(), sid: 'sid-device' }, SECRET)
    const browser = await signSession({ sub: 'u1', email: 'a@b.c', exp: inAnHour(), sid: 'sid-browser' }, SECRET)
    assertEquals((await verifySession(mine, SECRET))?.sid, 'sid-device')
    await revokeSession('sid-device', inAnHour())
    assertEquals(await verifySession(mine, SECRET), null, 'signed out')
    assertEquals((await verifySession(browser, SECRET))?.sid, 'sid-browser', 'the other session is untouched')
    const old = await signSession({ sub: 'u1', email: 'a@b.c', exp: inAnHour() }, SECRET)
    assertEquals((await verifySession(old, SECRET))?.email, 'a@b.c', 'a session from before ids verifies as it did')
  } finally {
    forgetSessionRevocations()
  }
})

test('a session never claims to be a Portal token, and a session id must be a string', async () => {
  const portal = await signSession({ sub: 'u1', email: 'a@b.c', exp: inAnHour(), via: 'portal-device' }, SECRET)
  assertEquals(await verifySession(portal, SECRET), null)
  const numeric = await signSession({ sub: 'u1', email: 'a@b.c', exp: inAnHour(), sid: 7 } as never, SECRET)
  assertEquals(await verifySession(numeric, SECRET), null)
})

test('a session already past its expiry is not listed, and an empty id never is', async () => {
  try {
    await revokeSession('sid-old', Math.floor(Date.now() / 1000) - 1)
    await revokeSession('', inAnHour())
    assertEquals(isSessionRevoked('sid-old'), false)
    assertEquals(isSessionRevoked(''), false)
  } finally {
    forgetSessionRevocations()
  }
})

test('the list is kept in the worlds folder, its owner\'s alone, and read back after a restart', async () => {
  const dir = await scratch()
  try {
    assertEquals(await keepSessionRevocationsIn(dir), { note: null, warn: false }, 'no list yet')
    await revokeSession('sid-kept', inAnHour())
    const file = join(dir, SESSION_REVOCATIONS_FILE)
    const stat = await fs.stat(file)
    if (process.platform !== 'win32') assertEquals(stat.mode & 0o777, 0o600, 'mode 0600')
    assert(!SESSION_REVOCATIONS_FILE.endsWith('.json'), 'not named like a world file')
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file left')

    forgetSessionRevocations() // the restart
    assertEquals(isSessionRevoked('sid-kept'), false)
    const boot = await keepSessionRevocationsIn(dir)
    assertEquals(boot.warn, false)
    assert(boot.note?.includes('1 signed-out session'), String(boot.note))
    assertEquals(isSessionRevoked('sid-kept'), true, 'still signed out')
  } finally {
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a kept entry past its expiry is dropped when read, and a list that cannot be read is a warning', async () => {
  const dir = await scratch()
  try {
    const now = Date.now()
    const file = join(dir, SESSION_REVOCATIONS_FILE)
    await fs.writeFile(file, JSON.stringify({ v: 1, revoked: [{ id: 'live', exp: now / 1000 + 60 }, { id: 'over', exp: now / 1000 - 60 }, { id: 3, exp: 9e9 }] }))
    await keepSessionRevocationsIn(dir, now)
    assertEquals(isSessionRevoked('live'), true)
    assertEquals(isSessionRevoked('over'), false)
    forgetSessionRevocations()

    await fs.writeFile(file, '{ not json')
    const corrupt = await keepSessionRevocationsIn(dir)
    assertEquals(corrupt.warn, true)
    assert(corrupt.note?.includes('can use its session again'), String(corrupt.note))
  } finally {
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a list that is a link is not followed, which is a warning too', { skip: process.platform === 'win32' && 'not supported on Windows' }, async () => {
  const dir = await scratch()
  try {
    await fs.symlink(join(dir, 'elsewhere'), join(dir, SESSION_REVOCATIONS_FILE))
    assertEquals((await keepSessionRevocationsIn(dir)).warn, true)
  } finally {
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('parseRevocations: only a list this module wrote', () => {
  assertEquals(parseRevocations('[]'), null)
  assertEquals(parseRevocations('{"revoked":{}}'), null)
  assertEquals(parseRevocations('null'), null)
  assertEquals(parseRevocations('{"revoked":[null,{"id":"a","exp":9999999999}]}', 0), [{ id: 'a', exp: 9999999999 }])
})

test(`the list holds at most ${MAX_REVOCATIONS} entries, and the soonest to expire leave first`, async () => {
  try {
    const base = Math.floor(Date.now() / 1000) + 3600
    for (let i = 0; i <= MAX_REVOCATIONS; i++) await revokeSession(`sid-${i}`, base + i)
    assertEquals(isSessionRevoked('sid-0'), false, 'the one nearest its expiry left')
    assertEquals(isSessionRevoked('sid-1'), true)
    assertEquals(isSessionRevoked(`sid-${MAX_REVOCATIONS}`), true)
  } finally {
    forgetSessionRevocations()
  }
})

test('a kept list that cannot be read is never written over; the sign-outs made meanwhile join it once it can be read', async () => {
  const dir = await scratch()
  try {
    const file = join(dir, SESSION_REVOCATIONS_FILE)
    const damaged = `{"v":1,"revoked":[{"id":"old-a","exp":${inAnHour()}},{"id":"old-b"`
    await fs.writeFile(file, damaged)
    const boot = await keepSessionRevocationsIn(dir)
    assertEquals(boot.warn, true)
    assert(boot.note?.includes('left as it is') && boot.note.includes('can use its session again'), String(boot.note))

    const warned = await warningsOf(() => revokeSession('new-c', inAnHour()))
    assertEquals(isSessionRevoked('new-c'), true, 'signed out, in memory')
    assertEquals(await fs.readFile(file, 'utf8'), damaged, 'the list it could not read is as it was')
    assert(warned.some((line) => line.includes('Did not write') && line.includes('until a restart')), warned.join('\n'))
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file left')

    // Repaired while the server runs: the next sign-out reads it again, and keeps its sign-outs with the ones held meanwhile.
    await fs.writeFile(file, JSON.stringify({ v: 1, revoked: [{ id: 'old-a', exp: inAnHour() }, { id: 'old-b', exp: inAnHour() }] }))
    await revokeSession('new-d', inAnHour())
    assertEquals(await keptIds(file), ['new-c', 'new-d', 'old-a', 'old-b'])
    assertEquals(isSessionRevoked('old-a'), true, 'what the repaired list holds counts at once')

    forgetSessionRevocations() // the restart
    assertEquals(await keepSessionRevocationsIn(dir), { note: `4 signed-out session(s) stay signed out (${file}).`, warn: false })
    for (const id of ['old-a', 'old-b', 'new-c', 'new-d']) assertEquals(isSessionRevoked(id), true, id)
  } finally {
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a kept list that cannot be read and is then removed: the next sign-out writes what is held in memory', async () => {
  const dir = await scratch()
  try {
    const file = join(dir, SESSION_REVOCATIONS_FILE)
    await fs.writeFile(file, 'not a list')
    await keepSessionRevocationsIn(dir)
    await warningsOf(() => revokeSession('held', inAnHour()))
    await fs.rm(file)
    await revokeSession('after', inAnHour())
    assertEquals(await keptIds(file), ['after', 'held'])
  } finally {
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

// W3's case: the list once written by root, mode 0600, read by the server as another user. Root reads it anyway.
const unprivileged = process.platform !== 'win32' && process.getuid?.() !== 0
test('a list this user cannot open is not replaced by the next sign-out, so the restart after the fix brings it back', { skip: !unprivileged }, async () => {
  const dir = await scratch()
  const file = join(dir, SESSION_REVOCATIONS_FILE)
  try {
    await fs.writeFile(file, JSON.stringify({ v: 1, revoked: [{ id: 'old-a', exp: inAnHour() }, { id: 'old-b', exp: inAnHour() }] }))
    await fs.chmod(file, 0o000)
    const boot = await keepSessionRevocationsIn(dir)
    assertEquals(boot.warn, true)
    assert(boot.note?.includes('EACCES'), String(boot.note))
    await warningsOf(() => revokeSession('new-c', inAnHour()))

    await fs.chmod(file, 0o600) // the owner's fix
    assertEquals(await keptIds(file), ['old-a', 'old-b'], 'not replaced')
    forgetSessionRevocations() // and the restart
    await keepSessionRevocationsIn(dir)
    assertEquals(isSessionRevoked('old-a'), true)
    assertEquals(isSessionRevoked('old-b'), true)
    // As the warning said: a sign-out made while the list could not be read held until this restart.
    assertEquals(isSessionRevoked('new-c'), false)
  } finally {
    await fs.chmod(file, 0o600).catch(() => {})
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a write that fails part way leaves no temporary file, and the sign-out still holds', async () => {
  const dir = await scratch()
  const handles = await fileHandlePrototype(dir)
  const writeFile = handles.writeFile
  try {
    await keepSessionRevocationsIn(dir)
    // A full disk, after the temporary file was made.
    handles.writeFile = async () => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    const warned = await warningsOf(async () => {
      await revokeSession('sid-a', inAnHour())
      await revokeSession('sid-b', inAnHour())
    })
    handles.writeFile = writeFile
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file left')
    assert(warned.length === 2 && warned.every((line) => line.includes('ENOSPC')), warned.join('\n'))
    assertEquals(isSessionRevoked('sid-a'), true)
    await revokeSession('sid-c', inAnHour())
    assertEquals(await keptIds(join(dir, SESSION_REVOCATIONS_FILE)), ['sid-a', 'sid-b', 'sid-c'], 'the next write keeps them all')
  } finally {
    handles.writeFile = writeFile
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('the folder is synced after the list is put in place, so a sign-out outlasts a power cut', { skip: process.platform === 'win32' }, async () => {
  const dir = await scratch()
  const handles = await fileHandlePrototype(dir)
  const sync = handles.sync
  // fs.promises as kept_file.ts sees it: it calls open and rename by property, so the test can watch both. The types call
  // the namespace read-only; the object itself is not.
  const patchable = fs as unknown as Record<'open' | 'rename', (...args: unknown[]) => Promise<unknown>>
  const { open, rename } = patchable
  // The folder's own handle, told apart from the new list's by the path it was opened with.
  const folders = new WeakSet<object>()
  const events: string[] = []
  try {
    await keepSessionRevocationsIn(dir)
    patchable.open = async (...args: unknown[]) => {
      const handle: unknown = await open.apply(fs, args)
      if (args[0] === dir) folders.add(handle as object)
      return handle
    }
    patchable.rename = async (...args: unknown[]) => {
      const done: unknown = await rename.apply(fs, args)
      events.push(`rename to ${basename(String(args[1]))}`)
      return done
    }
    handles.sync = async function (this: unknown, ...args: unknown[]) {
      await sync.apply(this, args)
      events.push(folders.has(this as object) ? 'sync the folder' : 'sync the new list')
    }
    await revokeSession('sid-a', inAnHour())
    assertEquals(events, ['sync the new list', `rename to ${SESSION_REVOCATIONS_FILE}`, 'sync the folder'],
      'the new list is synced, then renamed into place, and only then is the folder synced')
  } finally {
    patchable.open = open
    patchable.rename = rename
    handles.sync = sync
    forgetSessionRevocations()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
