/**
 * The room structure a scan's GLB carries from the AR runtime: one node per plane (`userData.type` 'xr_plane', in the
 * `scene-planes` group) and per kept mesh ('xr_mesh', in `scene-meshes`), written by the scanner's export and by the
 * Unity Quest app (src/world/types.ts, "Scene structure"). They never carry a `label`, so nothing treats them as a
 * detection; this module is how the editor recognises them instead:
 *
 *  - the Layers (viewer.ts, collectLayerNodes): planes are the Planes layer (`floor`), meshes the Meshes layer (`mesh`);
 *  - the pick (editor.ts): a plane or mesh is the room around the objects and lets a click through to them;
 *  - Semantic mode (editor.ts): a plane or mesh is coloured by its tag (`semanticLabel`);
 *  - the schematic map (./schematic-map.ts): floors, walls, doors, windows and raised surfaces.
 *
 * After the optimize pass a node's mesh can sit in an unnamed child (glTF-Transform hoists it, see ./detections.ts), so
 * a mesh is matched through its ancestors, up to the scan root.
 */
import type * as THREE from 'three'

export type SceneNodeType = 'xr_plane' | 'xr_mesh'

export interface SceneNodeInfo {
  type: SceneNodeType
  /** The node that carries the extras (the plane or mesh node itself). */
  node: THREE.Object3D
  data: Record<string, unknown>
}

function sceneTypeOf(data: Record<string, unknown> | undefined): SceneNodeType | null {
  const type = data?.['type']
  return type === 'xr_plane' || type === 'xr_mesh' ? type : null
}

/**
 * The plane or mesh node `obj` belongs to: itself, or the nearest ancestor that is one, below `stopAt` (the scan root;
 * the walk stops at the scene otherwise). Null for everything else, and for any node under a labelled one: a detection
 * is never room structure.
 */
export function sceneNodeOf(obj: THREE.Object3D, stopAt: THREE.Object3D | null = null): SceneNodeInfo | null {
  for (let node: THREE.Object3D | null = obj; node && node !== stopAt; node = node.parent) {
    const data = node.userData as Record<string, unknown> | undefined
    if (data?.['label']) return null
    const type = sceneTypeOf(data)
    if (type) return { type, node, data: data! }
  }
  return null
}

/** True for a plane or mesh node of the room, or a mesh under one. */
export function isSceneStructure(obj: THREE.Object3D, stopAt: THREE.Object3D | null = null): boolean {
  return sceneNodeOf(obj, stopAt) !== null
}

/** The tag a plane or mesh is drawn with: its `semanticLabel` (a SEMANTIC_TAGS word), or null when it has none. */
export function sceneNodeTag(info: SceneNodeInfo | null): string | null {
  const tag = info?.data['semanticLabel']
  return typeof tag === 'string' && tag.trim() ? tag.trim() : null
}
