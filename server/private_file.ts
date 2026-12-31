/**
 * Whether a file on Windows is private: open to nobody but the account this server runs as, the system and the
 * administrators of the machine, who can get at every file, as root can elsewhere.
 *
 * On other systems the file's mode and owner say so, and the callers read both from the file they opened. On Windows Node
 * makes them up (every file has mode 0666 and owner 0). The answer is in the file's access list, which Node cannot read,
 * so Windows PowerShell, a part of Windows, reads it. A file is private only when its list was read and every entry in it
 * is understood: a list that cannot be read, or that lets anyone else in, for however little, is not private.
 */
import { fstatSync, lstatSync, type BigIntStats } from 'node:fs'
import { lstat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { runWithDeadline } from './run_with_deadline.ts'
import { runCommandSync, type CommandOptions, type CommandOutput } from './subprocess.ts'

/**
 * Prints the account that runs it, the file's owner, and a line for each entry of the file's access list. Accounts are
 * printed as numbers (SIDs), since their names depend on the language of Windows. It calls .NET and no cmdlet: Get-Acl
 * fails under a server that was started from PowerShell 7. The path arrives in the environment, so nothing in a file's
 * name can be taken for a command.
 */
const PRINT_ACCESS = `
$ErrorActionPreference = 'Stop'
$bytes = [IO.File]::GetAccessControl($env:SCAN_PRIVATE_FILE).GetSecurityDescriptorBinaryForm()
$file = [Security.AccessControl.RawSecurityDescriptor]::new($bytes, 0)
[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$file.Owner.Value
foreach ($entry in $file.DiscretionaryAcl) { '{0} {1}' -f $entry.AceType, $entry.SecurityIdentifier.Value }
`

/** It takes about half a second. The rest is for a machine that is busy. */
const PRINT_DEADLINE_MS = 30_000

const SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'
/** In a list, whoever owns the file. */
const OWNER_RIGHTS = 'S-1-3-4'

/** Whether what PRINT_ACCESS printed shows a private file. */
export function showsPrivateFile(printed: string): boolean {
  const [account, owner, ...entries] = printed.trim().split(/\r?\n/)
  if (!account?.startsWith('S-1-') || !owner || entries.length === 0) return false
  const trusted = [account, SYSTEM, ADMINISTRATORS]
  // The owner can always change the list, so a file that someone else owns is not private whatever its list says today.
  return trusted.includes(owner) && entries.every((entry) => {
    const [type, who] = entry.split(' ')
    return type === 'AccessDenied' || (type === 'AccessAllowed' && who !== undefined && [...trusted, OWNER_RIGHTS].includes(who))
  })
}

/** Windows PowerShell by its full path, so that no other program of that name on PATH is asked. */
function printAccess(path: string): [bin: string, options: CommandOptions] {
  return [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), {
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PRINT_ACCESS],
    env: { SCAN_PRIVATE_FILE: path },
    stdin: 'null',
    stdout: 'piped',
    stderr: 'null',
  }]
}

const isPrivate = (output: CommandOutput) => output.success && showsPrivateFile(new TextDecoder().decode(output.stdout))

/** The list is read by path, so the path must still be the opened file: not one put in its place, and not a link to it. */
const isSameFile = (opened: BigIntStats, named: BigIntStats) => opened.dev === named.dev && opened.ino === named.ino

/** Whether the file that `handle` has open at `path` is private. Windows only. */
export async function isPrivateOnWindows(path: string, handle: FileHandle, deadlineMs = PRINT_DEADLINE_MS): Promise<boolean> {
  return isPrivate(await runWithDeadline(...printAccess(path), deadlineMs)) &&
    isSameFile(await handle.stat({ bigint: true }), await lstat(path, { bigint: true }))
}

/** `isPrivateOnWindows` for a script that is starting: it blocks, and throws when there is no answer in time. */
export function isPrivateOnWindowsSync(path: string, fd: number, deadlineMs = PRINT_DEADLINE_MS): boolean {
  return isPrivate(runCommandSync(...printAccess(path), deadlineMs)) &&
    isSameFile(fstatSync(fd, { bigint: true }), lstatSync(path, { bigint: true }))
}
