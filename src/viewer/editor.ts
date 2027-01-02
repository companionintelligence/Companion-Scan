/**
 * SceneEditor — semantic tagging and view-mode management for the 3D viewer.
 *
 * Features:
 *   - View modes: solid | wireframe (outlines in each kind's colour) | semantic
 *   - Raycast object selection with highlight
 *   - Semantic tag assignment (written back to node.userData)
 *   - Object rename and notes
 *   - Inspector data extraction from GLTF node.userData
 *
 * The room's own surfaces from the AR runtime (`xr_plane` and `xr_mesh` nodes, ./scene-nodes.ts) are context, not edit
 * targets: a pick passes through them to the object behind, and the outlines and Semantic mode colour them by their tag.
 */

import * as THREE from 'three'
import { scanGeometryBounds } from './scan-geometry-bounds.ts'
import type { FactSource, LabelSource, ObjectFacts, ObjectFactSources, ObjectOrigin } from '../world/types.ts'
import { baseMaterial } from './compare-style.ts'
import { UNDRAWN_THING_LAYER } from './detections.ts'
import { kindColour } from './kind-colours.ts'
import { objectNodeSet, resolveEditTarget } from './object-edits.ts'
import { isSceneStructure, sceneNodeOf, sceneNodeTag } from './scene-nodes.ts'
import { thingBehind } from './solid-home-view.ts'
import { aimRay } from './view-ray.ts'

// ── Semantic tag catalogue ─────────────────────────────────────────────────────

export const SEMANTIC_TAGS = [
  // Architecture
  'wall', 'floor', 'ceiling', 'window', 'door', 'stair', 'column', 'ramp',
  // Kitchen / bath fixtures
  'countertop', 'cabinet', 'appliance', 'sink', 'toilet', 'tub', 'shower',
  // Electrical / mechanical
  'outlet', 'switch', 'light-fixture', 'vent', 'radiator',
  // Furniture
  'chair', 'table', 'sofa', 'bed', 'desk', 'shelf', 'wardrobe', 'lamp', 'plant',
  // Electronics
  'monitor', 'tv', 'laptop',
  // Meta
  'structural', 'clutter', 'unknown',
] as const

export type SemanticTag = typeof SEMANTIC_TAGS[number] | string

export type ViewMode = 'solid' | 'wireframe' | 'semantic'

/** How see-through a surface is drawn between its outlines, and the picked thing's. */
const OUTLINE_FILL = 0.1
const PICKED_FILL = 0.38
/** A mesh with more corners than this (a room's own scan mesh) is drawn as its wires: finding its edges would stop the page. */
const OUTLINE_CORNERS = 60_000
/** Only a fold sharper than this is an edge, so a flat wall is its outline and not every triangle in it. */
const OUTLINE_FOLD_DEG = 25
/** What outlines leave out: the exporter's own wires, with a diagonal over each face, and a box's sample points. */
const NOT_DRAWN = new THREE.MeshBasicMaterial({ visible: false })
/** Layers whose marks keep their look in every mode: photos, the walked path and line-up marks. */
const OWN_LOOK: ReadonlySet<unknown> = new Set(['cameraPath', 'cameraFrustums', 'rgbFrames', 'anchor'])

type Drawn = THREE.Object3D & { material: THREE.Material | THREE.Material[]; geometry: THREE.BufferGeometry }

export interface TagInfo {
  tag: SemanticTag
  name: string
  notes: string
  roomName: string
  floorName: string
  /** Manual override flag — user-set tag takes precedence over AI suggestion */
  manualOverride: boolean
}

export interface InspectorData {
  objectId: string
  name: string
  tag?: SemanticTag
  /** The label shown now: a person's relabel, or the scan's own. */
  label?: string
  /**
   * The vision model's label: the GLB's `aiLabel` when the phone kept one under a relabel, else the label the scan came
   * with. It used to be the label shown now, so every save that posted it froze the label (scan-tags.md §3).
   */
  aiLabel?: string
  labelSource?: LabelSource
  /** Who made the object: the vision model (absent), a person by hand, or the runtime's scene. */
  origin?: ObjectOrigin
  confidence?: number
  description?: string
  descriptionSource?: FactSource
  facts?: ObjectFacts
  factSources?: ObjectFactSources
  worldPos?: { x: number; y: number; z: number }
  dimensions?: { w: number; h: number; d: number }
  /**
   * Plural, matching what the exporter has always written. This read used to
   * be `ud['sourceScan']` (singular) while gltf.ts wrote `sourceScanIds`, so
   * the field was unconditionally undefined — and nothing rendered it either,
   * which is how the mismatch survived. See
   * docs/factory/07-scan-identity/0003-node-level-glb-provenance.md.
   */
  sourceScanIds?: string[]
  /**
   * Per-node provenance (src/shared/provenance.ts).
   *
   * Nullable, not merely optional: `ScanProvenance.sessionId` is
   * `string | null`, and the exporter writes an explicit `null` for a capture
   * taken with no server keyframe session. Absent and "there was no session"
   * are different facts, and typing this as a bare `string` would launder the
   * second into the first.
   */
  sessionId?: string | null
  /** Stamped server-side during the optimize pass, so absent on a raw upload. */
  scanId?: string
  capturedAt?: string
  captureIndex?: number
  notes?: string
  roomName?: string
  floorName?: string
  bbox?: number[]
}

