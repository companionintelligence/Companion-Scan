/**
 * kept_file.ts — a small file the server keeps beside its data, in the worlds folder: the signed-out sessions
 * (session_revocations.ts) and the pairing with the owner's Companion Account (portal_pairing.ts).
 *
 * Each is written whole to a file of its own (mode 0600) and then renamed into place, so a reader never sees half of one,
 * and the folder is synced after the rename, so what the server has answered for is still there after a power cut. Each is
 * read through no link, only when it is a plain file, and never past a size cap, so a file planted or grown in the folder
 * cannot make the server follow it elsewhere or read without end.
 */
import { randomBytes } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { replaceFile } from './fs_util.ts'

/** The system error code an error carries (`EACCES`, `ENOENT`, …), else the error as text. */
export const errorCodeOf = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? String(error)

/**
 * Writes `text` whole to a file of its own (mode 0600), then puts it in place, so a start never reads half of it. The folder
 * is synced after the rename. A write that fails part way (ENOSPC, say) leaves no temporary file behind, and throws.
 */
export async function writeKeptFile(file: string, text: string): Promise<void> {
  const temporary = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    const handle = await fs.open(temporary, 'wx', 0o600)
    try {
      await handle.chmod(0o600) // whatever the umask left
      await handle.writeFile(text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await replaceFile(temporary, file)
  } finally {
    // Nothing is left there after the rename; a write or a sync that failed would leave the file behind.
    await fs.rm(temporary, { force: true })
  }
  await syncFolder(dirname(file))
}

/**
 * Removes a kept file, and syncs its folder so the removal outlasts a power cut. A file that is not there is already
 * removed. Any other failure (EACCES, say) throws, and the file is left as it was.
 */
export async function removeKeptFile(file: string): Promise<void> {
  try {
    await fs.unlink(file)
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return
    throw error
  }
  await syncFolder(dirname(file))
}

/**
 * Syncs a folder, so a rename or a removal in it outlasts a power cut. Best effort: a system that cannot open a folder for
 * this (Windows) keeps the file as the rename left it, which is in place either way.
 */
async function syncFolder(folder: string): Promise<void> {
  try {
    const handle = await fs.open(folder, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    // Best effort (above).
  }
}

/** What reading a kept file found: no file, its text, or why it cannot be read (an errno such as `EACCES`). */
export type KeptFileRead = { kind: 'missing' } | { kind: 'text'; text: string } | { kind: 'unreadable'; problem: string }

/** Reads a kept file: not through a link, a plain file only, and no longer than `maxBytes`. */
export async function readKeptFile(file: string, maxBytes: number): Promise<KeptFileRead> {
  try {
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw Object.assign(new Error(`${file} is not a file`), { code: 'ENOTFILE' })
      if (stat.size > maxBytes) throw Object.assign(new Error(`${file} is too long`), { code: 'EFBIG' })
      return { kind: 'text', text: await handle.readFile('utf8') }
    } finally {
      await handle.close()
    }
  } catch (error) {
    return errorCodeOf(error) === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable', problem: errorCodeOf(error) }
  }
}
