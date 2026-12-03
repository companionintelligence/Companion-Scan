/**
 * S-05 of the 2026-12-02 iOS review: a phone signed in stays signed in when the server restarts. With sign-in on and
 * SESSION_SECRET unset, the first start makes the key that signs sessions and keeps it in the worlds folder, mode 0600,
 * and every later start reads it back (server/session_secret.ts). Here, what one start does with the folder: makes the
 * key, reads it back, agrees with a second start racing it, tightens a file others could read, replaces one cut short,
 * follows no link, and falls back to a key of its own, with a warning, when the folder cannot hold one. Then the real
 * server (server_core_harness.ts): a token it accepted before a restart is accepted after it, the key never appears in
 * its log, and with SESSION_SECRET set or sign-in off it keeps no file. Last, the key stays out of git and out of a
 * Docker build in whatever folder of the checkout WORLDS_DIR names.
 *
 *   node --test tests/unit/server/session_secret.test.ts
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import { SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'
import {
  configuredSessionSecret,
  KEPT_SECRET_MIN_LENGTH,
  SESSION_SECRET_FILE,
  sessionSecretAtBoot,
} from '../../../server/session_secret.ts'
import { configFromEnv, setFallbackSessionSecret, signSession } from '../../../server/portal_auth.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const POSIX = process.platform !== 'win32'

/** A fresh folder that stands in for the worlds folder, and the kept key's path in it. */
async function worldsFolder(): Promise<{ dir: string; file: string; done: () => Promise<void> }> {
  const dir = await makeTempDir({ prefix: 'session-secret-' })
  return { dir, file: join(dir, SESSION_SECRET_FILE), done: () => fs.rm(dir, { recursive: true, force: true }) }
}

const start = (worldsDir: string, sessionSecret?: string, signInOn = true) => sessionSecretAtBoot({ signInOn, sessionSecret, worldsDir })

const modeOf = async (file: string) => (await fs.stat(file)).mode & 0o777

// ── One start and the worlds folder ─────────────────────────────────────────

test('the first start makes a key and keeps it, its owner\'s alone; a later start reads the same key back', async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    const first = await start(dir)
    assert(first.secret !== null, 'a key is made')
    assertMatch(first.secret, /^[0-9a-f]{64}$/)
    assertEquals((await fs.readFile(file, 'utf8')).trim(), first.secret)
    if (POSIX) assertEquals(await modeOf(file), 0o600)
    assertEquals(first.warn, false)
    assertStringIncludes(first.note ?? '', file)
    assert(!(first.note ?? '').includes(first.secret), 'the note never holds the key')

    const second = await start(dir)
    assertEquals(second.secret, first.secret, 'a later start signs with the same key')
    assertEquals(second.warn, false)
    assertStringIncludes(second.note ?? '', file)
    assert(!(second.note ?? '').includes(first.secret), 'the note never holds the key')
    assertEquals((await fs.readdir(dir)).sort(), [SESSION_SECRET_FILE], 'nothing else is left in the folder')
  } finally {
    await done()
  }
})

test('with sign-in off, or SESSION_SECRET set, nothing is kept and no file is made', async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    assertEquals(await start(dir, undefined, false), { secret: null, note: null, warn: false })
    assertEquals(await start(dir, 'a-secret-the-operator-chose'), { secret: null, note: null, warn: false })
    assert(await fs.access(file).then(() => false, () => true), 'no file')
  } finally {
    await done()
  }
})

test('a blank SESSION_SECRET counts as unset: the kept key signs, where WebCrypto refused the empty one', async () => {
  assertEquals(configuredSessionSecret(undefined), null)
  assertEquals(configuredSessionSecret(''), null)
  assertEquals(configuredSessionSecret('  \t'), null)
  assertEquals(configuredSessionSecret('chosen'), 'chosen')
  const { dir, done } = await worldsFolder()
  try {
    const kept = await start(dir, '')
    assert(kept.secret !== null, 'a blank SESSION_SECRET keeps a key like an unset one')
  } finally {
    await done()
  }
  // The config: a blank SESSION_SECRET signs with the fallback key, and that key signs a session.
  const blank = configFromEnv((name) => (name === 'SESSION_SECRET' ? '' : undefined))
  assert(blank.sessionSecret.length >= KEPT_SECRET_MIN_LENGTH, 'the fallback key, not the blank one')
  await signSession({ sub: 's', email: TEST_EMAIL, exp: Math.floor(Date.now() / 1000) + 60 }, blank.sessionSecret)
})