// ── SceneEditor class ──────────────────────────────────────────────────────────

export class SceneEditor {
  private _mode: ViewMode = 'solid'
  private _scene: THREE.Scene | null = null
  private _selected: THREE.Object3D | null = null
  private _tags = new Map<string, TagInfo>()
  /** Cloned materials saved before wireframe/semantic mode changes them */
  private _origMaterials = new WeakMap<THREE.Object3D, THREE.Material | THREE.Material[]>()
  /** Raycaster for click picking. It finds a thing the view names but doesn't draw too. */
  private _raycaster = new THREE.Raycaster()

  constructor() {
    this._raycaster.layers.enable(UNDRAWN_THING_LAYER)
  }

  get mode(): ViewMode { return this._mode }
  get selectedObject(): THREE.Object3D | null { return this._selected }

  /** Called when a new GLB scene is loaded */
  setScene(scene: THREE.Scene): void {
    this._scene = scene
    this._selected = null
    this._tags.clear()

    // Pre-populate tags from node.userData (written by a previous edit session)
    scene.traverse((obj) => {
      const ud = obj.userData as Record<string, unknown>
      if (ud['tag'] && typeof ud['tag'] === 'string') {
        this._tags.set(obj.uuid, {
          tag: ud['tag'] as SemanticTag,
          name: (ud['label'] as string | undefined) ?? obj.name,
          notes: (ud['notes'] as string | undefined) ?? '',
          roomName: (ud['roomName'] as string | undefined) ?? '',
          floorName: (ud['floorName'] as string | undefined) ?? '',
          manualOverride: !!(ud['manualOverride']),
        })
      }
    })
  }

  /** How the scans' surfaces are drawn: as they are, as wires or in a colour for each kind of thing. */
  setMode(mode: ViewMode): void {
    this._mode = mode
    // The highlight is on the materials this replaces, so it is taken off them and put on the new ones.
    const picked = this._selected
    this._clearSelection()
    const draw = (obj: THREE.Object3D): void => {
      // The plan's walls, the floor tiles and the tools' own marks are drawn over the scans and keep their look.
      if (obj.userData['overView'] || obj.userData['measureOverlay'] || (obj as { isTransformControlsRoot?: boolean }).isTransformControlsRoot) return
      if (OWN_LOOK.has(obj.userData['layerType']) || obj.userData['panopticTier'] !== undefined) return
      this._drawAs(obj, mode)
      for (const child of [...obj.children]) draw(child)
    }
    if (this._scene) draw(this._scene)
    if (picked) this._selectObject(picked)
  }

  /** Gives everything under a root its own materials back, before the root is freed with them. */
  release(root: THREE.Object3D): void {
    root.traverse((obj) => this._restoreOriginalMaterial(obj as Drawn))
  }

  /** Draws what was added since the mode was set, such as a stand-in model that came in late, as everything else is. */
  drawLate(root: THREE.Object3D): void {
    if (this._mode !== 'solid') this._drawAgain(root)
  }

  /** Draws everything under a root in the mode there is, the picked thing highlighted as it was. */
  private _drawAgain(root: THREE.Object3D): void {
    root.traverse((obj) => {
      this._drawAs(obj, this._mode)
      if (this._selected && isWithin(obj, this._selected)) this._highlight(obj)
    })
  }

