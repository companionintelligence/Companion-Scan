/**
 * replaceFile (server/fs_util.ts) puts a finished file in the place of another. On Windows the system refuses that while
 * something has the file open, so there it is tried again for about two seconds. `rename` and `windows` stand in for the
 * system, so that this runs the same everywhere. What the writers and the routes make of it: files_in_use.test.ts.
 *
 *   node --test tests/unit/server/fs_util_replace.test.ts
 */
import { assertEquals, assertRejects } from './assert.ts'
import { errorCode, makeTempDir, replaceFile } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** A rename the system refuses with `code`, the first `times` times it is asked. */
function refusing(code: string, times: number) {
  const rename = async (from: string, to: string): Promise<void> => {
    rename.asked++
    if (rename.asked <= times) throw Object.assign(new Error(`${code}: operation not permitted`), { code })
    await fs.rename(from, to)
  }
  rename.asked = 0
  return rename
}

test('on Windows a file that is in use is replaced once it is free', async () => {
  const dir = await makeTempDir({ prefix: 'replace-' })
  try {
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      await fs.writeFile(`${dir}/new.tmp`, code)
      const rename = refusing(code, 2)
      await replaceFile(`${dir}/new.tmp`, `${dir}/file.json`, { rename, windows: true })
      assertEquals(rename.asked, 3, code)
      assertEquals(await fs.readFile(`${dir}/file.json`, 'utf8'), code)
      assertEquals(await fs.readdir(dir), ['file.json'])
    }
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('a file that stays in use fails with what the system said, and is left as it was', async () => {
  const dir = await makeTempDir({ prefix: 'replace-' })
  try {
    await fs.writeFile(`${dir}/file.json`, 'before')
    await fs.writeFile(`${dir}/new.tmp`, 'after')
    const rename = refusing('EPERM', Infinity)
    const error = await assertRejects(() => replaceFile(`${dir}/new.tmp`, `${dir}/file.json`, { rename, windows: true }))
    assertEquals([errorCode(error), rename.asked], ['EPERM', 25])
    assertEquals(await fs.readFile(`${dir}/file.json`, 'utf8'), 'before')
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('a refusal that waiting cannot change is not asked again: another error, or another system', async () => {
  for (const [code, windows] of [['ENOENT', true], ['ENOSPC', true], ['EPERM', false], ['EACCES', false]] as Array<[string, boolean]>) {
    const rename = refusing(code, Infinity)
    const error = await assertRejects(() => replaceFile('from', 'to', { rename, windows }))
    assertEquals([errorCode(error), rename.asked], [code, 1])
  }
})
