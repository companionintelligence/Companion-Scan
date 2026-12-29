/**
 * "Match to neighbour" in the editor (G22): the provider viewer.ts registers with StitchTools.setNeighbourMatch.
 *
 * A click on the button asks it for a placement for the selected scan. It chooses the neighbour: of the loaded scans on
 * screen, the one whose footprint on the floor shares the most with the selected scan's, as the editor shows them now,
 * leaving out a scan filed under another area, which the server does not compare (`filedApart`). It sends the pair and
 * where the scan is shown to POST /worlds/:slug/neighbour-match (server/register/neighbour_match.ts), and turns the
 * answer into what StitchTools shows: a placement with the move and the fit in words, or a refusal with the server's
 * reason. It stores nothing and moves nothing: StitchTools puts the placement on the scan as an unsaved move, and only
 * Accept match or Save Transform saves it.
 *
 * The request names the neighbour and nothing of where it is drawn, because the server reads it where it is saved. So
 * while the neighbour has a move that is not saved nothing is sent: what the server would line the scan up with is not
 * what is on screen, and the person is told to save or discard that move first. The selected scan's own unsaved move is
 * where the match starts, as the person sees it. The proposal keeps where the neighbour was drawn when the request went
 * out, so StitchTools can drop the match once the neighbour moves.
 *
 * THREE is used for the footprints only, so the file runs under Node with the objects a test builds.
 */
import * as THREE from 'three'
import { scanGeometryBounds } from './scan-geometry-bounds.ts'
import {
  alreadyLinedUp,
  describeNeighbourFit,
  describeNeighbourMove,
  filedApart,
  type NeighbourMatchAnswer,
  type NeighbourMatchRequest,
} from '../world/neighbour-match.ts'
import type { ScanManifest, WorldProject } from '../world/types.ts'
import { matrixOf } from './stitch-session.ts'
import type { NeighbourMatchProvider, NeighbourMatchRefused, NeighbourProposal, NeighbourReference } from './stitch-tools.ts'

/** A scan's footprint on the floor in the Place frame, metres: the box of its points seen from above. */
export interface Footprint {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/**
 * Where a loaded scan's points lie on the floor, as the editor shows the scan now. Its point clouds when it has any,
 * else everything under its root (a mesh scan). Null when there is nothing to measure.
 */
export function footprintOf(root: THREE.Object3D, points: readonly THREE.Object3D[] = []): Footprint | null {
  root.updateMatrixWorld(true)
  const box = new THREE.Box3()
  if (points.length > 0) for (const cloud of points) box.expandByObject(cloud)
  else box.copy(scanGeometryBounds(root))
  if (box.isEmpty()) return null
  const footprint = { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }
  return Object.values(footprint).every(Number.isFinite) ? footprint : null
}

/** Square metres of floor the two footprints share: 0 when they do not overlap. */
export function sharedFloor(a: Footprint, b: Footprint): number {
  const across = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
  const along = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ)
  return across > 0 && along > 0 ? across * along : 0
}

function middlesApart(a: Footprint, b: Footprint): number {
  return Math.hypot((a.minX + a.maxX - b.minX - b.maxX) / 2, (a.minZ + a.maxZ - b.minZ - b.maxZ) / 2)
}

export interface NeighbourCandidate {
  scan: Pick<ScanManifest, 'scanId' | 'areaId'>
  footprint: Footprint
}

/**
 * The scan to match `moving` to: of the others not filed under another area, the one whose footprint shares the most
 * floor with it; when none shares any, the nearest, so the server can say how far apart they are. Null when there is none.
 */
export function chooseNeighbour(moving: NeighbourCandidate, others: readonly NeighbourCandidate[]): NeighbourCandidate | null {
  let best: NeighbourCandidate | null = null
  let bestShared = 0
  let bestApart = Number.POSITIVE_INFINITY
  for (const other of others) {
    if (other.scan.scanId === moving.scan.scanId || filedApart(moving.scan, other.scan)) continue
    const shared = sharedFloor(moving.footprint, other.footprint)
    const apart = middlesApart(moving.footprint, other.footprint)
    if (shared > bestShared || (shared === bestShared && apart < bestApart)) {
      best = other
      bestShared = shared
      bestApart = apart
    }
  }
  return best
}

/**
 * A scan in one of the editor's sentences, from the title the Scans tab gives it (`title`) and the words for when it was
 * made (`when`, null when nothing says). A title that is that time is "the scan from today at 2:16": the Scans tab's
 * "Today at 2:16" with its first letter in lower case, as `savedWhen` says it, so "9 Dec at 21:20" keeps its month. A name
 * is in quotes.
 */
export function scanInSentence(title: string, when: string | null): string {
  return when !== null && title === when ? `the scan from ${title.charAt(0).toLowerCase()}${title.slice(1)}` : `"${title}"`
}