  private _drawAs(obj: THREE.Object3D, mode: ViewMode): void {
    if (obj.userData['editorOutline']) return
    const drawn = obj as Drawn
    const mesh = obj instanceof THREE.Mesh
    const outline = obj.children.find((child) => child.userData['editorOutline']) as THREE.LineSegments | undefined
    if (outline) outline.visible = mode === 'wireframe'
    if (mesh && mode === 'semantic') {
      this._applySemanticMaterial(obj)
      return
    }
    if (!mesh && !(obj instanceof THREE.Line) && !(obj instanceof THREE.Points)) return
    this._restoreOriginalMaterial(drawn)
    // A thing's own box edges (addDetectionBounds) are lines in every mode, in the colour of what the thing is now. The
    // compare tools' tinted copy is taken off first: they put it on again over the new colour.
    if (obj.userData['kindOutline']) {
      const edges = baseMaterial(drawn.material as THREE.Material) as THREE.LineBasicMaterial
      edges.color.setHex(kindColour(this._kindOf(obj)))
      drawn.material = edges
      return
    }
    if (mode !== 'wireframe') return
    if (!mesh) {
      if (this._kindOf(obj) !== null) this._setMaterial(drawn, NOT_DRAWN)
      return
    }
    if ([obj.material].flat().every((material) => (material as THREE.MeshBasicMaterial).wireframe)) {
      this._setMaterial(drawn, NOT_DRAWN)
      return
    }
    const color = kindColour(this._kindOf(obj))
    const corners = obj.geometry.index?.count ?? obj.geometry.getAttribute('position')?.count ?? 0
    if (corners > OUTLINE_CORNERS) {
      this._setMaterial(drawn, new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.35 }))
      return
    }
    const fill = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: OUTLINE_FILL, depthWrite: false })
    fill.userData['outlineFill'] = true
    this._setMaterial(drawn, fill)
    if (outline) (outline.material as THREE.LineBasicMaterial).color.setHex(color)
    else if (corners > 0 && !obj.children.some((child) => child.userData['kindOutline'])) this._addOutline(obj, color)
  }

  private _addOutline(mesh: THREE.Mesh, color: number): void {
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, OUTLINE_FOLD_DEG), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 }))
    lines.name = 'Outline'
    lines.userData['editorOutline'] = true
    // A pick and a measured point are on the surface, never on its drawn edge.
    lines.raycast = () => {}
    lines.layers.mask = mesh.layers.mask
    lines.renderOrder = 2
    mesh.add(lines)
  }

  /**
   * What an object is, from its tag or that of the thing or the wall it is part of. Null when nothing says. A thing's is
   * read where its edits are written: its box and the labelled node above keep the label the scan came with.
   */
  private _kindOf(obj: THREE.Object3D): string | null {
    for (let at: THREE.Object3D | null = obj; at; at = at.parent) {
      const node = at.userData['label'] ? resolveEditTarget(at) : at
      const data = node.userData as Record<string, unknown>
      const kind = this._tags.get(node.uuid)?.tag ?? data['tag'] ?? data['label']
      if (typeof kind === 'string' && kind) return kind
    }
    return sceneNodeTag(sceneNodeOf(obj))
  }

  /** Perform a raycast pick at normalised device coordinates.
   *  @param ndx  -1…1 horizontal
   *  @param ndy  -1…1 vertical (top = +1)
   *  @param excluded  a subtree the pick ignores, the transform gizmo's helper
   */
  pick(ndx: number, ndy: number, camera: THREE.Camera, excluded: PickExclusions = null): THREE.Object3D | null {
    const hit = this.hitAt(ndx, ndy, camera, excluded)
    if (!hit) { this._clearSelection(); return null }
    this._selectObject(hit.target)
    return hit.target
  }

  /**
   * The edit target under the pointer and how far along the ray it was hit, without selecting it: what pick() would
   * select. A caller that has something else under the pointer too (a photo's frustum) compares the distances.
   */
  hitAt(ndx: number, ndy: number, camera: THREE.Camera, excluded: PickExclusions = null): { target: THREE.Object3D; distance: number } | null {
    if (!this._scene) return null
    aimRay(this._raycaster, ndx, ndy, camera)
    const hits = this._raycaster.intersectObjects(this._scene.children, true)
      .filter(h => h.object instanceof THREE.Mesh || h.object instanceof THREE.Points)
    const skipped = excluded === null ? [] : Array.isArray(excluded) ? excluded : [excluded]

    // Hits arrive nearest first. A point cloud or the gizmo in front must not hide the object
    // behind it, so an unlabelled point is passed through, and so is anything under `excluded`
    // (the gizmo helper, the photos' frustums). The first hit that resolves to an edit target wins. Any other
    // unlabelled mesh is solid and still stops the pick, as it always has, so a wall never
    // selects an object behind it. The selection clears when nothing resolves. The raycaster
    // ignores `visible`, so a hidden object (or anything under a hidden node) is skipped here:
    // it is not drawn, so it neither resolves nor blocks what is behind it. The room's planes and meshes from the AR
    // runtime are drawn see-through around the objects, so they pass a pick through too: a click on a couch inside the
    // room reaches it through the wall plane in front of the camera.
    for (const hit of hits) {
      if (!objectRenderable(hit.object)) continue
      if (skipped.some((root) => isWithin(hit.object, root))) continue
      if (isSceneStructure(hit.object)) continue
      const target = this._editTargetFor(hit.object)
      if (target) return { target, distance: hit.distance }
      if (!(hit.object instanceof THREE.Points)) return null
    }
    return null
  }

  /**
   * The node an edit is written against for one raycast hit. Null when the walk up from
   * the hit reaches the scene without finding a labelled node or an LOD.
   */
  private _editTargetFor(hit: THREE.Object3D): THREE.Object3D | null {
    let obj: THREE.Object3D | null = hit
    // Walk up the parent chain to the node an edit should be written against: the
    // THREE.LOD for a semantic object, or the nearest labelled node otherwise.
    //
    // The LOD test MUST run before the label test, and the order is load-bearing.
    // In upgradeSemanticMeshes() (viewer.ts) the medium and high proxies are assigned
    // lod.userData *by reference*, and the far level is the original mesh, which keeps
    // its own userData — carrying the label the GLB gave it. So a label can be found on
    // a level whichever one the ray reaches. With the label test first, the walk stopped
    // at that level, and the gizmo moved it while the saved patch was replayed onto the
    // LOD — so the object came back displaced, and rescaled by the medium proxy's
    // normalisation. Testing parent-is-LOD first resolves to the LOD from every shape.
    // Labelled nodes outside an LOD still select as themselves, because their
    // parent is not an LOD and the label test still decides.
    //
    // This comment used to cite splat-detect boxes as that case. It is not one:
    // buildDetectBoxes() (src/viewer/splat-detect-layer.ts) makes each box a
    // THREE.LineSegments, and the filter above admits only Mesh and Points, so a
    // detect box is never a raycast hit and never reachable by the walk. The
    // splat-detect overlay is display-only in the editor today — it cannot be
    // picked, inspected, or moved by the gizmo.
    while (obj && obj !== this._scene) {
      // A stand-in of the solid home is clicked for the thing it stands for (./solid-home-view.ts).
      obj = thingBehind(obj) ?? obj
      if (obj.parent && obj.parent instanceof THREE.LOD) {
        obj = obj.parent
        break
      }
      if (obj.userData && obj.userData['label']) {
        break
      }
      obj = obj.parent
    }

    return obj && obj !== this._scene ? obj : null
  }

  /**
   * Select an object directly — e.g. re-attaching the gizmo to an object that
   * survived a scene reload, or a test hook that resolves a selection through some
   * other means — without going through a raycast pick(). Callers that already know
   * which object should be selected must go through this (not reach into `_selected`)
   * so the highlight tint and `selectedObject` stay in sync the same way a real
   * pick() keeps them in sync.
   */
  selectObject(obj: THREE.Object3D): void {
    this._selectObject(obj)
  }

  /** Clear the current selection — the public counterpart to selectObject(). */
  clearSelection(): void {
    this._clearSelection()
  }

  /**
   * Rename an object for the object editor. Updates the tag record (which
   * getInspectorData prefers) and node.userData.label (which flushTags persists), so the new
   * name reads back the same way a rename loaded from a saved patch does.
   */
  renameObject(obj: THREE.Object3D, name: string): void {
    const existing = this._tags.get(obj.uuid)
    if (existing) this._tags.set(obj.uuid, { ...existing, name })
    const ud = obj.userData as Record<string, unknown>
    ud['label'] = name
  }

  /** Assign a semantic tag to an object */
  tagObject(obj: THREE.Object3D, tag: SemanticTag, opts: Partial<Omit<TagInfo, 'tag'>> = {}): void {
    const existing = this._tags.get(obj.uuid)
    const ud = obj.userData as Record<string, unknown>
    const info: TagInfo = {
      tag,
      name: opts.name ?? existing?.name ?? obj.name,
      // A note saved before the object had a tag lives on userData alone (see setNotes).
      notes: opts.notes ?? existing?.notes ?? (ud['notes'] as string | undefined) ?? '',
      roomName: opts.roomName ?? existing?.roomName ?? '',
      floorName: opts.floorName ?? existing?.floorName ?? '',
      manualOverride: true,
    }
    this._tags.set(obj.uuid, info)
    // Update userData so it gets persisted in the next GLB export
    ud['tag'] = tag
    ud['label'] = info.name
    ud['notes'] = info.notes
    ud['roomName'] = info.roomName
    ud['floorName'] = info.floorName
    ud['manualOverride'] = true

    // Refresh material in semantic mode
    if (this._mode === 'semantic' && obj instanceof THREE.Mesh) {
      this._applySemanticMaterial(obj)
    }
  }

  /**
   * Save a note. An object without a tag keeps no tag entry, so a note alone never
   * writes a category or marks a manual override.
   */
  setNotes(obj: THREE.Object3D, notes: string): void {
    const existing = this._tags.get(obj.uuid)
    if (existing) this.tagObject(obj, existing.tag, { ...existing, notes })
    else (obj.userData as Record<string, unknown>)['notes'] = notes
  }

  getTagInfo(obj: THREE.Object3D): TagInfo | undefined {
    return this._tags.get(obj.uuid)
  }

  /**
   * Brings this editor's record of an object back in step with its userData, after the viewer changed the label, tag
   * or notes there (a live edit, a revert, a new object added by hand). An object with no tag keeps no record, as in
   * setScene. `manualOverride` true marks a tag a person chose, as tagObject does. What is drawn in its kind's colour is
   * drawn again, with its box edges, which an optimized scan has beside the object and under the labelled node above both.
   */
  syncFromUserData(obj: THREE.Object3D, manualOverride?: boolean): void {
    const ud = obj.userData as Record<string, unknown>
    const tag = typeof ud['tag'] === 'string' && ud['tag'] ? ud['tag'] as SemanticTag : null
    const existing = this._tags.get(obj.uuid)
    if (manualOverride) ud['manualOverride'] = true
    if (!tag) {
      this._tags.delete(obj.uuid)
    } else {
      this._tags.set(obj.uuid, {
        tag,
        name: (ud['label'] as string | undefined) ?? obj.name,
        notes: (ud['notes'] as string | undefined) ?? '',
        roomName: (ud['roomName'] as string | undefined) ?? existing?.roomName ?? '',
        floorName: (ud['floorName'] as string | undefined) ?? existing?.floorName ?? '',
        manualOverride: manualOverride ?? existing?.manualOverride ?? !!ud['manualOverride'],
      })
    }
    this._drawAgain(objectNodeSet(obj).at(-1)!)
  }

  getInspectorData(obj: THREE.Object3D): InspectorData {
    const ud = obj.userData as Record<string, unknown>
    const tagInfo = this._tags.get(obj.uuid)
    const wp = new THREE.Vector3()
    obj.getWorldPosition(wp)
    const dims = scanGeometryBounds(obj).getSize(new THREE.Vector3())
    const base = ud['baseFields'] as { label?: unknown } | undefined
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
    const origin = ud['origin']
    const labelSource = ud['labelSource']
    const descriptionSource = ud['descriptionSource']
    const facts = ud['facts']

    return {
      objectId: obj.uuid,
      name: tagInfo?.name ?? (ud['label'] as string | undefined) ?? obj.name,
      tag: tagInfo?.tag ?? (ud['tag'] as SemanticTag | undefined),
      label: text(ud['label']),
      aiLabel: text(ud['aiLabel']) ?? text(base?.label) ?? text(ud['label']),
      labelSource: labelSource === 'vision' || labelSource === 'user' || labelSource === 'scene' ? labelSource : undefined,
      origin: origin === 'vision' || origin === 'user' || origin === 'scene' ? origin : undefined,
      confidence: ud['confidence'] as number | undefined,
      description: ud['description'] as string | undefined,
      descriptionSource: descriptionSource === 'vision' || descriptionSource === 'measured' || descriptionSource === 'user' ? descriptionSource : undefined,
      facts: facts && typeof facts === 'object' && !Array.isArray(facts) ? facts as ObjectFacts : undefined,
      factSources: ud['factSources'] && typeof ud['factSources'] === 'object' ? ud['factSources'] as ObjectFactSources : undefined,
      worldPos: { x: +wp.x.toFixed(3), y: +wp.y.toFixed(3), z: +wp.z.toFixed(3) },
      dimensions: { w: +dims.x.toFixed(2), h: +dims.y.toFixed(2), d: +dims.z.toFixed(2) },
      sourceScanIds: Array.isArray(ud['sourceScanIds']) ? ud['sourceScanIds'] as string[] : undefined,
      sessionId: ud['sessionId'] as string | null | undefined,
      scanId: ud['scanId'] as string | undefined,
      capturedAt: ud['capturedAt'] as string | undefined,
      captureIndex: ud['captureIndex'] as number | undefined,
      notes: tagInfo?.notes ?? ud['notes'] as string | undefined,
      roomName: tagInfo?.roomName ?? ud['roomName'] as string | undefined,
      floorName: tagInfo?.floorName ?? ud['floorName'] as string | undefined,
      bbox: ud['bbox'] as number[] | undefined,
    }
  }

  /** Write all tag info back to userData on every tagged node (call before re-export) */
  flushTags(): void {
    if (!this._scene) return
    this._scene.traverse((obj) => {
      const info = this._tags.get(obj.uuid)
      if (!info) return
      const ud = obj.userData as Record<string, unknown>
      ud['tag'] = info.tag
      ud['label'] = info.name
      ud['notes'] = info.notes
      ud['roomName'] = info.roomName
      ud['floorName'] = info.floorName
      ud['manualOverride'] = info.manualOverride
    })
  }


  // ── Private helpers ───────────────────────────────────────────────────────────

  private _selectObject(obj: THREE.Object3D): void {
    this._clearSelection()
    this._selected = obj
    obj.traverse((child) => this._highlight(child))
  }

  /** Marks one node of what is picked. A whole scan keeps its light fills, so a thing picked in it stands out. */
  private _highlight(node: THREE.Object3D): void {
    if (!(node instanceof THREE.Mesh)) return
    const mat = Array.isArray(node.material) ? node.material : [node.material]
    for (const m of mat) {
      if (m.userData['outlineFill'] && this._selected?.userData['scope'] !== 'scan-root') m.opacity = PICKED_FILL
      if ('emissive' in m) {
        const anyM = m as any
        if (anyM._origEmissive === undefined) {
          anyM._origEmissive = anyM.emissive ? anyM.emissive.getHex() : 0
        }
        anyM.emissive?.set(0x334466)
      }
    }
  }

  private _clearSelection(): void {
    if (this._selected) {
      this._selected.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const mat = Array.isArray(child.material) ? child.material : [child.material]
          for (const m of mat) {
            if (m.userData['outlineFill']) m.opacity = OUTLINE_FILL
            if ('emissive' in m) {
              const anyM = m as any
              const orig = anyM._origEmissive !== undefined ? anyM._origEmissive : 0
              anyM.emissive?.setHex(orig)
            }
          }
        }
      })
    }
    this._selected = null
  }

  /** The capture material, even while the editor shows semantic colours or a wireframe. */
  captureMaterial(mesh: THREE.Mesh): THREE.Material | THREE.Material[] {
    return this._origMaterials.get(mesh) ?? mesh.material
  }

  private _saveOriginalMaterial(obj: Drawn): void {
    if (!this._origMaterials.has(obj)) {
      this._origMaterials.set(obj,
        Array.isArray(obj.material) ? [...obj.material] : obj.material)
    }
  }

  private _restoreOriginalMaterial(obj: Drawn): void {
    const orig = this._origMaterials.get(obj)
    if (orig === undefined) return
    obj.material = orig
    this._origMaterials.delete(obj)
  }

  private _setMaterial(obj: Drawn, mat: THREE.Material): void {
    this._saveOriginalMaterial(obj)
    obj.material = mat
  }

  private _applySemanticMaterial(obj: THREE.Mesh): void {
    const color = kindColour(this._kindOf(obj))
    const mat = new THREE.MeshStandardMaterial({
      color,
      transparent: true,
      opacity: 0.72,
      roughness: 0.9,
      metalness: 0.0,
    })
    this._saveOriginalMaterial(obj)
    obj.material = mat
  }
}

