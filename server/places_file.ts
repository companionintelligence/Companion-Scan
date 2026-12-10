/**
 * Where the Places registry (projects.json) is kept, and the move of one an earlier build left in the app folder.
 *
 * The registry used to default to `./projects.json`, in the folder the server runs in: /app in the Docker image, which is
 * on no volume. The documented `docker run` and the Hub's catalog entry mount the scan and world folders, so every
 * recreated container (an update, a settings change, a Hub stop or restart) came up with no Places, while the scans and
 * worlds that named them stayed. The default is now `places/projects.json` in the worlds folder, where the server keeps
 * its own state (server/session_secret.ts) and which a container keeps. A folder of its own, because every `*.json` in
 * the worlds folder itself is read as a world.
 *
 * PROJECTS_FILE, when set, wins, and nothing is moved or made.
 */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { errorCode, errorKind, isNotFound } from './fs_util.ts'

const REGISTRY = 'projects.json'

/** Where the registry is kept when PROJECTS_FILE does not say. */
export function defaultPlacesFile(worldsDir: string): string {
  return `${worldsDir}/places/${REGISTRY}`
}

export interface PlacesFile {
  /** The registry file this server reads and saves. */
  path: string
  /** True when its folder is the server's to make. */
  ownFolder: boolean
  /** One line for the boot log, or null. */
  note: string | null
  /** True when `note` is a warning. */
  warn: boolean
}

/** Whether something is at `path`. What cannot be looked at counts as there, so it is never taken for no Places. */
async function present(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch (error) {
    // ENOTDIR: a file stands where one of the folders would be, so there is nothing at `path`.
    return !isNotFound(error) && errorCode(error) !== 'ENOTDIR'
  }
}

/**
 * Moves the registry `from`, with the copies the server keeps beside it (`.bak`, `.corrupt-<time>`), into the folder of
 * `to`. Copied rather than renamed, since the new folder is usually on another filesystem (a volume). Every copy is in
 * place before any original is removed, and the registry is copied last: its being there is what says the move was made.
 * Returns the originals that could not be removed.
 */
async function moveRegistry(from: string, to: string): Promise<string[]> {
  const beside = (await fs.readdir(dirname(from)))
    .filter((name) => name === `${basename(from)}.bak` || name.startsWith(`${basename(from)}.corrupt-`))
  const names = [...beside, basename(from)]
  await fs.mkdir(dirname(to), { recursive: true })
  for (const name of names) {
    const target = join(dirname(to), name)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await fs.copyFile(join(dirname(from), name), temporary)
      await fs.rename(temporary, target)
    } finally {
      await fs.rm(temporary, { force: true })
    }
  }
  const left: string[] = []
  for (const name of names) {
    const original = join(dirname(from), name)
    await fs.rm(original).catch(() => left.push(original))
  }
  return left
}

/**
 * The registry this server uses, resolved once at boot, before anything reads it.
 *
 * A registry an earlier build left in the app folder is moved to the default place only when the worlds folder is the
 * app's own `worlds/`: a WORLDS_DIR elsewhere may be a test's scratch folder, which must not take a real registry with
 * it. Then, for a symbolic link (somewhere the owner chose), and when the move fails, the old file stays in use.
 */
export async function resolvePlacesFile(options: {
  /** PROJECTS_FILE as set. A blank one counts as unset. */
  configured: string | undefined
  /** WORLDS_DIR as the server uses it. */
  worldsDir: string
  /** The folder the server runs in, where the registry used to be. */
  appDir?: string
}): Promise<PlacesFile> {
  const { configured, worldsDir, appDir = '.' } = options
  if (configured?.trim()) return { path: configured, ownFolder: false, note: null, warn: false }
  const legacy = `${appDir}/${REGISTRY}`
  const kept = defaultPlacesFile(worldsDir)
  const use = (note: string | null): PlacesFile => ({ path: kept, ownFolder: true, note, warn: false })
  const stay = (note: string, warn: boolean): PlacesFile => ({ path: legacy, ownFolder: false, note, warn })

  if (await present(kept)) return use(await present(legacy) ? `Places are kept in ${kept}; ${legacy} is not read` : null)
  if (!await present(legacy)) return use(null)
  try {
    if (resolve(worldsDir) !== resolve(appDir, 'worlds') || !(await fs.lstat(legacy)).isFile()) {
      return stay(`Places are read from ${legacy}, which a container does not keep. Move it to ${kept}, or set PROJECTS_FILE`, false)
    }
    const left = await moveRegistry(legacy, kept)
    return use(`moved ${legacy} to ${kept}, which a container keeps${left.length ? `. Could not remove ${left.join(', ')}` : ''}`)
  } catch (error) {
    // Another server started from this folder may have made the move in the meantime.
    if (await present(kept)) return use(null)
    return stay(`could not move ${legacy} to ${kept} (${errorKind(error)}). Places stay in ${legacy}, which a container does not keep`, true)
  }
}
