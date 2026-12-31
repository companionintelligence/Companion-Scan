/**
 * The 3D models a phone app keeps itself when it has no Scan server to send them to: the scan's GLB, and the room
 * RoomPlan took as JSON beside it, written and shared by the ScanAR plugin (KeptModels.java and ScanARPlugin+Models.swift). The
 * start screen lists them, each with Share and Delete.
 */
import { scanARPlugin, type NativeKeptFile } from '../ar/native-bridge.ts'
import type { LidarCloud } from '../scene/lidar-cloud.ts'
import type { PointCloud } from '../scene/pointcloud.ts'
import type { WalkKind } from './fp/room-name.ts'
import type { RoomPlanRoom } from '../world/types.ts'
import { KEPT_MODEL_NAMES_KEY } from '../shared/storage-keys.ts'
import { askSheet } from './ask-sheet.ts'
import { openShellDialog } from './shell-dialog.ts'

/** The most of a file that crosses the bridge in one call. */
export const PART_BYTES = 768 * 1024

/** Said where a kept model is shared: its GLB records the walk's position, in the scene's extras (src/export/gltf.ts). */
export const MODEL_LOCATION_NOTE = 'If location was on, the model file includes where it was scanned.'

/** Whether this app can keep a model on the phone, even without an AR session. */
export function canKeepModels(): boolean {
  return typeof scanARPlugin()?.writeKeptFile === 'function'
}

/** The room's file name beside a model's. */
export const roomFileName = (model: string): string => model.replace(/\.glb$/, '.roomplan.json')

