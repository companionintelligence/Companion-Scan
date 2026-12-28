/**
 * The name a walk's file gives its scan: "room-scan-2026-12-16T08-44-33", or an autosave's "autosave-room-scan-...". It is
 * no name a person gave the scan, so what shows the scan goes by its room's name, or when it was made, instead. Read through
 * ownScanName (src/world/scan-name.ts): the editor's Scans rows (src/viewer/picked-panel-model.ts), the event a Memory push
 * sends (server/memory_push.ts) and the other places a scan is named.
 *
 * Browser-safe and free of the DOM.
 */
export function isWalkFileName(name: string): boolean {
  return /^(autosave-)?room-scan-\d{4}-\d\d-\d\dT/.test(name)
}
