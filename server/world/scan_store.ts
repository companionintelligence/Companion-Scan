/**
 * Writing an uploaded scan so that nothing can read it half made.
 *
 * Every read of a world lists the `.glb` files in the scans directory and builds a row for any it has not seen,
 * from the `.glb` and its sidecar `.json`. The upload route used to create the `.glb`, write its bytes, and only then
 * write the sidecar. A world read that fell between the last two steps (the optimize job pump reads the world on its
 * own, and so does every open editor) listed a scan whose calibration it could not see yet, froze its row at the GPS or
 * grid placement, and the stamp that "Reset to calibrated" goes back to (`ScanManifest.calibratedLocalToWorld`) was
 * taken from that wrong row for good.
 *
 * So the order here is the reverse of what a reader needs to never see a half-made scan:
 *
 *   1. claim the name with a `<name>.glb.part` file (exclusive create, so two uploads cannot take one name),
 *   2. write the bytes into it, and the scan's crops beside it (`<name>.crops/`, server/scan_crops.ts),
 *   3. write the sidecar to a temporary name and rename it into place, and the RoomPlan room the same way when the upload
 *      carried one (`<name>.roomplan.json`, server/room_plan.ts),
 *   4. rename the `.part` to `.glb`.
 *
 * A reader lists `.glb` files only, so until step 4 there is nothing to list, and when the `.glb` appears it is
 * whole and its sidecar is already there. A rename is atomic on one filesystem, so there is no moment in between.
 *
 * A crash between the steps leaves a `.part` (and perhaps a sidecar) that nothing reads: no half-made scan, but some
 * bytes on disk until someone deletes them.
 *
 * Node APIs live here and not in patch_validate.ts, which the browser's rules (ADR 0002) keep Node-free.
 */

/** The ending of a scan that is still being written. It is not `.glb`, so no listing of scans includes it. */
import * as fs from 'node:fs/promises'
import { isNotFound, isAlreadyExists, replaceFile } from '../fs_util.ts'
import { ROOM_PLAN_SUFFIX } from '../room_plan.ts'
import { cropsDirOf, isCropFileName } from '../scan_crops.ts'
import { DERIVED_SCAN_GLB_RE } from '../../src/shared/scan-layers.ts'
import type { FileHandle } from 'node:fs/promises'

export const PART_SUFFIX = '.part'

/** Where the write has got to, for a test that wants to look at the scans directory between two steps. */
export type StoreStep = 'claimed' | 'bytes-written' | 'sidecar-written' | 'published'

export interface StoreRequest {
  dir: string
  /** The timestamp the file name starts with. */
  ts: number
  /** The name the sender gave the file, already made safe, with or without `.glb`. */
  safeName: string
  /**
   * The file's bytes, or how to make them from the name it is stored under, once that is claimed: a GLB whose crops
   * are referenced by the scan's name (server/scan_crops.ts `glbWithCropsAt`).
   */
  bytes: Uint8Array | ((filename: string) => Uint8Array)
  /** The scan's crops, by objectId, written to `<name>.crops/<objectId>.jpg` before the `.glb` appears. */
  crops?: ReadonlyMap<string, Uint8Array>
  /** The text of the sidecar, or null when the upload carried none. */
  sidecar: string | null
  /** The text of the RoomPlan room to keep beside the scan (server/room_plan.ts), or null or absent when there is none. */
  room?: string | null
  /** Called after each step and before the next one. An error it throws is the write's error. */
  observe?: (step: StoreStep) => void | Promise<void>
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await fs.rm(path)
  } catch {
    // Already gone, or not ours to worry about: the write's own error is the one worth reporting.
  }
}

/** What `writeAll` needs of a file: `FileHandle#write`, which says how many bytes it took. */
export interface ByteSink {
  write(bytes: Uint8Array): Promise<{ bytesWritten: number }>
}

/**
 * How much of a scan one `write` is given. FileHandle#write refuses more than 2147483647 bytes at once
 * (ERR_OUT_OF_RANGE), which a scan does not reach at the default UPLOAD_MAX_SCAN_BYTES but can under a raised one.
 */
const WRITE_PIECE = 16 * 1024 * 1024

/** Every byte of `bytes`, a piece at a time: a single `write` may take fewer than it is given. */
export async function writeAll(handle: ByteSink, bytes: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < bytes.byteLength) {
    offset += (await handle.write(bytes.subarray(offset, Math.min(bytes.byteLength, offset + WRITE_PIECE)))).bytesWritten
  }
}

