#!/usr/bin/env node
/**
 * Whether the native libraries of an APK or an app bundle load on devices with 16 KB memory pages, which Google Play
 * requires of app updates from 2027-02-01:
 *
 *   node scripts/native/check-page-size.mjs [--expect-libs] <app.apk | app.aab> [...]
 *
 * Every 64-bit library (lib/arm64-v8a and lib/x86_64, under a module folder in a bundle) must be a 64-bit ELF file
 * whose loadable segments are all aligned to at least 16 KB (p_align >= 0x4000). --expect-libs also fails a package
 * with no such library, for one that is known to ship some. This reads the libraries only: how an APK places its
 * uncompressed libraries in the zip is zipalign's check (zipalign -c -P 16 -v 4), and how Google Play places a
 * bundle's is in the bundle's config (bundletool dump config: PAGE_ALIGNMENT_16K).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipEntry } from './third-party-notices.mjs'

export const PAGE_16K = 0x4000

/** The 64-bit native libraries of an APK (lib/<abi>/) or a bundle (<module>/lib/<abi>/). 32-bit ones need no 16 KB. */
export const NATIVE_LIBRARY = /(?:^|\/)lib\/(?:arm64-v8a|x86_64)\/[^/]+\.so$/

/**
 * A ZIP archive's entry names, from its central directory.
 * @param {Buffer} zip
 * @returns {string[]}
 */
export function zipNames(zip) {
  let end = -1
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === 0x06054b50) {
      end = at
      break
    }
  }
  if (end < 0) throw new Error('not a ZIP archive: no end of central directory')
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  if (count === 0xffff || at === 0xffffffff) throw new Error('a ZIP64 archive, which this check does not read')
  const names = []
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`a damaged ZIP central directory, at entry ${i}`)
    const length = zip.readUInt16LE(at + 28)
    names.push(zip.toString('utf8', at + 46, at + 46 + length))
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return names
}

/**
 * The smallest alignment (p_align) of a 64-bit little-endian ELF file's loadable (PT_LOAD) segments.
 * @param {Buffer} elf
 * @returns {number}
 */
export function elfLoadAlignment(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file')
  if (elf[4] !== 2) throw new Error('not a 64-bit ELF file')
  if (elf[5] !== 1) throw new Error('not a little-endian ELF file')
  const table = Number(elf.readBigUInt64LE(0x20))
  const entrySize = elf.readUInt16LE(0x36)
  const count = elf.readUInt16LE(0x38)
  let smallest = null
  for (let i = 0; i < count; i++) {
    const at = table + i * entrySize
    if (at + 56 > elf.length) throw new Error('its program headers run past the end of the file')
    if (elf.readUInt32LE(at) !== 1) continue // not PT_LOAD
    const alignment = Number(elf.readBigUInt64LE(at + 48))
    smallest = smallest === null ? alignment : Math.min(smallest, alignment)
  }
  if (smallest === null) throw new Error('it has no loadable segment')
  return smallest
}

/**
 * The 64-bit libraries of a package, each with its smallest load alignment, or why it could not be read.
 * @param {Buffer} zip
 * @returns {Array<{ name: string, alignment?: number, error?: string }>}
 */
export function nativeLibraries(zip) {
  return zipNames(zip).filter((name) => NATIVE_LIBRARY.test(name)).sort().map((name) => {
    try {
      return { name, alignment: elfLoadAlignment(/** @type {Buffer} */ (zipEntry(zip, name))) }
    } catch (err) {
      return { name, error: err instanceof Error ? err.message : String(err) }
    }
  })
}

/**
 * What stops a package's libraries from loading on a 16 KB device. Empty when nothing does.
 * @param {Array<{ name: string, alignment?: number, error?: string }>} libraries as nativeLibraries reads them
 * @param {{ expectLibraries?: boolean }} [options]
 * @returns {string[]}
 */
export function pageSizeProblems(libraries, { expectLibraries = false } = {}) {
  const problems = libraries.flatMap((library) => {
    if (library.error !== undefined) return [`${library.name}: ${library.error}`]
    if ((library.alignment ?? 0) < PAGE_16K) {
      return [`${library.name}: a loadable segment is aligned to 0x${(library.alignment ?? 0).toString(16)}, under 0x4000 (16 KB)`]
    }
    return []
  })
  if (expectLibraries && !libraries.length) problems.push('it holds no 64-bit native library, though it should')
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const expectLibraries = args.includes('--expect-libs')
  const files = args.filter((arg) => !arg.startsWith('--'))
  if (!files.length) throw new Error('usage: check-page-size.mjs [--expect-libs] <app.apk | app.aab> [...]')
  let failed = false
  for (const file of files) {
    const libraries = nativeLibraries(readFileSync(file))
    for (const library of libraries) {
      console.log(`${file}: ${library.name} ${library.error ?? `0x${library.alignment?.toString(16)}`}`)
    }
    const problems = pageSizeProblems(libraries, { expectLibraries })
    for (const problem of problems) console.error(`::error::${file}: ${problem} (16 KB memory pages, required by Google Play from 2027-02-01)`)
    if (problems.length) failed = true
    else console.log(`${file}: ${libraries.length} 64-bit native libraries, all aligned for 16 KB pages`)
  }
  if (failed) process.exit(1)
}