test('the kept key becomes the key of every config built after main.ts hands it over; SESSION_SECRET still wins', () => {
  const key = 'k'.repeat(64)
  setFallbackSessionSecret(key)
  assertEquals(configFromEnv(() => undefined).sessionSecret, key)
  assertEquals(configFromEnv((name) => (name === 'SESSION_SECRET' ? '' : undefined)).sessionSecret, key)
  assertEquals(configFromEnv((name) => (name === 'SESSION_SECRET' ? 'chosen' : undefined)).sessionSecret, 'chosen')
})

test('starts that race on an empty folder agree on one key, and leave no half-written file behind', async () => {
  const { dir, done } = await worldsFolder()
  try {
    const all = await Promise.all(Array.from({ length: 6 }, () => start(dir)))
    const keys = new Set(all.map((one) => one.secret))
    assertEquals(keys.size, 1, 'one key')
    assert([...keys][0] !== null, 'and it is a key')
    assertEquals(await fs.readdir(dir), [SESSION_SECRET_FILE])
  } finally {
    await done()
  }
})

test('a kept file others could read is made its owner\'s alone, and the start warns', { skip: !POSIX && 'POSIX modes' }, async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    const key = 'f'.repeat(64)
    await fs.writeFile(file, `${key}\n`, { mode: 0o644 })
    await fs.chmod(file, 0o644)
    const result = await start(dir)
    assertEquals(result.secret, key, 'the key is still used')
    assertEquals(result.warn, true)
    assertStringIncludes(result.note ?? '', 'other users')
    assert(!(result.note ?? '').includes(key), 'the note never holds the key')
    assertEquals(await modeOf(file), 0o600)
  } finally {
    await done()
  }
})

test('a kept file cut short is replaced by a new key, and the start warns that everyone signs in again', async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    await fs.writeFile(file, 'short\n', { mode: 0o600 })
    const result = await start(dir)
    assert(result.secret !== null && result.secret.length === 64, 'a new key')
    assertEquals((await fs.readFile(file, 'utf8')).trim(), result.secret)
    assertEquals(result.warn, true)
    assertStringIncludes(result.note ?? '', 'signs in again')
    if (POSIX) assertEquals(await modeOf(file), 0o600)
  } finally {
    await done()
  }
})

test('a link in the key\'s place is not followed: no key, a warning, and the file it points at is untouched', { skip: !POSIX && 'symlinks' }, async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    const elsewhere = join(dir, 'elsewhere.txt')
    await fs.writeFile(elsewhere, 'e'.repeat(64))
    await fs.symlink(elsewhere, file)
    const result = await start(dir)
    assertEquals(result.secret, null)
    assertEquals(result.warn, true)
    assertEquals(await fs.readFile(elsewhere, 'utf8'), 'e'.repeat(64))
  } finally {
    await done()
  }
})

test('a worlds folder that cannot hold the key: no key, so the per-process one stays, and a warning that names the way out', async () => {
  const { dir, done } = await worldsFolder()
  try {
    // A folder under a regular file can be neither made nor written, for any user, root included.
    const blocker = join(dir, 'a-file')
    await fs.writeFile(blocker, '')
    const result = await start(join(blocker, 'worlds'))
    assertEquals(result.secret, null)
    assertEquals(result.warn, true)
    assertStringIncludes(result.note ?? '', 'SESSION_SECRET')
    assertStringIncludes(result.note ?? '', 'every restart')
  } finally {
    await done()
  }
})

// ── The real server ─────────────────────────────────────────────────────────

/** Sign-in on as SIGN_IN_ON has it, without SESSION_SECRET. */
const { SESSION_SECRET: _chosen, ...SIGN_IN_UNKEYED } = SIGN_IN_ON

/** A session for the allowlisted account, signed with `key`, as the server hands a phone one. */
const phoneToken = (key: string) =>
  signSession({ sub: 'sub-phone', email: TEST_EMAIL, name: 'Phone', exp: Math.floor(Date.now() / 1000) + 3600 }, key)