/**
 * What a save run reports to the right panel. 'conflict': an edit was refused because someone else changed the same field
 * first (isEditConflictError); it is no longer pending, and the other person's value is shown.
 */
export type EditSaveState = 'saving' | 'saved' | 'failed' | 'conflict'

/**
 * True when the server refused an edit because someone else changed the same field of the same object since this editor
 * read the world (a 409 with `conflicts`, TAM-7). postEditPatch in viewer.ts marks the error `conflict: true` once it has
 * drawn the other person's value and dropped the refused one: sending the edit again would write over a change its
 * person never saw, so it is not kept pending.
 */
export function isEditConflictError(error: unknown): boolean {
  return (error as { conflict?: unknown } | null)?.conflict === true
}

/**
 * True when the server refused an edit for good: a 4xx other than 408 or 429. Sending the
 * same edit again cannot change that. The error carries the HTTP status (httpError() in
 * viewer.ts sets it).
 */
export function isPermanentEditError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
}

/**
 * True when the world link refused an edit: a 401 or 403 from the patches route. Those come from
 * the link's own checks (no editor token, an invalid or expired world token, or a role below
 * editor), not from a Companion sign-in. The retry treatment is still isPermanentEditError's.
 * This only picks the copy the right panel and the top bar show.
 */
export function isLinkRefusalError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 401 || status === 403
}