/** Writes a scan's crops into `cropsDir`, each as `<objectId>.jpg`: an upload's, and a replacement's (scan_replace.ts). */
export async function writeCrops(cropsDir: string, crops: ReadonlyMap<string, Uint8Array>): Promise<void> {
  await fs.mkdir(cropsDir, { recursive: true })
  for (const [objectId, crop] of crops) {
    // Named by objectId only: a name that could leave the folder is never written.
    if (isCropFileName(`${objectId}.jpg`)) await fs.writeFile(`${cropsDir}/${objectId}.jpg`, crop)
  }
}

/**
 * Stores the scan and returns the file name it was given: `<ts>_<name>.glb`, or with a suffix when that name was taken.
 * A name that ends like a file made from a scan (`room.splat.glb`, `room.opt.glb`: src/shared/scan-layers.ts) has its
 * last dot made a dash, `<ts>_room-splat.glb`: under its own name `<ts>_room.opt.glb` would be stored and never listed,
 * and `<ts>_room.splat.glb` would be a scan only while no `<ts>_room.glb` sat beside it (isDerivedScanFile).
 */
export async function storeUploadedScan(request: StoreRequest): Promise<string> {
  const { dir, ts, sidecar, observe } = request
  const room = request.room ?? null
  const named = request.safeName.replace(/\.glb$/, '')
  const stem = DERIVED_SCAN_GLB_RE.test(`${named}.glb`) ? named.replace(/\.(?=[^.]*$)/, '-') : named

  // The name is claimed by the filesystem and not by a check followed by a write, which two uploads can both win.
  let filename: string | null = null
  let handle: FileHandle | null = null
  for (let attempt = 0; attempt < 8; attempt++) {
    const suffix = attempt === 0 ? '' : `-${crypto.randomUUID().slice(0, 8)}`
    const candidate = `${ts}_${stem}${suffix}.glb`
    let claim: FileHandle
    try {
      claim = await fs.open(`${dir}/${candidate}${PART_SUFFIX}`, 'wx')
    } catch (error) {
      if (isAlreadyExists(error)) continue
      throw error
    }
    // An upload that finished before this claim has no `.part` left to collide with, but its `.glb` is there.
    if (await exists(`${dir}/${candidate}`)) {
      await claim.close()
      await removeQuietly(`${dir}/${candidate}${PART_SUFFIX}`)
      continue
    }
    filename = candidate
    handle = claim
    break
  }
  if (!filename || !handle) throw new Error(`could not allocate a unique filename for ${request.safeName} after 8 attempts`)

  const claimedFile: FileHandle = handle
  const final = `${dir}/${filename}`
  const part = `${final}${PART_SUFFIX}`
  const sidecarPath = final.replace(/\.glb$/, '.json')
  const cropsDir = `${dir}/${cropsDirOf(filename)}`
  let cropsStored = false
  const sidecarTemp = `${sidecarPath}.${crypto.randomUUID()}.tmp`
  const roomPath = final.replace(/\.glb$/, ROOM_PLAN_SUFFIX)
  const roomTemp = `${roomPath}.${crypto.randomUUID()}.tmp`
  let sidecarStored = false
  let roomStored = false
  let published = false
  let open = true
  const closeClaim = async (): Promise<void> => {
    if (!open) return
    open = false
    await claimedFile.close()
  }
  try {
    await observe?.('claimed')
    try {
      await writeAll(claimedFile, typeof request.bytes === 'function' ? request.bytes(filename) : request.bytes)
    } finally {
      await closeClaim()
    }
    await observe?.('bytes-written')
    if (request.crops && request.crops.size > 0) {
      cropsStored = true
      await writeCrops(cropsDir, request.crops)
    }
    if (sidecar !== null) {
      await fs.writeFile(sidecarTemp, sidecar)
      await replaceFile(sidecarTemp, sidecarPath)
      sidecarStored = true
    }
    if (room !== null) {
      await fs.writeFile(roomTemp, room)
      await replaceFile(roomTemp, roomPath)
      roomStored = true
    }
    await observe?.('sidecar-written')
    await replaceFile(part, final)
    published = true
    await observe?.('published')
    return filename
  } catch (error) {
    // Nothing of a scan that did not arrive is left behind for a reader to find. One that did arrive keeps what it has.
    await closeClaim()
    if (!published) {
      await removeQuietly(part)
      await removeQuietly(sidecarTemp)
      if (sidecarStored) await removeQuietly(sidecarPath)
      await removeQuietly(roomTemp)
      if (roomStored) await removeQuietly(roomPath)
      if (cropsStored) await fs.rm(cropsDir, { recursive: true, force: true }).catch(() => {})
    }
    throw error
  }
}
