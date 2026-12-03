/**
 * The key that signs sign-in sessions, kept from one start to the next (S-05 of the 2026-12-02 iOS review).
 *
 * Every session this server hands out (the web cookie, and the token the phone, desktop and headset apps hold) is
 * signed with SESSION_SECRET and lasts seven days. With SESSION_SECRET unset, each process made up its own key, so every
 * restart signed every phone out: a reboot, a crash, or launchd or systemd starting the server again. Now, with sign-in
 * on and SESSION_SECRET unset or blank, the first start makes a key and keeps it in the worlds folder (WORLDS_DIR,
 * `.session-secret`), and every later start reads it back. The worlds folder is where the server keeps its own state:
 * it already holds the worlds' member tokens, and it is the folder a Docker install keeps on a volume. The file is its
 * owner's alone (mode 0600). SESSION_SECRET, when set, wins, and the file is then neither read nor made. With sign-in
 * off no session is signed, so no key is kept.
 *
 * To sign everyone out, stop the server, delete the file and start it again. The key is never logged: the boot log
 * names the file, never what it holds.
 */
import { randomBytes } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { join } from 'node:path'

/** The kept key's name in the worlds folder. Every world listing reads `*.json` or `*.world.glb` only, so none sees it. */
export const SESSION_SECRET_FILE = '.session-secret'

/** A kept key shorter than this is not used: the file was cut short. A key made here is 64 characters. */
export const KEPT_SECRET_MIN_LENGTH = 32

/** The most a kept file is read: a key is far shorter, so a file this long holds none. */
const KEPT_SECRET_MAX_BYTES = 4096

/**
 * SESSION_SECRET as set, or null when it is unset or blank. A blank one (`SESSION_SECRET=` in an env file) used to become
 * the key itself, and WebCrypto refuses a key with no bytes, so every sign-in failed.
 */
export function configuredSessionSecret(value: string | undefined): string | null {
  return value !== undefined && value.trim() !== '' ? value : null
}

export interface BootSessionSecret {
  /** The key to sign sessions with, or null to leave the one SESSION_SECRET or the process gives. */
  secret: string | null
  /** One line for the boot log, or null. It names the file and never holds the key. */
  note: string | null
  /** True when `note` is a warning. */
  warn: boolean
}

type KeptRead =
  | { kind: 'key'; key: string; mode: number }
  | { kind: 'missing' }
  | { kind: 'unusable' }

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? String(error)

/** The key in `file`, read without following a link and without waiting on a pipe. Anything but a regular file throws. */
async function readKept(file: string): Promise<KeptRead> {
  let handle: fs.FileHandle
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { kind: 'missing' }
    throw error
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw Object.assign(new Error(`${file} is not a file`), { code: 'ENOTFILE' })
    const buffer = Buffer.alloc(KEPT_SECRET_MAX_BYTES + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const key = buffer.subarray(0, bytesRead).toString('utf8').trim()
    if (bytesRead > KEPT_SECRET_MAX_BYTES || key.length < KEPT_SECRET_MIN_LENGTH) return { kind: 'unusable' }
    return { kind: 'key', key, mode: stat.mode & 0o777 }
  } finally {
    await handle.close()
  }
}

/**
 * A new key, written whole to a file of its own (mode 0600) and only then put in place, so no start ever reads half a
 * key. Without `replace` it is put in place only if no file is there yet (a hard link, which fails on one that is):
 * when two servers start at once, one key wins and the other server reads it. Null when another start made it first.
 */
async function makeKept(file: string, replace: boolean): Promise<string | null> {
  const key = randomBytes(32).toString('hex')
  const temporary = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.chmod(0o600) // whatever the umask left
    await handle.writeFile(`${key}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    if (replace) {
      await fs.rename(temporary, file)
    } else {
      try {
        await fs.link(temporary, file)
      } catch (error) {
        if (codeOf(error) === 'EEXIST') return null
        // A disk with no hard links (exFAT, some network shares): put it in place anyway.
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(codeOf(error))) throw error
        await fs.rename(temporary, file)
      }
    }
  } finally {
    await fs.rm(temporary, { force: true })
  }
  return key
}

/**
 * The session key for this start. With sign-in off, or SESSION_SECRET set, there is nothing to keep and the answer has
 * no key. Otherwise the key kept in `worldsDir`, made now if there is none. When the folder cannot hold it (read-only,
 * not this user's), the answer has no key and a warning: sessions then end at every restart, as they did before.
 */
export async function sessionSecretAtBoot(options: {
  signInOn: boolean
  sessionSecret: string | undefined
  worldsDir: string
}): Promise<BootSessionSecret> {
  if (!options.signInOn || configuredSessionSecret(options.sessionSecret) !== null) return { secret: null, note: null, warn: false }
  const file = join(options.worldsDir, SESSION_SECRET_FILE)
  const kept = (secret: string, note: string, warn = false): BootSessionSecret => ({ secret, note, warn })
  try {
    let found = await readKept(file)
    if (found.kind === 'missing') {
      const made = await makeKept(file, false)
      if (made !== null) return kept(made, `Sign-in sessions are signed with a key made now and kept in ${file}, so they outlast a restart.`)
      found = await readKept(file) // another start made it a moment ago
    }
    if (found.kind === 'unusable') {
      const made = (await makeKept(file, true))!
      return kept(made, `${file} held no usable key, so a new one was made there: everyone signs in again.`, true)
    }
    if (found.kind !== 'key') throw Object.assign(new Error(`${file} went missing`), { code: 'ENOENT' })
    if (process.platform !== 'win32' && (found.mode & 0o077) !== 0) {
      await fs.chmod(file, 0o600)
      return kept(found.key, `${file} could be read by other users of this machine; it is now its owner's alone (mode 0600). ` +
        'To sign everyone out and make a new key, stop the server, delete it and start again.', true)
    }
    return kept(found.key, `Sign-in sessions are signed with the key kept in ${file}.`)
  } catch (error) {
    return {
      secret: null,
      note: `Could not keep the sign-in key in ${file} (${codeOf(error)}), so sessions end at every restart. ` +
        'Let the server write to its worlds folder (WORLDS_DIR), or set SESSION_SECRET.',
      warn: true,
    }
  }
}