/** A scan as `scanInSentence` says it, at the start of a sentence: "The scan from today at 2:16". A quoted name is as it was. */
function opening(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * What StitchTools shows for an answer: the placement with the move and the fit in words, or the server's reason.
 * `reference` is the neighbour as it was drawn when the request went out, which the proposal carries for StitchTools. Its
 * name is how the editor says it, which takes the place of the server's name for it (`"${scan.name || scan.filename}"`).
 * `movingName` is the server's name for the scan being matched: a refusal can name either scan ("... has no points to
 * compare."), so when the two go by the same name the refusal cannot say which it means and the server's sentence is kept.
 * A move too small for the match to measure (`alreadyLinedUp`) is marked `linedUp`. On a room that is lined up already,
 * StitchTools places nothing for it.
 */
export function proposalOf(answer: NeighbourMatchAnswer, reference?: NeighbourReference, movingName?: string): NeighbourProposal | NeighbourMatchRefused {
  const named = reference?.name ?? `"${answer.referenceName}"`
  if (answer.status !== 'proposed' || !answer.matrix) {
    if (!answer.message) return { refused: 'No match found.' }
    if (movingName === answer.referenceName) return { refused: answer.message }
    const quoted = `"${answer.referenceName}"`
    const said = answer.message.split(quoted).join(named)
    // The server opens some refusals with the name ("... has no points to compare."), so the sentence opens with it here.
    return { refused: answer.message.startsWith(quoted) ? opening(said) : said }
  }
  return {
    matrix: [...answer.matrix],
    label: `a match to ${named}`,
    ...(answer.move ? { move: describeNeighbourMove(answer.move) } : {}),
    ...(answer.fit ? { fit: describeNeighbourFit(answer.fit) } : {}),
    ...(answer.move && alreadyLinedUp(answer.move) ? { linedUp: true } : {}),
    ...(reference ? { reference } : {}),
  }
}

/** The sentence for a scan with nothing on screen to match it to. Nothing is sent: the server would have nothing to compare. */
export const NO_NEIGHBOUR_ON_SCREEN =
  'There is no other scan of this area on screen to match it to. Show the scan it overlaps, then match again.'

/**
 * The sentence for a neighbour with a move that is not saved, `name` as a sentence says it (`scanInSentence`). Nothing is
 * sent: the server would line the scan up with where the neighbour is saved, not where it is shown. "Discard" is the
 * editor's word for taking back a move not saved (Discard changes); Undo last save is off while there is one.
 */
export function unsavedNeighbourMessage(name: string): string {
  return `${opening(name)} has a move that is not saved. Save it or discard it, then match: a match lines up with where a scan is saved.`
}

/** What the provider reads from the editor. Everything is read when a match is asked for. */
export interface NeighbourMatchDeps {
  world(): Pick<WorldProject, 'shareSlug' | 'scans'> | null
  /** A scan the editor has loaded: its root and point clouds as shown. A scan switched off (`visible: false`) is not chosen. */
  loadedScan(scanId: string): { root: THREE.Object3D; points: readonly THREE.Object3D[]; loaded: boolean; visible?: boolean } | undefined
  loadedScanIds(): string[]
  /** POST a JSON body to a path of this server with the editor's access token, as the patch route is posted to. */
  post(path: string, body: NeighbourMatchRequest): Promise<Response>
  /**
   * A scan as the editor's sentences say it: viewer.ts gives the Scans tab's title through `scanInSentence`. Without it,
   * the scan's name or file name, in quotes, as the server says it.
   */
  scanName?(scan: ScanManifest): string
}

/** The provider viewer.ts registers. A refusal by the server is an answer; a request the server turned away throws its text. */
export function createServerNeighbourMatch(deps: NeighbourMatchDeps): NeighbourMatchProvider {
  const said = (scan: ScanManifest): string => deps.scanName?.(scan) ?? `"${scan.name || scan.filename}"`
  const candidateOf = (scan: ScanManifest): NeighbourCandidate | null => {
    const loaded = deps.loadedScan(scan.scanId)
    if (!loaded || !loaded.loaded || loaded.visible === false) return null
    const footprint = footprintOf(loaded.root, loaded.points)
    return footprint ? { scan, footprint } : null
  }
  return {
    async propose(scanId, context) {
      const world = deps.world()
      const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
      if (!world || !scan) return null
      const moving = candidateOf(scan)
      if (!moving) return { refused: `${opening(said(scan))} has no points on screen to compare.` }
      const others: NeighbourCandidate[] = []
      for (const id of deps.loadedScanIds()) {
        const other = id === scanId ? undefined : world.scans.find((candidate) => candidate.scanId === id)
        const candidate = other ? candidateOf(other) : null
        if (candidate) others.push(candidate)
      }
      const neighbour = chooseNeighbour(moving, others)
      if (!neighbour) return { refused: NO_NEIGHBOUR_ON_SCREEN }
      const referenceScan = world.scans.find((candidate) => candidate.scanId === neighbour.scan.scanId)!
      const referenceName = said(referenceScan)
      const referenceRoot = deps.loadedScan(referenceScan.scanId)!.root
      if (context.isUnsaved(referenceRoot)) return { refused: unsavedNeighbourMessage(referenceName) }
      // Where the neighbour is drawn as the request goes out, which is where it is saved: what the match lines up with.
      const reference: NeighbourReference = { scanId: referenceScan.scanId, name: referenceName, matrix: matrixOf(referenceRoot) }
      const response = await deps.post(`/worlds/${encodeURIComponent(world.shareSlug)}/neighbour-match`, {
        scanId,
        referenceScanId: referenceScan.scanId,
        placement: [...context.placement],
      })
      // The status rides on the error, like the editor's other requests, and StitchTools says the server's sentence.
      if (!response.ok) throw Object.assign(new Error(`${response.status} ${await response.text()}`), { status: response.status })
      return proposalOf(await response.json() as NeighbourMatchAnswer, reference, scan.name || scan.filename)
    },
  }
}