interface PendingEdit {
  readonly edit: () => Promise<void>
  /** The server refused this edit for good. Later saves leave it alone until its own key is saved again. */
  refused: boolean
  /** The world link refused this edit (401, 403). Only meaningful once refused is true. */
  linkRefused: boolean
  /** Dropped because someone else changed the same field first (isEditConflictError): it never reached the server. */
  conflicted: boolean
}

/** A save's own edit and the key it was queued under. */
interface OwnEdit {
  readonly key: string
  readonly entry: PendingEdit
}

/**
 * What one run answers: the save's result, or 'superseded' when a newer save for the same key
 * replaced the edit before this run reached it. The newer save then decides the answer.
 */
type RunResult = boolean | 'superseded'

/**
 * Patch saves for in-memory edits. An edit that fails stays pending, and every later
 * save tries the pending edits again, oldest first, so it reaches the server once a
 * save succeeds. An edit the server refuses for good stays pending too, so it still
 * counts as unsaved, but later saves do not post it again. An edit refused because
 * someone else changed the same field first (isEditConflictError) is dropped instead:
 * the other person's value is what the scene shows, and the queue reports 'conflict'
 * once it drains. Runs are serialized, so two saves never post at the same time. A newer
 * save for the same key replaces the older closure, which already reads the latest
 * in-memory state.
 */
