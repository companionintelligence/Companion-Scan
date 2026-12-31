/**
 * Makes a test's file private, or not, the way an operator does (docs/operations/HUB_POOL.md): by its mode, and on Windows,
 * where a mode means nothing, by its access list. The account is named by its number (SID): Windows can take a bare name
 * for the machine's when both are the same.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'

const onWindows = process.platform === 'win32'

/** What `name`, a program of Windows, prints. By its full path: Git Bash has a whoami of its own. */
function windowsTool(name: string, ...args: string[]): string {
  return execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name), args, { encoding: 'utf8', stdio: 'pipe' })
}

/** Only this account may open `file`. */
export function makePrivate(file: string): void {
  if (!onWindows) return chmodSync(file, 0o600)
  const account = /S-1-[\d-]+/.exec(windowsTool('whoami.exe', '/user', '/fo', 'csv', '/nh'))?.[0]
  windowsTool('icacls.exe', file, '/reset')
  windowsTool('icacls.exe', file, '/inheritance:r', '/grant:r', `*${account}:F`)
}

/** The machine's other accounts may read `file` too. */
export function letOthersRead(file: string): void {
  if (!onWindows) return chmodSync(file, 0o644)
  windowsTool('icacls.exe', file, '/grant', '*S-1-5-32-545:R')
}