test('a phone signed in before a restart is still signed in after it, and the key never reaches the log', async () => {
  const { dir, file, done } = await worldsFolder()
  try {
    let token = ''
    let key = ''
    const before = await startServer({ ...SIGN_IN_UNKEYED, WORLDS_DIR: dir })
    try {
      key = (await fs.readFile(file, 'utf8')).trim()
      assertMatch(key, /^[0-9a-f]{64}$/)
      token = await phoneToken(key)
      assertEquals((await before.get('/authenticate/whoami', { bearer: token })).status, 200, before.log())
      assertStringIncludes(before.log(), file)
      assert(!before.log().includes(key), 'the first start logs the file, never the key')
    } finally {
      await before.stop()
    }

    const after = await startServer({ ...SIGN_IN_UNKEYED, WORLDS_DIR: dir })
    try {
      assertEquals((await after.get('/authenticate/whoami', { bearer: token })).status, 200, after.log())
      assertEquals((await after.get('/projects', { bearer: token })).status, 200, 'the session guard takes it too')
      assert(!after.log().includes(key), 'the restart logs the file, never the key')
    } finally {
      await after.stop()
    }

    // The same token on a server whose worlds folder holds no key: refused, as every restart refused it before.
    const elsewhere = await startServer(SIGN_IN_UNKEYED)
    try {
      assertEquals((await elsewhere.get('/authenticate/whoami', { bearer: token })).status, 401)
    } finally {
      await elsewhere.stop()
    }
  } finally {
    await done()
  }
})

test('with SESSION_SECRET set the server signs with it and keeps no file; with sign-in off it keeps none either', async () => {
  const keyed = await startServer(SIGN_IN_ON)
  try {
    assertEquals((await keyed.get('/authenticate/whoami', { bearer: await phoneToken(SIGN_IN_ON.SESSION_SECRET!) })).status, 200)
    assert(!(await fs.readdir(keyed.worldsDir)).includes(SESSION_SECRET_FILE), 'no kept key beside SESSION_SECRET')
  } finally {
    await keyed.stop()
  }
  const off = await startServer()
  try {
    assertEquals((await off.get('/health')).status, 200)
    assert(!(await fs.readdir(off.worldsDir)).includes(SESSION_SECRET_FILE), 'no kept key with sign-in off')
  } finally {
    await off.stop()
  }
})

// ── Out of git and out of a Docker build ────────────────────────────────────

const ROOT = fileURLToPath(REPO_ROOT)
/** Where WORLDS_DIR may put the key in the checkout, the temp file it is first written to included (makeKept). */
const KEPT_PATHS = [
  `worlds/${SESSION_SECRET_FILE}`,
  `data/worlds/${SESSION_SECRET_FILE}`,
  `state/${SESSION_SECRET_FILE}`,
  `data/${SESSION_SECRET_FILE}`,
  SESSION_SECRET_FILE,
  `state/${SESSION_SECRET_FILE}.4242-0a1b2c3d.tmp`,
]
/** Whether git can read this checkout's ignore rules: an exported tree has none to ask. */
const GIT_CHECKOUT = spawnSync('git', ['-C', ROOT, 'rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0

test('git ignores the kept key and its temp file in any folder WORLDS_DIR names, where worlds/ alone was ignored before', { skip: !GIT_CHECKOUT && 'not a git checkout' }, () => {
  for (const path of KEPT_PATHS) {
    const run = spawnSync('git', ['-C', ROOT, 'check-ignore', '--no-index', '-q', path])
    assertEquals(run.status, 0, `git would commit ${path}: .gitignore does not cover it`)
  }
})

test('a Docker build leaves the kept key out of its context in any folder', async () => {
  const rules = (await fs.readFile(join(ROOT, '.dockerignore'), 'utf8')).split('\n').map((line) => line.trim())
  // Docker's ** matches no folder as well as any number of them, so this one line covers every path above.
  assert(rules.includes(`**/${SESSION_SECRET_FILE}*`), `.dockerignore has no **/${SESSION_SECRET_FILE}* line`)
})