export class PendingSaves {
  private readonly _notify: (state: EditSaveState) => void
  private readonly _pending = new Map<string, PendingEdit>()
  /** The run of the newest save for each key. A save that a newer one replaced answers with that run. */
  private readonly _newestRun = new Map<string, Promise<RunResult>>()
  private _chain: Promise<void> = Promise.resolve()
  private _queued = 0
  private _epoch = 0
  /** An edit was dropped for a conflict since the queue last drained: the drain reports 'conflict'. */
  private _conflicted = false

  /** A draft saved outside this queue needs leave protection, but can't be sent again by Try again. */
  readonly hasDraft: () => boolean

  constructor(notify: (state: EditSaveState) => void, hasDraft: () => boolean = () => false) {
    this._notify = notify
    this.hasDraft = hasDraft
  }

  /** Edits still waiting for the server, including any the server refused. */
  get pendingCount(): number {
    return this._pending.size
  }

  /** Edits the server refused for good. Try again does not send these. */
  get refusedCount(): number {
    let count = 0
    for (const entry of this._pending.values()) {
      if (entry.refused) count++
    }
    return count
  }

  /** Refused edits the world link turned down (401, 403). Only these are named as a link refusal. */
  get linkRefusedCount(): number {
    let count = 0
    for (const entry of this._pending.values()) {
      if (entry.refused && entry.linkRefused) count++
    }
    return count
  }

