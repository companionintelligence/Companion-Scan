import type { RawDetection } from './prompt.ts'
import type { ScanMode } from '../shared/api-base.ts'

export const modeCopy = {
  local: { title: 'Local', hint: 'Detect and save here. No uploads.' },
  hybrid: { title: 'Hybrid', hint: 'Detect here. Keep a copy and send the map and approved photos to your server.' },
  server: { title: 'Server', hint: 'Send photos to your server for detection and saving.' },
}

type ModelState = { status: string, action: string }
interface Bridge {
  detect(input: { jpeg: string, name: boolean }): Promise<{ detections: RawDetection[], suggestion?: string }>
  state(): Promise<ModelState>
  manage(): Promise<ModelState>
}

export function localBridge(): Bridge | undefined {
  return (globalThis as { Capacitor?: { Plugins?: { ScanLocal?: Bridge } } }).Capacitor?.Plugins?.ScanLocal
}

export function nativeDetection(mode: ScanMode | null): boolean {
  return mode === 'local' || mode === 'hybrid'
}

/** Detection on this phone gave no answer for a photo. The photo itself is stored already. */
export class LocalDetectionError extends Error {
  constructor(message = 'Local detection unavailable') {
    super(message)
    this.name = 'LocalDetectionError'
  }
}

/** The bridge receives just this photo. Local failures never trigger a server fallback. */
export async function detectHere(blob: Blob, tapped: boolean): Promise<RawDetection[]> {
  const bridge = localBridge()
  if (!bridge || blob.size > 12_000_000) throw new LocalDetectionError()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))))
  const { detections, suggestion } = await bridge.detect({ jpeg: parts.join(''), name: tapped })
    .catch((error: unknown) => { throw new LocalDetectionError((error as Error | null)?.message) })
  if (suggestion && detections[0]) detections[0].description = 'Local suggestion · ' + suggestion
  return detections
}
