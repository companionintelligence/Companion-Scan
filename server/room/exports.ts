import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNotFound } from '../fs_util.ts'
import { scanIdFor } from '../scan_id.ts'
import { sessionDirPath } from '../session_id.ts'
import { roomFile } from './reconstruct.ts'
import { isOwnedBy, ownerFromRecord, type ScanOwner } from '../scan_owner.ts'

export const ROOM_EXPORTS = {
  'room.obj.zip': { format: 'obj', label: 'OBJ and materials', mime: 'application/zip' },
  'room.usdz': { format: 'usdz', label: 'USDZ', mime: 'model/vnd.usdz+zip' },
  'room.fbx': { format: 'fbx', label: 'FBX', mime: 'application/octet-stream' },
  'estimate.glb': { format: 'estimate', label: 'MapAnything point estimate', mime: 'model/gltf-binary' },
  'capture.zip': { format: 'capture', label: 'Calibrated capture', mime: 'application/zip' },
} as const
export type RoomExport = keyof typeof ROOM_EXPORTS

export function roomArtifacts(filename: string, mesh: boolean, photos: boolean, blender: boolean) {
  return (Object.keys(ROOM_EXPORTS) as RoomExport[]).flatMap((file) => {
    const { format, label } = ROOM_EXPORTS[file]
    if (format === 'estimate') return [] // Offered separately only for a validated completed candidate.
    if (format === 'capture' ? !photos : !mesh || (format !== 'obj' && !blender)) return []
    return [{ type: 'room-' + format, label, url: '/scans/' + encodeURIComponent(filename) + '/' + file }]
  })
}

// Never accept a session path from a scan sidecar. Cross-check the server's
// forward association, the reverse association and both recorded owners.
export function canExportCapture(filename: string, id: string, session: Record<string, unknown> | undefined,
  scan: Record<string, unknown>, caller: ScanOwner | null, guarded: boolean) {
  if (!session || session.sessionId !== id || session.glbFilename !== filename || scan.sessionId !== id) return false
  if (session.registeredScanId != null && session.registeredScanId !== scanIdFor(filename)) return false
  const owners = [ownerFromRecord(session), ownerFromRecord(scan)]
  if ((Object.hasOwn(session, 'owner') && !owners[0]) || (Object.hasOwn(scan, 'owner') && !owners[1])) return false
  const known = owners.filter((o) => o !== null)
  return (!guarded || known.length > 0) && known.every((o) => isOwnedBy(o, caller))
}

// A registered headset walk has a synthetic <sessionId>.glb name. Its actual scan
// record is the JSON sidecar. Never treat an arbitrary missing upload as such a walk.
// Call before and after export to catch a deletion, replacement or reassignment.
export async function roomExportIdentity(scansDir: string, sessionsDir: string, filename: string,
  sessionDeleting: (id: string) => boolean): Promise<string | null> {
  try {
    const original = await lstat(join(scansDir, filename)).catch(err => {
      if (!isNotFound(err)) throw err
      return null
    })
    if (original) return original.isFile() ? 'glb:' + [original.dev, original.ino, original.mtimeMs].join(':') : null
    const id = filename.slice(0, -4)
    const dir = sessionDirPath(sessionsDir, id)
    if (!dir || sessionDeleting(id) || !(await lstat(dir)).isDirectory()) return null
    const sidecar = join(scansDir, id + '.json')
    const sessionFile = join(dir, 'session.json')
    const stat = await lstat(sidecar)
    if (!stat.isFile() || !(await lstat(sessionFile)).isFile()) return null
    const scan = JSON.parse(await readFile(sidecar, 'utf8'))
    const record = JSON.parse(await readFile(sessionFile, 'utf8'))
    if (scan?.sessionId !== id || record?.sessionId !== id ||
        (record.glbFilename != null && record.glbFilename !== filename) ||
        (record.registeredScanId != null && record.registeredScanId !== scanIdFor(filename))) return null
    return 'session:' + [stat.dev, stat.ino, stat.mtimeMs].join(':')
  } catch {
    return null
  }
}

export async function readRoomModel(scansDir: string, filename: string) {
  const path = join(scansDir, roomFile(filename))
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size < 40 || stat.size > 96 * 1024 ** 2) throw Error('Invalid room model')
  return readFile(path)
}
