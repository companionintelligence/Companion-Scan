/**
 * Lining up a scan that does not line up by itself: the numbers, the size and the tints of the right panel's Line up
 * page and the gizmo that serves them.
 *
 * Three layers, so each can be tested where it lives:
 *   - transform-tools.ts    the arithmetic, on plain arrays (Node tests)
 *   - stitch-session.ts     the pivot proxy and the unsaved-move record, on THREE objects (Node tests)
 *   - this file             the DOM: fields, buttons, markers, the leave guard (the Playwright spec,
 *                           tests/mock-editor-stitching.spec.ts)
 *
 * viewer.ts calls in through a handful of one-line hooks and hands over what it owns by a {@link StitchHost}.
 * Nothing here touches the DOM until {@link createStitchTools} runs, so the file can be imported by Node.
 *
 * What it adds to the editor:
 *   - the gizmo turns a scan about its calibrated landmark (or the middle of its points), not about the
 *     point where the AR session started, so a 3 degree fix is one gizmo action;
 *   - numeric fields (along X, along Z, height, turn), +-1 and +-5 cm and +-0.5 and +-2 degree buttons, and
 *     a snap for drags;
 *   - the scan's size is locked: the Scale button is off for a scan, and "Fix size" is the one way to change it;
 *   - "Reset to calibrated" (an ordinary patch carrying the stored first placement), "Undo last save"
 *     (the server's revert route) and "Discard changes";
 *   - a marker on each scan with a move that is not saved, and a prompt before the page is left with one;
 *   - a note on a scan whose upload's placement the server set aside (it sits by GPS or the grid), with the reason;
 *   - a tint per scan and a see-through mode to compare two scans while one is moved onto the other.
 *
 * ## Integration point: "Match to neighbour" (WP-15a, G22)
 *
 * viewer.ts calls {@link StitchTools.setNeighbourMatch} once with a {@link NeighbourMatchProvider}: the server's
 * two-scan match (src/viewer/neighbour-match.ts, POST /worlds/:slug/neighbour-match). That makes the "Match to
 * neighbour" button appear. A click asks the provider for a placement, starting from where the scan is shown, and
 * puts it on the scan as an unsaved move, with the proposal's own words saying where it came from and how well the
 * walls fit, and two buttons: Accept match saves it through the patch route a move by hand is saved through, under
 * Save Transform's key; Discard match puts the scan back where it was when the match was asked for. A person can
 * also nudge it first, and then it is their move, saved with Save Transform. A refusal is said in the status line
 * and moves nothing, and so is a match that would not move the scan. A proposal is never applied on its own and never
 * saved by a click that was not on Accept or Save Transform. Until a provider is registered the button stays hidden.
 *
 * The server reads the scan a match lines up with (the reference) where it is saved. So the provider refuses while the
 * reference has a move that is not saved ({@link NeighbourMatchContext.isUnsaved}), and a match is offered only while
 * its reference is drawn where it was when the match was asked for: once the reference moves, saved or not, the match
 * is dropped with a note that names it.
 */
import * as THREE from 'three'
import {
  applyCompareStyle,
  isPlainStyle,
  PLAIN_STYLE,
  TINT_PALETTE,
  tintForIndex,
  type CompareStyle,
} from './compare-style.ts'
import {
  PivotSession,
  UnsavedTracker,
  isInside,
  matrixOf,
  pointCentroid,
  type GizmoLike,
} from './stitch-session.ts'
import {
  NUDGE_COARSE_DEG,
  NUDGE_COARSE_M,
  NUDGE_FINE_DEG,
  NUDGE_FINE_M,
  choosePivot,
  describeOffset,
  matricesClose,
  plainServerError,
  resetLabel,
  resetMatrix,
  resetPatchTransform,
  sizeLabel,
  type NudgeAxis,
  type SnapMode,
} from './transform-tools.ts'
import { scanLinedUp } from '../project/home-model.ts'
import { matchingTo, matchTo } from '../ui/fp/view-copy.ts'
import { checkPlacementMatrix, liveScanPlacementPatches, placementTransform } from '../world/scan-placement.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../world/types.ts'

/** What a registration proposal hands back: a placement for the scan, and where it came from in plain words. */
export interface NeighbourProposal {
  matrix: number[]
  /** Shown beside the unsaved move, for example "the overlap with Kitchen". */
  label: string
  /** The move in words, shown before the fit: "Moves it 54 cm and turns it 3.0°." */
  move?: string
  /** How well it fits, shown with Accept and Discard: "412 of 520 wall cells line up (79%), 2.1 cm apart (RMS)." */
  fit?: string
  /** The scan it was matched to, when there is one: the match is offered only while that scan is drawn where it was then. */
  reference?: NeighbourReference
  /**
   * The move is too small for the match to measure (src/world/neighbour-match.ts `alreadyLinedUp`): for a scan that is lined up
   * already there is nothing to place.
   */
  linedUp?: boolean
}