  /** Whether an edit under `key` still waits for the server. */
  has(key: string): boolean {
    return this._pending.has(key)
  }

  /** Whether the edit under `key` was refused for good: it still counts as unsaved, but nothing sends it again. */
  isRefused(key: string): boolean {
    return this._pending.get(key)?.refused === true
  }

  /** Forgets the edit under `key`, which the person took back. A post already on its way still reaches the server. */
  drop(key: string): void {
    this._pending.delete(key)
    this._newestRun.delete(key)
  }

  /** True while a save is queued or posting, so an edit may still be on its way to the server. */
  get inFlight(): boolean {
    return this._queued > 0
  }

  /**
   * Queue a save. `key` names the edit and `edit` posts its current state. Pass no `edit`
   * to retry only what is pending (Try again). Resolves true when the edit this save
   * queued reached the server, in this run or an earlier one. It resolves false when that
   * edit failed, was refused, or was dropped by a Place switch. A newer save for the same
   * key that replaces it first decides the answer. With no edit, it resolves true when
   * every edit the run attempted reached the server and nothing is still pending.
   */
  save(key: string | null, edit?: () => Promise<void>): Promise<boolean> {
    // Taken now, not when the run starts: a Place switch between the two makes this run stale.
    const epoch = this._epoch
    const own: OwnEdit | null = key !== null && edit ? { key, entry: { edit, refused: false, linkRefused: false, conflicted: false } } : null
    if (own) this._pending.set(own.key, own.entry)
    this._queued++
    const run = this._chain.then(() => this._run(epoch, own))
    this._chain = run.then(() => undefined, () => undefined)
    if (own) this._newestRun.set(own.key, run)
    return this._answer(run, own?.key ?? null)
  }

  /** Forget every pending edit. Called when the scene they were made in is replaced. */
  clear(): void {
    this._epoch++
    this._pending.clear()
    this._newestRun.clear()
    this._conflicted = false
  }

  /** A save that a newer save replaced answers with the newer save's run: its edit is the one that posts. */
  private _answer(run: Promise<RunResult>, key: string | null): Promise<boolean> {
    return run.then((result): boolean | Promise<boolean> => {
      if (result !== 'superseded') return result
      const newest = key === null ? undefined : this._newestRun.get(key)
      return newest ? this._answer(newest, key) : false
    })
  }

