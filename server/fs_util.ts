/**
 * File helpers the server and its tests share (ADR 0016). Everything else uses `node:fs/promises`
 * directly, as `fs`.
 *
 * - `readBytes` returns a plain `Uint8Array`, as Deno's `readFile` did. `fs.readFile` returns a
 *   `Buffer`, whose `slice()` is a view rather than a copy, and which compares unequal to a
 *   `Uint8Array` of the same bytes. It also reads a file over 2 GiB, which `fs.readFile` refuses.
 * - `replaceFile` renames a finished file over the one it replaces, and on Windows waits for whoever is reading that one.
 * - `makeTempDir` makes a fresh directory under the system temp folder, or under `dir`, named
 *   `prefix` plus random characters.
 * - `isNotFound` and its siblings read an error's `code`. They stand for
 *   Deno's `errors.NotFound`, `AlreadyExists`, `PermissionDenied` and `IsADirectory` classes.
 */
import { mkdtempSync, promises, readFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

function plainBytes(buffer: Buffer): Uint8Array<ArrayBuffer> {
  // A buffer that owns its whole ArrayBuffer is viewed as is. A pooled one (a small read) is copied, so the
  // result's .buffer holds exactly the file. fs.readFile never hands back a SharedArrayBuffer.
  return buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
    ? new Uint8Array(buffer.buffer as ArrayBuffer, 0, buffer.byteLength)
    : new Uint8Array(buffer)
}

/** What Windows answers for a file another handle has open. */
const FILE_IN_USE = ['EPERM', 'EACCES', 'EBUSY']

/**
 * Renames the finished file `from` over `to`. On Windows a file cannot be replaced while anything has it open, a request
 * that is reading it included, so there the rename is tried again for about two seconds, and fails with the system's refusal
 * only then. `from` is left to the caller, as it is by `fs.rename`. `rename` and `windows` are for the tests, one of which
 * watches the renames of `fs.promises` instead (portal_pairing.test.ts).
 */
export async function replaceFile(
  from: string,
  to: string,
  { rename = promises.rename, windows = process.platform === 'win32' }: { rename?: (from: string, to: string) => Promise<void>; windows?: boolean } = {},
): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (!windows || tries === 25 || !FILE_IN_USE.includes(errorCode(error) ?? '')) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(tries * 10, 100)))
  }
}

/** Replace one artifact only after its complete contents have been written beside it. */
export async function writeWhole(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
    await replaceFile(tmp, path)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}

/** What `readAll` needs of a file: `FileHandle#read` at a position, which says how many bytes it read. */
export interface ByteSource {
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
}

// FileHandle#read refuses more than 2147483647 bytes at once. The pieces are the size writeAll writes a scan in
// (server/world/scan_store.ts).
const READ_PIECE = 16 * 1024 * 1024

/** Fills `bytes` from the start of the file, a piece at a time. The count read: fewer than asked when the file ends sooner. */
export async function readAll(handle: ByteSource, bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
  let offset = 0
  while (offset < bytes.byteLength) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(bytes, offset, Math.min(bytes.byteLength - offset, READ_PIECE), offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset
}

/**
 * The file's bytes, as a plain `Uint8Array`. `fs.readFile` refuses a file over 2 GiB (`ERR_FS_FILE_TOO_LARGE`), whatever
 * memory there is. An upload limit (UPLOAD_MAX_SCAN_BYTES) can let a scan that big in, so such a file is read in pieces
 * into one array instead.
 */
export async function readBytes(path: string | URL, options: { signal?: AbortSignal } = {}): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return plainBytes(await fs.readFile(path, options))
  } catch (error) {
    if (errorCode(error) !== 'ERR_FS_FILE_TOO_LARGE') throw error
  }
  const file = await fs.open(path, 'r')
  try {
    const bytes = new Uint8Array((await file.stat()).size)
    const read = await readAll(file, bytes, options.signal)
    return read === bytes.byteLength ? bytes : bytes.slice(0, read)
  } finally {
    await file.close()
  }
}

/** `readBytes`, blocking. */
export function readBytesSync(path: string | URL): Uint8Array<ArrayBuffer> {
  return plainBytes(readFileSync(path))
}

export interface TempDirOptions {
  /** The start of the new directory's name. */
  prefix?: string
  /** Where to make it. The system temp folder by default. */
  dir?: string
}

function templateOf(opts: TempDirOptions): string {
  const base = opts.dir ?? tmpdir()
  // mkdtemp appends six random characters to its argument, so an empty prefix needs the separator itself.
  return opts.prefix ? join(base, opts.prefix) : `${base}${sep}`
}

/** Make a new, empty directory and return its path. */
export function makeTempDir(opts: TempDirOptions = {}): Promise<string> {
  return fs.mkdtemp(templateOf(opts))
}

/** `makeTempDir`, blocking. */
export function makeTempDirSync(opts: TempDirOptions = {}): string {
  return mkdtempSync(templateOf(opts))
}

/** The system error code an error carries (`ENOENT`, `EEXIST`, …), if any. */
export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * What kind of error this was, for a log line that must not carry the message (a message can hold a path): the
 * system code (`EACCES`, `ENOENT`, …) when there is one, else the error's name, else `Error`.
 */
export function errorKind(error: unknown): string {
  return errorCode(error) ?? (error instanceof Error ? error.name : 'Error')
}

/** True when the path does not exist (`ENOENT`). */
export function isNotFound(error: unknown): boolean {
  return errorCode(error) === 'ENOENT'
}

/** True when the path already exists (`EEXIST`). */
export function isAlreadyExists(error: unknown): boolean {
  return errorCode(error) === 'EEXIST'
}

/** True when the operating system refused the operation (`EACCES`, `EPERM`). */
export function isPermissionDenied(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'EACCES' || code === 'EPERM'
}

/** True when a file operation met a directory (`EISDIR`). */
export function isADirectory(error: unknown): boolean {
  return errorCode(error) === 'EISDIR'
}