/** The scan a match lines the selected scan up with, as it was when the match was asked for. */
export interface NeighbourReference {
  scanId: string
  /**
   * Its name as a sentence says it, for the sentence that says the match is out of date and for the toast after Accept
   * match: `"Kitchen"`, or "the scan from today at 2:16" for a scan the editor lists by its time (./neighbour-match.ts).
   */
  name: string
  /** Its root's matrix when the request went out, column-major. */
  matrix: number[]
}

/** A provider that measured the pair and has no placement to offer, with the reason in a sentence ("Too little overlap: ..."). */
export interface NeighbourMatchRefused {
  refused: string
}

/** What StitchTools tells a provider with each request. */
export interface NeighbourMatchContext {
  /** Where the editor shows the scan now, which is where the match starts from. */
  placement: number[]
  /** Whether a scan root has a move that is not saved (the dot in the scan list). */
  isUnsaved(root: THREE.Object3D): boolean
}

/** The integration point for WP-15a and G22: ask for a placement that matches the scan to a neighbour. */
export interface NeighbourMatchProvider {
  propose(scanId: string, context: NeighbourMatchContext): Promise<NeighbourProposal | NeighbourMatchRefused | null>
}

/** A match put on a scan and not saved: Accept match saves `matrix`, Discard match goes back to `before`. */
interface PendingMatch {
  root: THREE.Object3D
  /** Where the scan was shown when the match was asked for. */
  before: number[]
  matrix: number[]
  /** The move and the fit in words, the line shown with Accept and Discard. */
  fit: string
  /** The scan it lines up with, and where that one was drawn when the match was asked for. */
  reference: NeighbourReference | null
}

/** What viewer.ts owns and the tools need. Everything is read at the moment it is used. */
export interface StitchHost {
  gizmo: GizmoLike
  scene(): THREE.Scene | null
  world(): WorldProject | null
  loadedScan(scanId: string): { root: THREE.Object3D; points: THREE.Points[]; manifest: ScanManifest; loaded: boolean } | undefined
  loadedScanIds(): string[]
  /** The id of the scan an object belongs to, or null. */
  scanIdOf(object: THREE.Object3D): string | null
  /** Pose an object from a matrix (the viewer's applyMatrix). */
  applyMatrix(object: THREE.Object3D, matrix: number[]): void
  /** Queue a save under the right panel's save line, replacing an earlier one with the same key. */
  save(key: string, edit: () => Promise<void>): Promise<boolean>
  /** Forget a save under `key` that has not gone through: the change it would post was discarded. */
  drop(key: string): void
  /** POST a patch and take the world it answers with (postEditPatch). */
  postPlacement(body: Partial<EditPatch> & { targetId: string; scope: EditPatch['scope'] }): Promise<void>
  /** POST the undo route and take the world it answers with. */
  revert(scanId: string, patchId: string): Promise<void>
  /** The scan root moved: refresh the readout and the HUD. */
  changed(): void
  /**
   * A scan's compare style changed (a tint set or taken off, see-through switched). Styles replace each other on a scan, so
   * whatever else the editor shows with the same see-through style (the "Previous reference" layer) is put back here.
   */
  styled?(): void
  /** The room Match would fit the scan to, null when it lies over none. Undefined when only the match itself can tell. */
  matchWith?(): string | null | undefined
  /** Accept match saved the scan where the match put it, with the name of the scan it was fitted to. */
  accepted?(name: string | null): void
}

export interface StitchTools {
  /** Attach the gizmo to something the person picked. A scan root gets the pivot proxy; anything else the gizmo as it was. */
  attach(target: THREE.Object3D): void
  detach(): void
  /** The scene was replaced (a Place switch). */
  reset(): void
  /**
   * A scan root was built, or rebuilt in place of `previous` (a preview swapped for the full scan). Its saved
   * matrix is the one it was given, unless `previous` had a move that was not saved: then the move is kept. So is an
   * unsaved move of a thing inside it, on the thing's counterpart in `root` (`counterpart`).
   */
  adopt(root: THREE.Object3D, previous: THREE.Object3D | null, counterpart?: (object: THREE.Object3D) => THREE.Object3D | null): void
  /**
   * The server now holds `matrix` for `target`: the matrix that was posted, which is not the one on screen when the
   * person moved the scan again while the save was in flight. Without `matrix`, what `target` shows.
   */
  markSaved(target: THREE.Object3D, matrix?: number[]): void
  /** The world changed (a save, an undo, a refresh): redraw what depends on it. */
  refresh(): void
  /** Styles were disturbed (a layer or view mode switch): put the compare styles back. */
  reapplyCompare(): void
  /** How many objects have a move that is not saved. */
  unsavedCount(): number
  /** Whether `object` itself has a move that is not saved. */
  isUnsaved(object: THREE.Object3D): boolean
  /** Every object with a move that is not saved. */
  unsaved(): THREE.Object3D[]
  /** Put `object` back where it was last saved: what "Discard changes" does, for whatever is moved. */
  restore(object: THREE.Object3D): void
  /** Where `object` was last saved, or undefined when nothing here has tracked it. */
  savedMatrix(object: THREE.Object3D): number[] | undefined
  /** Takes back a scan's last saved move, whatever is picked by now. Resolves with why it couldn't, or null. */
  undoLast(scanId: string): Promise<string | null>
  /** WP-15a's hook: register the source of "Match to neighbour" proposals, or null to take the button away. */
  setNeighbourMatch(provider: NeighbourMatchProvider | null): void
  /**
   * Put the attached scan at `matrix`, an unsaved move as a drag of the gizmo makes: the line-up page's drags, turns,
   * nudges and match (A26, ./line-up-view.ts). False when no scan is attached.
   */
  moveAttached(matrix: number[]): boolean
  /** Whether a scan is drawn see-through, as "See through it" sets it. */
  seeThrough(scanId: string): boolean
  setSeeThrough(scanId: string, on: boolean): void
}