  private async _run(epoch: number, own: OwnEdit | null): Promise<RunResult> {
    // A run queued before a Place switch belongs to the scene that was left. It posts
    // nothing and reports nothing.
    const current = (): boolean => epoch === this._epoch
    // Set when this run reaches the save's own edit: true if the server accepted it.
    let ownPosted: boolean | undefined
    let anyFailed = false
    if (current()) {
      this._notify('saving')
      for (const [key, entry] of [...this._pending]) {
        // Skip an edit that was cleared or replaced since this run began. A newer save for
        // it is queued and runs on its own.
        if (this._pending.get(key) !== entry) continue
        // A refused edit is not posted again. It waits for a save of its own key, which replaces it
        // with a fresh entry. A save whose own edit is already refused answers false.
        if (entry.refused) {
          if (entry === own?.entry) ownPosted = false
          continue
        }
        try {
          await entry.edit()
          if (this._pending.get(key) === entry) this._pending.delete(key)
          if (entry === own?.entry) ownPosted = true
        } catch (error) {
          console.error('[viewer] edit not saved:', error)
          anyFailed = true
          if (entry === own?.entry) ownPosted = false
          if (isEditConflictError(error)) {
            // Its value lost to a newer one, which is shown: nothing of it is left to send.
            entry.conflicted = true
            if (this._pending.get(key) === entry) this._pending.delete(key)
            if (current()) this._conflicted = true
          } else if (isPermanentEditError(error)) {
            entry.refused = true
            entry.linkRefused = isLinkRefusalError(error)
          }
        }
      }
    }
    this._queued--
    // Report once the queue drains, and only if no Place switch overtook this run. A conflict is said first, since the
    // person's own value was replaced on screen; the panel's conflict line also says whether anything is still unsaved.
    // Otherwise the panel says "Not saved" while any edit is still pending, including one the server refused.
    if (current() && this._queued === 0) {
      const conflicted = this._conflicted
      this._conflicted = false
      this._notify(conflicted ? 'conflict' : this._pending.size > 0 ? 'failed' : 'saved')
    }
    if (own === null) return current() && !anyFailed && this._pending.size === 0
    if (ownPosted !== undefined) return ownPosted
    // This run did not reach the save's edit. A Place switch dropped it. Otherwise an earlier
    // run already posted it (it has left the queue), or dropped it for a conflict, or a newer
    // save for the key replaced it.
    if (!current() || own.entry.conflicted) return false
    return this._pending.has(own.key) ? 'superseded' : true
  }
}

/**
 * The changes the server does not hold: the edits still waiting to be saved, and each moved object whose move is not
 * one of them. A move whose save failed is both, and is one change. `movedIds` are the uuids of the objects moved since
 * they were last saved.
 */
export function unsavedChanges(saves: Pick<PendingSaves, 'pendingCount' | 'has' | 'hasDraft'>, movedIds: readonly string[]): number {
  return saves.pendingCount + Number(saves.hasDraft()) + movedIds.filter((id) => !saves.has(`transform:${id}`)).length
}

/** Pixels a press may travel before its release counts as a drag. */
export const DRAG_TOLERANCE_PX = 4

/**
 * Pixels a touch or pen press may travel before its release counts as a drag. A finger
 * lands wider and drifts more than a mouse pointer, so a tap with a little movement must
 * still count as a click.
 */
export const TOUCH_DRAG_TOLERANCE_PX = 12

/** The drag tolerance for a press made with this pointer type (PointerEvent.pointerType). */
export function dragToleranceFor(pointerType: string): number {
  return pointerType === 'touch' || pointerType === 'pen' ? TOUCH_DRAG_TOLERANCE_PX : DRAG_TOLERANCE_PX
}

/**
 * True when the pointer moved farther than the tolerance between press and release, so
 * the gesture was a drag (an orbit, or a gizmo move). The click that follows a drag must
 * not pick, measure or clear the selection. With no recorded press it counts as a click.
 */
export function isDragRelease(
  press: { x: number; y: number } | null,
  release: { x: number; y: number },
  tolerancePx: number = DRAG_TOLERANCE_PX,
): boolean {
  if (!press) return false
  return Math.hypot(release.x - press.x, release.y - press.y) > tolerancePx
}

/** True when `obj` and every ancestor of it is visible. A hidden object, or one under a hidden node, is not drawn. */
export function objectRenderable(obj: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (!node.visible) return false
  }
  return true
}

/** What a pick passes through: one node or several, each with everything under it. */
export type PickExclusions = THREE.Object3D | readonly THREE.Object3D[] | null

/** True when `obj` is `root` or sits beneath it. */
function isWithin(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (node === root) return true
  }
  return false
}