/** What the person called each kept model, by its file name. Only text for the list: a model is kept with or without it. */
function keptTitles(): Record<string, string> {
  try {
    const kept: unknown = JSON.parse(globalThis.localStorage?.getItem(KEPT_MODEL_NAMES_KEY) ?? '{}')
    return Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
}

function saveKeptTitle(name: string, title: string | null): void {
  const titles = keptTitles()
  if (title) titles[name] = title
  else if (name in titles) delete titles[name]
  else return
  try {
    globalThis.localStorage?.setItem(KEPT_MODEL_NAMES_KEY, JSON.stringify(titles))
  } catch {
    // Storage is blocked or full: the list shows the model by its date.
  }
}

/** The name a kept model was saved under, or null with none. */
export const keptModelTitle = (name: string): string | null => {
  const titles = keptTitles()
  return Object.hasOwn(titles, name) ? titles[name]! : null
}

/**
 * Writes the model, and the room beside it when there is one, with what the person called it for the list. Rejects when
 * either file could not be written.
 */
export async function keepModel(glb: ArrayBuffer, name: string, room: RoomPlanRoom | null, title: string | null = null): Promise<void> {
  // A GLB is a visible scan. Send it only after the room, even on an older bridge that commits each file.
  if (room) await keepFile(roomFileName(name), new TextEncoder().encode(JSON.stringify(room)), true)
  await keepFile(name, new Uint8Array(glb), room !== null)
  saveKeptTitle(name, title)
}

async function keepFile(name: string, bytes: Uint8Array, paired: boolean): Promise<void> {
  const plugin = scanARPlugin()
  if (!plugin?.writeKeptFile) throw new Error('This app cannot keep files on this phone.')
  for (let from = 0, index = 0; ; from += PART_BYTES, index += 1) {
    const last = from + PART_BYTES >= bytes.length
    await plugin.writeKeptFile({ name, data: base64(bytes.subarray(from, from + PART_BYTES)), index, last, paired })
    if (last) return
  }
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** The kept models, newest first. */
export async function listKeptModels(): Promise<NativeKeptFile[]> {
  const plugin = scanARPlugin()
  if (!plugin?.listKeptFiles) return []
  const { files } = await plugin.listKeptFiles()
  return files.filter((file) => file.name.endsWith('.glb')).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Opens the share sheet with a model, and its room when it has one. */
export async function shareKeptModel(name: string): Promise<void> {
  await scanARPlugin()?.shareKeptFiles?.({ names: [name, roomFileName(name)] })
}

/** Deletes a model, and its room when it has one. */
export async function deleteKeptModel(name: string): Promise<void> {
  await scanARPlugin()?.deleteKeptFiles?.({ names: [name, roomFileName(name)] })
  saveKeptTitle(name, null)
}

// Match the room-collapse check in scripts/audit-scan-glb.mjs. Only observed geometry
// counts here. A trajectory and the padded floor that the exporter draws can both span metres.
export function partialRoom(
  kind: WalkKind, cloud: Pick<PointCloud, 'hasSpan'>, lidar: Pick<LidarCloud, 'hasSpan'>, surfaces: number,
): boolean {
  const minSpanM = 0.25
  return kind !== 'object' && surfaces === 0 && !cloud.hasSpan(minSpanM) && !lidar.hasSpan(minSpanM)
}

export function formatKeptBytes(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return 'Size unavailable'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

// Persist the hint across restarts without opening a large GLB or creating another sidecar.
const PARTIAL_ROOM_PREFIX = 'room-scan-partial'

/** The export timestamp only resolves seconds. A retry must never overwrite a scan or inherit its RoomPlan file. */
export function keptModelPrefix(partial: boolean): string {
  return `${partial ? PARTIAL_ROOM_PREFIX : 'room-scan'}-${crypto.randomUUID()}`
}

const isPartial = (model: NativeKeptFile): boolean => model.name.startsWith(PARTIAL_ROOM_PREFIX + '-')

const savedOn = (createdAt: string): string =>
  new Date(createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' })

/** The start screen's way to the kept models: shown once there is one. */
export function mountKeptModels(doc: Document = document): void {
  const button = doc.getElementById('kept-models-btn')
  if (!button || !canKeepModels()) return
  const refresh = async (): Promise<void> => {
    const models = await listKeptModels()
    button.hidden = models.length === 0
    button.textContent = models.some(isPartial)
      ? `Saved scans on this phone (${models.length})`
      : `3D models on this phone (${models.length})`
  }
  const failed = (error: unknown): void => console.warn('[kept models]', error)
  button.addEventListener('click', () => void openKeptModels(() => void refresh().catch(failed), doc).catch(failed))
  void refresh().catch(failed)
}

/** The list, with Share and Delete on each model. `changed` runs after one is deleted. */
async function openKeptModels(changed: () => void, doc: Document): Promise<void> {
  const models = await listKeptModels()
  const intro = doc.createElement('p')
  intro.textContent = `These scans stay on this phone. Share a scan to save a copy elsewhere. ${MODEL_LOCATION_NOTE}`
  const rows = models.map((model) => {
    const row = doc.createElement('div')
    row.className = 'cs-notice kept-model'
    const label = doc.createElement('p')
    const title = keptModelTitle(model.name)
    label.textContent = `${title ? `${title} · ` : ''}${isPartial(model) ? 'Partial scan · ' : ''}${savedOn(model.createdAt)} · ${formatKeptBytes(model.bytes)}`
    const actions = doc.createElement('div')
    actions.className = 'cs-actions'
    const share = doc.createElement('button')
    share.type = 'button'
    share.className = 'cs-btn cs-btn-primary'
    share.textContent = 'Share'
    share.addEventListener('click', () => {
      void shareKeptModel(model.name).catch((error: unknown) => console.warn('[kept models] could not share', error))
    })
    const remove = doc.createElement('button')
    remove.type = 'button'
    remove.className = 'cs-btn cs-btn-quiet'
    remove.textContent = 'Delete'
    remove.addEventListener('click', () => {
      void askSheet({
        title: isPartial(model) ? 'Delete this partial scan?' : 'Delete this model?',
        lines: ['This phone holds the only copy the app made. This cannot be undone.'],
        confirm: 'Delete',
        cancel: 'Keep it',
        danger: true,
      }, doc).then(async (yes) => {
        if (!yes) return
        await deleteKeptModel(model.name)
        row.remove()
        changed()
        if (!dialog.querySelector('.kept-model')) dialog.close()
      }).catch((error: unknown) => console.warn('[kept models] could not delete', error))
    })
    actions.append(share, remove)
    row.append(label, actions)
    return row
  })
  const dialog = openShellDialog(models.some(isPartial) ? 'Saved scans on this phone' : '3D models on this phone', [intro, ...rows], doc)
}