/** The nudge buttons of each row, in the units its field shows: centimetres, or degrees for the turn. */
const NUDGE_ROWS: ReadonlyArray<{ axis: NudgeAxis; field: string; unit: string; steps: readonly number[]; of: string }> = [
  { axis: 'x', field: 'stitch-x', unit: 'cm', of: 'along X', steps: [-NUDGE_COARSE_M * 100, -NUDGE_FINE_M * 100, NUDGE_FINE_M * 100, NUDGE_COARSE_M * 100] },
  { axis: 'z', field: 'stitch-z', unit: 'cm', of: 'along Z', steps: [-NUDGE_COARSE_M * 100, -NUDGE_FINE_M * 100, NUDGE_FINE_M * 100, NUDGE_COARSE_M * 100] },
  { axis: 'y', field: 'stitch-y', unit: 'cm', of: 'in height', steps: [-NUDGE_COARSE_M * 100, -NUDGE_FINE_M * 100, NUDGE_FINE_M * 100, NUDGE_COARSE_M * 100] },
  { axis: 'yaw', field: 'stitch-yaw', unit: '°', of: 'of turn', steps: [-NUDGE_COARSE_DEG, -NUDGE_FINE_DEG, NUDGE_FINE_DEG, NUDGE_COARSE_DEG] },
]

const PIVOT_NOTES = {
  landmark: 'Turns around the calibrated landmark.',
  centroid: 'Turns around the middle of the scan\'s points.',
  origin: 'Turns around where this scan\'s session started.',
} as const

const hex = (color: number): string => `#${color.toString(16).padStart(6, '0')}`

