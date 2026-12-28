/**
 * Gives the person a file this page holds. A browser and the desktop app save it. A phone app opens the share sheet with it,
 * where it can be kept or sent on: a WebView gives a blob: link to nobody. The app's own plugin first writes the file to its
 * private cache (ScanExport, on both phones), and Capacitor's Share lets the app that is chosen read it.
 */
import { isCapacitorShell } from './api-base.ts'

interface SharePlugins {
  ScanExport?: { prepare(file: { name: string, base64: string }): Promise<{ uri: string }> }
  Share?: { share(options: { files: string[] }): Promise<unknown> }
}

/** The most a phone's plugin takes. The file crosses to it as text, all of it at once. */
export const MOST_SHARED_BYTES = 32 * 1024 * 1024

/** How long a link to the file stays good once it is followed. */
const LINK_LASTS_MS = 60_000

/** `name` as the phones' plugin takes one: ASCII letters, digits, `_` and `-`, then one ending (ScanExportFiles.java). */
export function sharedName(name: string): string {
  const dot = name.lastIndexOf('.')
  const stem = name.slice(0, dot).normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+/, '')
  return `${stem.slice(0, 180).replace(/-+$/, '') || 'scan'}${name.slice(dot).toLowerCase()}`
}

/** The share sheet with `file` on it. False when it was closed with nothing chosen, or `signal` came first. */
async function shareFile(name: string, file: Blob, signal?: AbortSignal): Promise<boolean> {
  const plugins = (globalThis as { Capacitor?: { Plugins?: SharePlugins } }).Capacitor?.Plugins
  if (!plugins?.ScanExport || !plugins.Share) throw new Error('Missing native share support')
  if (file.size > MOST_SHARED_BYTES) throw new RangeError('File too large to share')
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  if (signal?.aborted) return false
  const { uri } = await plugins.ScanExport.prepare({ name, base64 })
  if (signal?.aborted) return false
  if (!uri?.startsWith('file://')) throw new Error('Invalid file URL')
  try {
    await plugins.Share.share({ files: [uri] })
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || /cancel/i.test(error.message))) return false
    throw error
  }
  return true
}

/**
 * Saves `file` as `name`, or shares it from a phone app. What became of it: `saving` once a download has begun, `shared`
 * after the share sheet, and `left` when that was closed with nothing chosen. A phone app throws a RangeError for a file over
 * {@link MOST_SHARED_BYTES}. The download begins before this first waits, so a tap that calls it still counts as one.
 */
export async function saveFile(doc: Document, name: string, file: Blob, signal?: AbortSignal): Promise<'saving' | 'shared' | 'left'> {
  if (isCapacitorShell()) return await shareFile(sharedName(name), file, signal) ? 'shared' : 'left'
  const link = doc.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), LINK_LASTS_MS)
  return 'saving'
}
