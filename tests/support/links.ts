/**
 * Links on Windows, which lets an account make a link to a file only when it is an administrator or has Developer Mode
 * on. A link to a folder can be a junction, which every account may make: give symlink 'junction' as its type. Other
 * systems ignore the type.
 */
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The `skip` of a test that needs a link to a file: false when one can be made, and always on macOS and Linux. */
export const noFileLinks = process.platform === 'win32' && !linksFiles() && 'Windows lets this account make no links to files (Developer Mode is off)'

function linksFiles(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'links-'))
  try {
    writeFileSync(join(dir, 'file'), '')
    symlinkSync(join(dir, 'file'), join(dir, 'link'))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false
    throw error
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