/** Build the tools. Touches the DOM, so it runs once, when the viewer boots. */
export function createStitchTools(host: StitchHost): StitchTools {
  const byId = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null
  const tracker = new UnsavedTracker()
  const styles = new Map<string, CompareStyle>()
  // Every scan that has had a style, cleared or not. The editor keeps the material a scan had before a view mode
  // (wireframe, semantic) replaced it, and a styled copy is what it may keep: when the mode ends it puts that copy
  // back. A style that was cleared in the meantime has to be taken off that copy too, so these scans are visited on
  // every reapply and given the plain style when they have none.
  const everStyled = new Set<string>()
  let neighbour: NeighbourMatchProvider | null = null
  let pending: PendingMatch | null = null
  let busy = false
  // What the last action said, and the placement it said it about: a note is true of that placement and no other,
  // so a drag or a nudge that moves the scan again takes it off the line without anything having to clear it.
  let note = ''
  let noteMatrix: number[] | null = null

  const session = new PivotSession(host.gizmo, {
    addToScene: (proxy) => { host.scene()?.add(proxy) },
    apply: (root, matrix) => host.applyMatrix(root, matrix),
    changed: () => afterChange(),
  })

  // ── Where things are ──────────────────────────────────────────────────────

  function manifestOf(root: THREE.Object3D): ScanManifest | null {
    const scanId = host.scanIdOf(root)
    if (!scanId) return null
    return host.world()?.scans.find((scan) => scan.scanId === scanId) ?? host.loadedScan(scanId)?.manifest ?? null
  }

  /** Whether the scan is lined up where it is saved, as Home and the Scans tab say it (`scanLinedUp`). */
  function roomLinedUp(root: THREE.Object3D): boolean {
    const manifest = manifestOf(root)
    return manifest !== null && scanLinedUp(manifest, host.world())
  }

  function inScene(object: THREE.Object3D): boolean {
    const scene = host.scene()
    if (!scene) return false
    let node: THREE.Object3D = object
    while (node.parent) node = node.parent
    return node === scene
  }

  function selectedScanId(): string | null {
    const root = session.target
    return root ? host.scanIdOf(root) : null
  }

  /**
   * The match on the selected scan while the scan still shows it and it is not saved: what Accept match and Discard
   * match act on. A drag or a nudge since makes the placement the person's, and Save Transform is how it is saved.
   *
   * A match lines the scan up with its reference where that one was drawn when the match was asked for. Once the
   * reference is drawn anywhere else, its move saved or not, the match lines the scan up with where the reference no
   * longer is: it is dropped here, with a note that names the reference, and the placement stays on the scan as an
   * unsaved move.
   */
  function shownMatch(): PendingMatch | null {
    const root = session.target
    if (!pending || !root || pending.root !== root) return null
    if (!tracker.isDirty(root) || !matricesClose(matrixOf(root), pending.matrix, 1e-9)) return null
    if (!referenceUnmoved(pending.reference)) {
      const name = pending.reference!.name
      pending = null
      setNote(`The match is out of date: ${name} has moved since it was found. Match again from here, or discard the move.`)
      return null
    }
    return pending
  }

  /** Whether the scan a match was made against is still drawn where it was then. A match with no reference has none to check. */
  function referenceUnmoved(reference: NeighbourReference | null): boolean {
    if (!reference) return true
    const root = host.loadedScan(reference.scanId)?.root
    return root !== undefined && matricesClose(matrixOf(root), reference.matrix, 1e-9)
  }

  // ── The numbers ─────────────────────────────────────────────

  function setNote(text: string): void {
    note = text
    noteMatrix = session.target ? matrixOf(session.target) : null
    renderStatus()
  }

  /**
   * The status line: the last action's note while it is still about the placement shown; else, for a move that is not
   * saved, the server's own reason when it would refuse it (the same check, src/world/scan-placement.ts, so the person
   * learns it here and not from a bare "Not saved"); else whether it is saved.
   */
  function renderStatus(): void {
    const line = byId('stitch-status')
    const root = session.target
    if (!line || !root) return
    // A drag asks for this on every pointer event, and a status line that says the same thing again is not redrawn.
    const show = (text: string): void => {
      if (line.textContent !== text) line.textContent = text
    }
    const current = note !== '' && noteMatrix !== null && matricesClose(matrixOf(root), noteMatrix, 1e-12)
    if (current) {
      show(note)
      return
    }
    if (!tracker.isDirty(root)) {
      show('')
      return
    }
    const verdict = checkPlacementMatrix(matrixOf(root))
    show(verdict.ok ? 'Moved. Press Done to keep it.' : `This will not save: ${verdict.message}`)
  }

  function setFieldValue(id: string, value: number): void {
    const input = byId<HTMLInputElement>(id)
    // A field being typed in is the person's, not ours, until they leave it.
    if (!input || document.activeElement === input) return
    input.value = String(value)
  }

  function renderPanel(): void {
    const root = session.target
    const precise = byId('stitch-section')
    const compare = byId('stitch-compare')
    if (precise) precise.hidden = !root
    if (compare) compare.hidden = !root
    if (!root) return

    const manifest = manifestOf(root)
    const baseline = tracker.baselineOf(root) ?? matrixOf(root)
    const shown = describeOffset(session.offsetFrom(baseline))
    setFieldValue('stitch-x', shown.xCm)
    setFieldValue('stitch-z', shown.zCm)
    setFieldValue('stitch-y', shown.yCm)
    setFieldValue('stitch-yaw', shown.yawDeg)
    setFieldValue('stitch-size-field', Number(sizeLabel(matrixOf(root))))

    const pivotNote = byId('stitch-pivot-note')
    if (pivotNote) pivotNote.textContent = PIVOT_NOTES[session.pivotChoice.kind]

    const dirty = tracker.isDirty(root)
    const stored = manifest ? resetMatrix(manifest.calibratedLocalToWorld) : null
    const live = manifest ? liveScanPlacementPatches(host.world()?.editPatches ?? [], manifest) : []

    const discard = byId<HTMLButtonElement>('stitch-discard')
    if (discard) {
      discard.disabled = !dirty || busy
      discard.title = dirty ? 'Put the scan back where it was when you last saved.' : 'Nothing moved since the last save.'
    }
    const reset = byId<HTMLButtonElement>('stitch-reset')
    if (reset) {
      reset.textContent = manifest ? resetLabel(manifest) : 'Reset to calibrated'
      reset.disabled = !stored || busy || matricesClose(matrixOf(root), stored)
      reset.title = !stored
        ? 'No first placement is stored for this scan.'
        : matricesClose(matrixOf(root), stored)
          ? 'The scan is already at its first placement.'
          : 'Put the scan back where it was first placed, as a new saved move.'
    }
    const undo = byId<HTMLButtonElement>('stitch-undo')
    if (undo) {
      undo.disabled = dirty || busy || live.length === 0
      undo.title = live.length === 0
        ? 'No saved move to undo.'
        : dirty ? 'Save or discard your move first.' : 'Take back the last saved move.'
    }
    renderStatus()
    const match = byId<HTMLButtonElement>('stitch-match')
    if (match) {
      match.hidden = neighbour === null
      const other = host.matchWith?.()
      match.disabled = busy || other === null
      match.textContent = other ? (busy ? matchingTo(other) : matchTo(other)) : other === null ? 'Match' : 'Match to neighbour'
    }
    const proposal = shownMatch()
    const block = byId('stitch-proposal')
    if (block) block.hidden = proposal === null
    const fitLine = byId('stitch-proposal-fit')
    if (fitLine) fitLine.textContent = proposal?.fit ?? ''
    for (const id of ['stitch-proposal-accept', 'stitch-proposal-discard']) {
      const button = byId<HTMLButtonElement>(id)
      if (button) button.disabled = busy || proposal === null
    }
    renderCompare()
  }

  function renderCompare(): void {
    const scanId = selectedScanId()
    const style = scanId ? styles.get(scanId) ?? PLAIN_STYLE : PLAIN_STYLE
    for (const swatch of document.querySelectorAll<HTMLButtonElement>('#stitch-swatches [data-tint]')) {
      const tint = swatch.dataset['tint'] === 'none' ? null : Number(swatch.dataset['tint'])
      swatch.setAttribute('aria-pressed', String(tint === style.tint))
    }
    const ghost = byId<HTMLInputElement>('stitch-ghost')
    if (ghost) ghost.checked = style.ghost
  }

  /**
   * The marks on each scan in the list: a dot for a scan with an unsaved move, its tint, and a note on a scan whose
   * upload's placement was set aside. A drag asks for this sixty times a second, so it does nothing unless which
   * scans are unsaved or tinted has changed; `force` is for when the list or the world was replaced.
   *
   * `adopting` is a scan root that is being handed over and may not be in the scene yet: forgetting objects that
   * are not in the scene is what keeps a reloaded scan from holding the page hostage, and it must not forget the
   * root that is about to replace one, nor a thing in it that took an unsaved move from the root it replaces.
   */
  let markerSignature = ''
  function renderMarkers(force = false, adopting: THREE.Object3D | null = null): void {
    const unsaved = new Set<string>()
    const live = (candidate: THREE.Object3D): boolean => candidate === adopting || (adopting !== null && isInside(candidate, adopting)) || inScene(candidate)
    for (const object of tracker.dirty(live)) {
      const scanId = host.scanIdOf(object)
      if (scanId) unsaved.add(scanId)
    }
    const signature = JSON.stringify([[...unsaved].sort(), [...styles].map(([id, style]) => [id, style.tint]).sort()])
    if (!force && signature === markerSignature) return
    markerSignature = signature
    // Which scans are flagged only changes with the world, and every place that takes a new world calls refresh(), which forces this.
    const flagged = new Map<string, string>()
    for (const scan of host.world()?.scans ?? []) {
      if (scan.projectTransformRejected) flagged.set(scan.scanId, scan.projectTransformRejected)
    }
    for (const item of document.querySelectorAll<HTMLElement>('.scan-item')) {
      const scanId = item.dataset['scanId'] ?? ''
      const isUnsaved = unsaved.has(scanId)
      item.classList.toggle('scan-dirty', isUnsaved)
      if (isUnsaved) item.setAttribute('data-unsaved', 'true')
      else item.removeAttribute('data-unsaved')
      const tint = styles.get(scanId)?.tint ?? null
      item.classList.toggle('scan-tinted', tint !== null)
      if (tint !== null) item.style.setProperty('--scan-tint', hex(tint))
      else item.style.removeProperty('--scan-tint')
      const why = flagged.get(scanId)
      item.classList.toggle('scan-flagged', why !== undefined)
      if (why !== undefined) item.setAttribute('title', why)
      else item.removeAttribute('title')
    }
  }

  function afterChange(): void {
    host.changed()
    renderPanel()
    renderMarkers()
  }

  // ── The actions ───────────────────────────────────────────────────────────

  function commitField(axis: NudgeAxis): void {
    const root = session.target
    const input = byId<HTMLInputElement>(NUDGE_ROWS.find((row) => row.axis === axis)!.field)
    if (!root || !input) return
    const value = Number(input.value)
    if (input.value.trim() === '' || !Number.isFinite(value)) {
      renderPanel()
      return
    }
    const baseline = tracker.baselineOf(root) ?? matrixOf(root)
    const now = session.offsetFrom(baseline)
    setNote('')
    session.moveTo(baseline, {
      dx: axis === 'x' ? value / 100 : now.dx,
      dy: axis === 'y' ? value / 100 : now.dy,
      dz: axis === 'z' ? value / 100 : now.dz,
      yawDeg: axis === 'yaw' ? value : now.yawDeg,
    })
  }

  function nudgeBy(axis: NudgeAxis, shown: number): void {
    setNote('')
    session.nudge(axis, axis === 'yaw' ? shown : shown / 100)
  }

  function discard(): void {
    const root = session.target
    const baseline = root ? tracker.baselineOf(root) : undefined
    if (!root || !baseline) return
    setNote('')
    host.drop(`transform:${root.uuid}`)
    session.setMatrix(baseline)
  }

  function resetToFirstPlacement(): void {
    const root = session.target
    const manifest = root ? manifestOf(root) : null
    const stored = manifest ? resetMatrix(manifest.calibratedLocalToWorld) : null
    const transform = manifest ? resetPatchTransform(manifest.calibratedLocalToWorld) : null
    if (!root || !manifest || !stored || !transform) return
    setNote('')
    session.setMatrix(stored)
    // Under the same key as Save Transform, so it replaces any save of this scan that has not gone through.
    void host.save(`transform:${root.uuid}`, async () => {
      await host.postPlacement({ scope: 'scan', scanId: manifest.scanId, targetId: manifest.filename, transform })
      // The server holds the stored matrix itself, not the copy the root recomposed from it.
      tracker.markSavedAs(root, stored)
      afterChange()
    })
  }

  async function undoLastSave(root: THREE.Object3D | null = session.target): Promise<string | null> {
    const manifest = root ? manifestOf(root) : null
    if (!root || !manifest) return null
    const last = liveScanPlacementPatches(host.world()?.editPatches ?? [], manifest).at(-1)
    if (!last) return null
    // Where the scan was when the request went out. A move made while it is out is the person's: the answer must not
    // take it away, whether it came from a nudge, a typed number or the gizmo.
    const shownThen = matrixOf(root)
    busy = true
    setNote('')
    renderPanel()
    try {
      await host.revert(manifest.scanId, last.patchId)
      const row = host.world()?.scans.find((scan) => scan.scanId === manifest.scanId)
      let said = 'Undone.'
      if (row && checkPlacementMatrix(row.localToWorld).ok) {
        const movedSince = !matricesClose(matrixOf(root), shownThen)
        if (movedSince) said = 'Undone. Your newer move is not saved yet.'
        // The scan the undo was for, whatever is selected by now.
        else if (session.target === root) session.setMatrix(row.localToWorld)
        else host.applyMatrix(root, row.localToWorld)
        // The server holds the undone placement either way, so a move made meanwhile is measured from it and stays unsaved.
        tracker.markSavedAs(root, row.localToWorld)
      }
      // What is said is about this scan; it is not said under another scan the person has selected since.
      setNote(session.target === root ? said : '')
      return null
    } catch (error) {
      const why = plainServerError(error, 'Could not undo. Try again.')
      setNote(session.target === root ? why : '')
      return why
    } finally {
      busy = false
      afterChange()
    }
  }

  function applySize(): void {
    const input = byId<HTMLInputElement>('stitch-size-field')
    if (!input) return
    const result = session.resize(Number(input.value))
    setNote(result.ok ? '' : result.message)
    if (!result.ok) renderPanel()
  }

  async function matchToNeighbour(): Promise<void> {
    const root = session.target
    const scanId = selectedScanId()
    if (!neighbour || !root || !scanId) return
    // Where the scan is when the request goes out: the match starts from here, and Discard match comes back here.
    const before = matrixOf(root)
    busy = true
    renderPanel()
    try {
      const proposal = await neighbour.propose(scanId, { placement: before, isUnsaved: (object) => tracker.isDirty(object) })
      const reference = proposal && !('refused' in proposal) && proposal.reference
        ? { ...proposal.reference, matrix: [...proposal.reference.matrix] }
        : null
      if (session.target !== root) {
        // What is said is about this scan; it is not said under another scan the person has selected since.
        setNote('')
      } else if (!proposal) {
        setNote('No match found.')
      } else if ('refused' in proposal) {
        setNote(proposal.refused)
      } else if (!matricesClose(matrixOf(root), before)) {
        // A move made while the match was out is the person's, and the match was measured from where the scan was.
        setNote('Not placed: the scan was moved while the match was found. Match again from here.')
      } else if (reference && !referenceUnmoved(reference)) {
        // The match lines the scan up with where its reference was then, which is not where it is drawn now.
        setNote(`Not placed: ${reference.name} was moved while the match was found. Match again from here.`)
      } else if (!checkPlacementMatrix(proposal.matrix).ok) {
        setNote('The match was not a placement the server would take.')
      } else if (matricesClose(proposal.matrix, before, 1e-9) || (proposal.linedUp && !tracker.isDirty(root) && roomLinedUp(root))) {
        // Nothing to place and nothing to accept: the scan is where the match would put it, or it is lined up already and
        // closer to that than the match can measure. Only the fit is news. A room not lined up yet gets the small move to
        // accept, since saving it is what lines the room up. So does a scan with a move not saved: whether it is lined up
        // where it is saved says nothing of where it is shown, which is where the match started.
        setNote(`Already lines up: ${proposal.label} leaves it where it is.${proposal.fit ? ` ${proposal.fit}` : ''}`)
      } else {
        session.setMatrix(proposal.matrix)
        // The matrix as proposed, which Accept saves, not the copy the root recomposed from it.
        const fit = [proposal.move, proposal.fit].filter((part) => part !== undefined && part !== '').join(' ')
        pending = { root, before, matrix: [...proposal.matrix], fit, reference }
        setNote(`Placed by ${proposal.label}. Not saved yet.`)
      }
    } catch (error) {
      setNote(session.target === root ? plainServerError(error, 'Could not find a match.') : '')
    } finally {
      busy = false
      afterChange()
    }
  }

  /**
   * Accept match: save the placement the match proposed, as Save Transform saves a move by hand (the patch route,
   * under the same key, so it replaces any save of this scan that has not gone through). The patch says nothing of
   * the match: it is the person's save of a placement they saw.
   */
  function acceptMatch(): void {
    // shownMatch drops a match whose reference has moved since, and then the panel is redrawn without Accept.
    const proposal = shownMatch()
    const root = session.target
    const manifest = root ? manifestOf(root) : null
    if (!proposal || !root || !manifest) {
      renderPanel()
      return
    }
    pending = null
    const matrix = [...proposal.matrix]
    setNote('')
    void host.save(`transform:${root.uuid}`, async () => {
      await host.postPlacement({ scope: 'scan', scanId: manifest.scanId, targetId: manifest.filename, transform: placementTransform(matrix) })
      // The server holds the proposed matrix itself, not the copy the root recomposed from it.
      tracker.markSavedAs(root, matrix)
      if (session.target === root && matricesClose(matrixOf(root), matrix, 1e-9)) setNote('Match saved.')
      afterChange()
    }).then((saved) => {
      if (saved) {
        if (session.target === root) host.accepted?.(proposal.reference?.name ?? null)
        return
      }
      // Not saved: the save line says why and keeps it to try again. While the scan still shows the match, Accept stays.
      if (pending === null && matricesClose(matrixOf(root), matrix, 1e-9)) pending = proposal
      afterChange()
    })
    renderPanel()
  }

  /** Discard match: put the scan back where it was when the match was asked for, which may be a move not saved yet. */
  function discardMatch(): void {
    const proposal = shownMatch()
    if (!proposal) {
      renderPanel()
      return
    }
    pending = null
    setNote('')
    session.setMatrix(proposal.before)
  }

  // ── Compare ───────────────────────────────────────────────────────────────

  function setStyle(scanId: string, change: Partial<CompareStyle>): void {
    const style = { ...(styles.get(scanId) ?? PLAIN_STYLE), ...change }
    if (isPlainStyle(style)) styles.delete(scanId)
    else styles.set(scanId, style)
    everStyled.add(scanId)
    const loaded = host.loadedScan(scanId)
    if (loaded?.loaded) applyCompareStyle(loaded.root, style)
    host.styled?.()
    renderPanel()
    renderMarkers()
  }

  function tintEveryScanApart(): void {
    host.loadedScanIds().forEach((scanId, index) => setStyle(scanId, { tint: tintForIndex(index) }))
  }

  function clearTints(): void {
    for (const scanId of [...styles.keys()]) setStyle(scanId, { tint: null })
  }

  // ── DOM wiring ────────────────────────────────────────────────────────────

  for (const row of NUDGE_ROWS) {
    const holder = document.querySelector<HTMLElement>(`.stitch-nudges[data-axis="${row.axis}"]`)
    if (holder) {
      for (const step of row.steps) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'ed-btn is-line is-small'
        button.dataset['nudge'] = row.axis
        button.dataset['step'] = String(step)
        button.textContent = `${step > 0 ? '+' : '−'}${Math.abs(step)}`
        button.setAttribute('aria-label', `${step > 0 ? 'Add' : 'Take off'} ${Math.abs(step)} ${row.unit === 'cm' ? 'centimetres' : 'degrees'} ${row.of}`)
        button.addEventListener('click', () => nudgeBy(row.axis, step))
        holder.appendChild(button)
      }
    }
    // `change` fires when the person leaves the field or presses Enter, so half a number is never applied.
    byId<HTMLInputElement>(row.field)?.addEventListener('change', () => commitField(row.axis))
  }

  // A drag of anything but a scan (the session handles that one) still leaves a move that is not saved.
  host.gizmo.addEventListener('objectChange', () => {
    if (!session.target) renderMarkers()
  })

  byId<HTMLSelectElement>('stitch-snap')?.addEventListener('change', (event) => {
    session.setSnap((event.target as HTMLSelectElement).value as SnapMode)
  })
  byId('stitch-discard')?.addEventListener('click', discard)
  byId('stitch-reset')?.addEventListener('click', resetToFirstPlacement)
  byId('stitch-undo')?.addEventListener('click', () => void undoLastSave())
  byId('stitch-size-apply')?.addEventListener('click', applySize)
  byId('stitch-match')?.addEventListener('click', () => void matchToNeighbour())
  byId('stitch-proposal-accept')?.addEventListener('click', acceptMatch)
  byId('stitch-proposal-discard')?.addEventListener('click', discardMatch)

  const swatches = byId('stitch-swatches')
  if (swatches) {
    for (const tint of [null, ...TINT_PALETTE]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'stitch-swatch'
      button.dataset['tint'] = tint === null ? 'none' : String(tint)
      if (tint !== null) button.style.setProperty('--scan-tint', hex(tint))
      button.textContent = tint === null ? '×' : ''
      button.setAttribute('aria-label', tint === null ? 'No tint' : `Tint this scan ${hex(tint)}`)
      button.title = button.getAttribute('aria-label') ?? ''
      button.addEventListener('click', () => {
        const scanId = selectedScanId()
        if (scanId) setStyle(scanId, { tint })
      })
      swatches.appendChild(button)
    }
  }
  byId<HTMLInputElement>('stitch-ghost')?.addEventListener('change', (event) => {
    const scanId = selectedScanId()
    if (scanId) setStyle(scanId, { ghost: (event.target as HTMLInputElement).checked })
  })
  byId('stitch-tint-all')?.addEventListener('click', tintEveryScanApart)
  byId('stitch-tint-clear')?.addEventListener('click', clearTints)

  // A page left with a move that is not saved loses it without a word. The editor already asks while a save is
  // pending or posting (viewer.ts); this is the move that never reached Save Transform.
  window.addEventListener('beforeunload', (event) => {
    if (tracker.dirty(inScene).length === 0) return
    event.preventDefault()
    event.returnValue = ''
  })

  // For the Playwright spec (tests/mock-editor-stitching.spec.ts): read what the tools did, behind the same
  // double gate as the editor's other test hook (a development build, and ?mock=editor).
  if (import.meta.env?.DEV && new URLSearchParams(location.search).get('mock') === 'editor') {
    ;(window as unknown as { __stitchTest: unknown }).__stitchTest = {
      state() {
        const root = session.target
        if (!root) return null
        const at = session.pivotPosition()
        const scanId = host.scanIdOf(root)
        const style = scanId ? styles.get(scanId) ?? PLAIN_STYLE : PLAIN_STYLE
        // The opacity the first drawn material under the scan has, which is what ghosting changes.
        let opacity: number | null = null
        root.traverse((node) => {
          const material = (node as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
          if (opacity === null && material) opacity = (Array.isArray(material) ? material[0] : material)?.opacity ?? null
        })
        return {
          scanId,
          pivotKind: session.pivotChoice.kind,
          pivotWorld: [at.x, at.y, at.z],
          matrix: matrixOf(root),
          unsaved: tracker.isDirty(root),
          unsavedCount: tracker.dirty(inScene).length,
          gizmoOnProxy: host.gizmo.object === session.proxy,
          tint: style.tint,
          ghost: style.ghost,
          opacity,
        }
      },
    }
  }

  return {
    attach(target) {
      const scanId = target.userData['scope'] === 'scan-root' ? host.scanIdOf(target) : null
      const loaded = scanId ? host.loadedScan(scanId) : undefined
      tracker.trackIfNew(target)
      if (scanId && loaded && loaded.root === target) {
        const manifest = manifestOf(target) ?? loaded.manifest
        session.attachRoot(target, choosePivot(manifest, pointCentroid(target, loaded.points)))
      } else {
        session.release()
        host.gizmo.attach(target)
      }
      setNote('')
      renderPanel()
      renderMarkers(true)
    },
    detach() {
      session.release()
      host.gizmo.detach()
      renderPanel()
    },
    reset() {
      session.release()
      tracker.clear()
      styles.clear()
      everStyled.clear()
      pending = null
      setNote('')
      renderPanel()
      renderMarkers(true)
    },
    adopt(root, previous, counterpart) {
      // Carry first: it needs the predecessor's baseline. The viewer calls this before the new root is in the scene, and
      // refreshing the markers forgets what is not in the scene, so the root is named as one that is on its way in.
      if (!tracker.carry(previous, root)) tracker.track(root)
      if (previous && counterpart) tracker.carryWithin(previous, counterpart)
      // A match on the root being replaced goes with its move.
      if (pending && previous && pending.root === previous) pending = { ...pending, root }
      // The root's own mark, not host.scanIdOf: a scan's first root is not in the viewer's loaded-scan map yet.
      const scanId = typeof root.userData['scanId'] === 'string' ? root.userData['scanId'] as string : null
      const style = scanId ? styles.get(scanId) : undefined
      if (style) applyCompareStyle(root, style)
      renderMarkers(true, root)
    },
    markSaved(target, matrix) {
      if (matrix && matrix.length === 16) tracker.markSavedAs(target, matrix)
      else tracker.markSaved(target)
      renderPanel()
      renderMarkers(true)
    },
    refresh() {
      renderPanel()
      renderMarkers(true)
    },
    reapplyCompare() {
      // Every scan that has ever had a style, not only those that have one now: a view mode can have put back a styled
      // copy of the material of a scan whose style was cleared meanwhile, and the plain style takes it off again.
      for (const scanId of everStyled) {
        const loaded = host.loadedScan(scanId)
        if (loaded?.loaded) applyCompareStyle(loaded.root, styles.get(scanId) ?? PLAIN_STYLE)
      }
    },
    unsavedCount: () => tracker.dirty(inScene).length,
    isUnsaved: (object) => tracker.isDirty(object),
    unsaved: () => tracker.dirty(inScene),
    restore(object) {
      const baseline = tracker.baselineOf(object)
      if (!baseline) return
      setNote('')
      host.drop(`transform:${object.uuid}`)
      if (object === session.target) session.setMatrix(baseline)
      else {
        host.applyMatrix(object, baseline)
        host.changed()
      }
      renderPanel()
      renderMarkers(true)
    },
    savedMatrix: (object) => tracker.baselineOf(object),
    undoLast: (scanId) => undoLastSave(host.loadedScan(scanId)?.root ?? null),
    setNeighbourMatch(provider) {
      neighbour = provider
      renderPanel()
    },
    seeThrough: (scanId) => styles.get(scanId)?.ghost === true,
    setSeeThrough: (scanId, on) => setStyle(scanId, { ghost: on }),
    moveAttached(matrix) {
      if (!session.target) return false
      setNote('')
      session.setMatrix(matrix)
      renderPanel()
      renderMarkers(true)
      return true
    },
  }
}
