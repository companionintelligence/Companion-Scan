/**
 * Whether a file on Windows is private (server/private_file.ts). Node reports every file there as mode 0666 with owner 0, so
 * the checks for a private file refused all of them: no extra Hub key and no review registry could be used on Windows.
 * Now the file's access list decides. The first tests read printed lists and say the same on every system. The rest set
 * real lists and run on Windows.
 *
 *   node --test tests/unit/server/private_file.test.ts
 */
import { assert, assertEquals, assertFalse, assertThrows } from './assert.ts'
import { letOthersRead, makePrivate } from './private_files.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { isPrivateOnWindows, isPrivateOnWindowsSync, showsPrivateFile } from '../../../server/private_file.ts'
import { execFileSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const ME = 'S-1-5-21-1004336348-1177238915-682003330-1001'
const SOMEONE_ELSE = 'S-1-5-21-1004336348-1177238915-682003330-1002'
const SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'

/** What PowerShell prints: the account that asks, the file's owner, and the entries. */
const printed = (owner: string, ...entries: string[]): string => [ME, owner, ...entries].map((line) => `${line}\r\n`).join('')

test('a list with only this account, the system and the administrators in it is private', () => {
  assert(showsPrivateFile(printed(ME, `AccessAllowed ${ME}`)), 'the account alone')
  assert(showsPrivateFile(printed(ME, `AccessAllowed ${SYSTEM}`, `AccessAllowed ${ADMINISTRATORS}`, `AccessAllowed ${ME}`)), "a file in the account's own user folder")
  assert(showsPrivateFile(printed(ADMINISTRATORS, `AccessAllowed ${ME}`)), 'made by an administrator')
  assert(showsPrivateFile(printed(ME, 'AccessAllowed S-1-3-4')), "the owner's rights, which are this account's")
  assert(showsPrivateFile(printed(ME, 'AccessDenied S-1-1-0', `AccessAllowed ${ME}`)), 'an entry that only takes away')
})

test('a list that lets anyone else in, or was not read or understood, is not private', () => {
  const mine = `AccessAllowed ${ME}`
  for (const [what, text] of [
    ['everyone', printed(ME, mine, 'AccessAllowed S-1-1-0')],
    ['everyone who signed in', printed(ME, mine, 'AccessAllowed S-1-5-11')],
    ["the machine's users", printed(ME, mine, 'AccessAllowed S-1-5-32-545')],
    ['one other account', printed(ME, mine, `AccessAllowed ${SOMEONE_ELSE}`)],
    ["another account's file", printed(SOMEONE_ELSE, mine)],
    ["another account's file, by the owner's rights", printed(SOMEONE_ELSE, 'AccessAllowed S-1-3-4')],
    ['an entry with a condition', printed(ME, mine, 'AccessAllowedCallback S-1-1-0')],
    ['an entry that names nobody', printed(ME, mine, 'AccessAllowed ')],
    ['no entries', printed(ME)],
    ['no owner', `${ME}\r\n`],
    ['nothing', ''],
    ['something else', 'Access is denied.\r\n'],
  ]) assertFalse(showsPrivateFile(text!), what)
})

/** Both ways of asking about the file open at `opened`, by the path `named`. They must agree. */
async function ask(opened: string, named = opened): Promise<boolean> {
  const handle = await fs.open(opened, 'r')
  const fd = openSync(opened, 'r')
  try {
    const answer = await isPrivateOnWindows(named, handle)
    assertEquals(isPrivateOnWindowsSync(named, fd), answer)
    return answer
  } finally {
    closeSync(fd)
    await handle.close()
  }
}

test('the lines in HUB_POOL.md make a file private, also one that others were let into by name', {
  skip: process.platform !== 'win32' && 'runs icacls',
}, async () => {
  const doc = await fs.readFile(new URL('../../../docs/operations/HUB_POOL.md', import.meta.url), 'utf8')
  const lines = /```powershell\r?\n(icacls [^`]+)```/.exec(doc)?.[1]
  assert(lines, 'the document has the lines')
  const dir = await makeTempDir({ prefix: 'documented-' })
  try {
    const file = `${dir}\\key`
    await fs.writeFile(file, 'fixture')
    letOthersRead(file)
    assertFalse(await ask(file))
    execFileSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      ['-NoProfile', '-NonInteractive', '-Command', lines.replaceAll('C:\\scan\\scan-inference', `'${file.replaceAll("'", "''")}'`)],
      { stdio: 'pipe' })
    assert(await ask(file))
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('a real file is private only while its access list lets no one else in, and only under its own path', {
  skip: process.platform !== 'win32' && 'reads Windows access lists',
}, async () => {
  const dir = await makeTempDir({ prefix: "private file's $(folder) é " })
  try {
    const file = `${dir}\\key`
    await fs.writeFile(file, 'fixture', { mode: 0o600 })
    letOthersRead(file)
    assertFalse(await ask(file), 'the mode it was made with is not what counts')
    makePrivate(file)
    assert(await ask(file))
    letOthersRead(file)
    assertFalse(await ask(file))
    makePrivate(file)
    await fs.writeFile(`${dir}\\other`, 'another')
    assertFalse(await ask(`${dir}\\other`, file), 'the file that is open is not the one at that path')
    const handle = await fs.open(file, 'r')
    try {
      assertFalse(await isPrivateOnWindows(`${dir}\\gone`, handle), 'no list to read')
      assertFalse(await isPrivateOnWindows(file, handle, 1), 'no answer in time')
      assertThrows(() => isPrivateOnWindowsSync(file, handle.fd, 1), Error, 'ETIMEDOUT')
    } finally {
      await handle.close()
    }
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})
