/**
 * Reading ground-truth rooms and predictions from the disk: one file, or a folder of `.json` files (the top level of the
 * folder only, in name order). A folder may hold files that are neither, a Scan worlds folder for one (its sibling
 * files are skipped and named in the result); a file that is of a known kind and wrong is an error, never skipped.
 *
 * The room and the scan of a prediction file that does not say come from its name: `<roomId>.json` or
 * `<roomId>.<scanId>.json`, split at the first dot.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { adaptPredictions, detectShape } from './adapters.ts'
import { FormatError, TRUTH_FORMAT, isRecord, parseTruthRoom, type PredictionSet, type TruthRoom } from './format.ts'

export interface Skipped {
  file: string
  reason: string
}

/** The room id and scan id a prediction file name gives: `living.scan-b.json` is room `living`, scan `scan-b`. */
export function idsFromFileName(fileName: string): { roomId: string; scanId?: string } {
  const stem = basename(fileName).replace(/\.json$/i, '')
  const dot = stem.indexOf('.')
  return dot < 0 ? { roomId: stem } : { roomId: stem.slice(0, dot), scanId: stem.slice(dot + 1) }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new FormatError(`${basename(path)}: not valid JSON (${error instanceof Error ? error.message : String(error)})`)
  }
}

/** A file as a list of one, a folder as its `.json` files, or an error that says the path is not there. */
function jsonFiles(path: string): { files: string[]; isFolder: boolean } {
  let info
  try {
    info = statSync(path)
  } catch {
    throw new FormatError(`${path}: no such file or folder`)
  }
  if (!info.isDirectory()) return { files: [path], isFolder: false }
  const names = readdirSync(path).filter((name) => name.toLowerCase().endsWith('.json') && !name.startsWith('.')).sort()
  return { files: names.map((name) => join(path, name)), isFolder: true }
}

/** The ground-truth rooms in a file or a folder. */
export function loadTruth(path: string): { rooms: TruthRoom[]; skipped: Skipped[] } {
  const { files, isFolder } = jsonFiles(path)
  const rooms: TruthRoom[] = []
  const skipped: Skipped[] = []
  for (const file of files) {
    const value = readJson(file)
    if (isFolder && !(isRecord(value) && value['format'] === TRUTH_FORMAT)) {
      skipped.push({ file: basename(file), reason: `not a ground-truth room file (no "format": "${TRUTH_FORMAT}")` })
      continue
    }
    const room = parseTruthRoom(value, basename(file))
    if (rooms.some((other) => other.roomId === room.roomId)) throw new FormatError(`${basename(file)}: the room "${room.roomId}" is already given by another file`)
    rooms.push(room)
  }
  if (rooms.length === 0) throw new FormatError(`${path}: no ground-truth room files found`)
  return { rooms, skipped }
}

/** The prediction sets in a file or a folder. `roomId` names the room for every set read, which a single file may need. */
export function loadPredictions(path: string, options: { roomId?: string } = {}): { sets: PredictionSet[]; skipped: Skipped[] } {
  const { files, isFolder } = jsonFiles(path)
  const sets: PredictionSet[] = []
  const skipped: Skipped[] = []
  for (const file of files) {
    const value = readJson(file)
    if (isFolder && detectShape(value) === null) {
      skipped.push({ file: basename(file), reason: 'not a prediction file (its shape is none of the ones the adapters read)' })
      continue
    }
    const named = idsFromFileName(file)
    const set = adaptPredictions(value, basename(file), { roomId: options.roomId ?? named.roomId, ...(named.scanId === undefined ? {} : { scanId: named.scanId }) })
    if (sets.some((other) => other.roomId === set.roomId && other.scanId === set.scanId)) {
      throw new FormatError(`${basename(file)}: room "${set.roomId}" scan "${set.scanId}" is already given by another file`)
    }
    sets.push(set)
  }
  if (sets.length === 0) throw new FormatError(`${path}: no prediction files found`)
  return { sets, skipped }
}
