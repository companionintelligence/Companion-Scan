/**
 * The files of a scan that a Place serves under its own routes (`GET /worlds/:slug/scans/...`, server/world/place_scan_files.ts),
 * and the editors' rule for asking for them there.
 *
 * A scan's files are also served from `/scans/<file>`, which asks for a Companion session once sign-in is on. A person who
 * opens a Place by its share link holds a world token and no session, so the editors ask the Place for what that token may
 * read: the scan's GLB and the optimizer's copies of it, its trained splat in each form and its manifests, its layers, its
 * floor plan and the files the editor's detection layers read, and the frames of a person's 4D sequence. Both sides take the
 * names from here, so a file the editor asks for through the Place is a file the Place serves.
 *
 * What is not here stays behind the session: the scan's sidecar (it names who made the scan), the solver's log, a camera
 * frame, and the files made on request (the LAS point cloud, the layered GLB).
 */

/** A scan's base name, which the files beside it start with: the one place the `.glb` suffix is taken off. */
export function scanArtifactBaseOf(filename: string): string {
  return filename.replace(/\.glb$/, '')
}

/** The suffixes, after a scan's base name, of the files beside it that a Place serves. */
export const PLACE_SCAN_ARTIFACT_SUFFIXES = [
  // The trained splat in each form, and the runs that made and fitted it.
  '.splat.ply',
  '.compressed.ply',
  '.sog',
  '.splat-train.manifest.json',
  // How the build kept beside it did. Not its splat, which nothing draws until it is put back.
  '.splat-other.manifest.json',
  '.splat-finish.manifest.json',
  '.splat-align.manifest.json',
  // What the editor's detection layers read.
  '.splat-detect.manifest.json',
  '.interactions.json',
  '.panoptic-lift.manifest.json',
  '.panoptic.detections.json',
  // The floor plan.
  '.floor-plan.manifest.json',
  '.floor-plan.json',
  '.floor-plan.svg',
  '.floor-plan.dxf',
  // A person's 4D sequence: its run index here, its frames under `<base>.4d/`.
  '.4d-capture.manifest.json',
] as const

/** The GLBs made from a scan that a Place serves: the optimizer's copy and previews, and the two layer files. */
const PLACE_DERIVED_GLB_RE = /\.(opt|lod\d+|lidar|splat)\.glb$/

/** The folder beside a scan that holds a 4D sequence's frames. */
export const PLACE_SEQUENCE_DIR_SUFFIX = '.4d'

/** A frame of a 4D sequence: the names the 4d-capture subsystem writes. */
export const PLACE_SEQUENCE_FRAME_RE = /^frame-\d{5}\.(sog|ply)$/

/** Whether `name` is the kind of file a Place serves beside a scan, by its name alone: a GLB, or one of the listed suffixes. */
export function isPlaceScanFileName(name: string): boolean {
  return name.endsWith('.glb') || PLACE_SCAN_ARTIFACT_SUFFIXES.some((suffix) => name.length > suffix.length && name.endsWith(suffix))
}

/**
 * The scan, among `scanFiles` (the file names of a Place's scans), that `name` is the GLB of or a file made from, or null
 * when `name` is neither: a name no scan of the Place accounts for is not served, whatever it is made of.
 */
export function placeScanFileOwner(name: string, scanFiles: Iterable<string>): string | null {
  const files = scanFiles instanceof Set ? scanFiles : new Set(scanFiles)
  if (name.endsWith('.glb') && files.has(name)) return name
  const bases: string[] = []
  const derived = PLACE_DERIVED_GLB_RE.exec(name)
  if (derived) bases.push(name.slice(0, derived.index))
  for (const suffix of PLACE_SCAN_ARTIFACT_SUFFIXES) {
    if (name.length > suffix.length && name.endsWith(suffix)) bases.push(name.slice(0, -suffix.length))
  }
  for (const base of bases) if (files.has(`${base}.glb`)) return `${base}.glb`
  return null
}

/** The scan, among `scanFiles`, that a 4D sequence's folder (`<base>.4d`) belongs to, or null. */
export function placeSequenceOwner(folder: string, scanFiles: Iterable<string>): string | null {
  if (!folder.endsWith(PLACE_SEQUENCE_DIR_SUFFIX) || folder.length === PLACE_SEQUENCE_DIR_SUFFIX.length) return null
  const owner = `${folder.slice(0, -PLACE_SEQUENCE_DIR_SUFFIX.length)}.glb`
  const files = scanFiles instanceof Set ? scanFiles : new Set(scanFiles)
  return files.has(owner) ? owner : null
}

/** `/worlds/<slug>/scans/<name>`: a scan's file through the Place that lists it. Each part is encoded once. */
export function worldScanFilePath(worldSlug: string, name: string): string {
  return `/worlds/${encodeURIComponent(worldSlug)}/scans/${encodeURIComponent(name)}`
}

/** A path under `/scans/` as the editors build it: a name, and at most one more part, then a query. */
const SCANS_PATH = /^\/scans\/([^/?#]+)(?:\/([^/?#]+))?(\?[^#]*)?$/

/**
 * Where a page that reads scans through its Place asks for the `/scans/...` path `path`: the Place's route for the same
 * file, with the query kept. A path the Place does not serve, such as a write, a download made on request or anything that is
 * not under `/scans/`, comes back as it is, and so does every path when the Place's slug is not known.
 */
export function placeScanFilePath(path: string, worldSlug: string): string {
  if (worldSlug === '') return path
  const match = SCANS_PATH.exec(path)
  if (!match) return path
  let name: string
  let part: string | undefined
  try {
    name = decodeURIComponent(match[1]!)
    part = match[2] === undefined ? undefined : decodeURIComponent(match[2])
  } catch {
    return path
  }
  const query = match[3] ?? ''
  const through = worldScanFilePath(worldSlug, name)
  if (part === undefined) return isPlaceScanFileName(name) ? `${through}${query}` : path
  if (part === 'layers' || part === 'manifest') return name.endsWith('.glb') ? `${through}/${part}${query}` : path
  return name.endsWith(PLACE_SEQUENCE_DIR_SUFFIX) && PLACE_SEQUENCE_FRAME_RE.test(part) ? `${through}/${encodeURIComponent(part)}${query}` : path
}
