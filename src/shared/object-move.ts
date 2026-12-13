/**
 * Where a person's move in the editor puts a tag in its scan (TAM-2): for the world export (server/world_export.ts) and
 * the Memory push (server/memory_push.ts), which place the tag's own GLB node, not the node the editor moved.
 *
 * The editor moves the LOD it built in place of the tag's mesh (upgradeSemanticMeshes in src/viewer/viewer.ts), and a
 * move patch holds that LOD's local transform (serializeTransform). Where the LOD sits depends on the GLB the editor read:
 *
 *   - an upload's GLB: the tag node holds its mesh itself (src/export/gltf.ts), so the LOD took the tag node's place under
 *     its parent, and the move is the tag node's own new local transform;
 *   - an optimized GLB (the one the editor prefers): quantize() hoisted the mesh into an unnamed child of the tag node
 *     (src/viewer/detections.ts), so the LOD took that child's place inside the tag node, and the move is in the tag
 *     node's frame, with the child's dequantization transform in it.
 *
 * So the tag node's new local matrix is the move itself in the first case, and `node · move · geometry⁻¹` in the second:
 * the mesh under it then sits exactly where the editor drew it, and the tag node's origin (the box's centre, where the
 * capture put the node) is where the person put the box. Its rotation and scale are the person's too.
 *
 * The Memory push sends the sidecar's numbers, not the node's, so it takes what the move did (tagMotion) to them: the
 * sidecar's point goes where the move took the node, and a measured box turns and stretches with it. The exporter gives a
 * tag node its box's rotation (src/export/gltf.ts), so the node's own axes are the box's.
 *
 * Node-API-free (ADR 0002).
 */
import { invertAffine } from '../world/anchor-placement.ts'
import { decomposeMat4, isMatrix16, multiplyMat4, type QuatLike, type Vec3Like } from '../world/mat4.ts'
import type { TransformPatch } from '../world/types.ts'

/** The two local matrices a tag node's move is read against, as the scan's GLB holds them. */
export interface TagNodeFrames {
  /** The tag node's own local matrix. */
  node: readonly number[]
  /**
   * The local matrix of the child holding the tag's mesh when the tag node holds none itself (an optimized GLB): the node
   * the editor's LOD stands in for. Null when the tag node holds its mesh, or has none under it.
   */
  geometry: readonly number[] | null
}

/**
 * Whether a glTF primitive `mode` draws triangles (4, 5, 6; absent is 4), which three's GLTFLoader loads as a Mesh. Lines
 * (the exporter's wireframe overlay) and points load as other objects, which the editor never builds an LOD from
 * (resolveDetectionMesh in src/viewer/detections.ts).
 */
export function isTriangleMode(mode: number | undefined): boolean {
  return mode === undefined || mode === 4 || mode === 5 || mode === 6
}

/** The column-major matrix of a position, a unit quaternion and a scale, as `THREE.Matrix4.compose` builds it. */
export function composeMat4(
  position: readonly number[],
  rotation: readonly number[],
  scale: readonly number[],
): number[] {
  const [x, y, z, w] = [rotation[0]!, rotation[1]!, rotation[2]!, rotation[3]!]
  const [sx, sy, sz] = [scale[0]!, scale[1]!, scale[2]!]
  const x2 = x + x, y2 = y + y, z2 = z + z
  const xx = x * x2, xy = x * y2, xz = x * z2
  const yy = y * y2, yz = y * z2, zz = z * z2
  const wx = w * x2, wy = w * y2, wz = w * z2
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    position[0]!, position[1]!, position[2]!, 1,
  ]
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * The local matrix `move` gives the node the editor moved, whose matrix in the scan is `captured`: the move's matrix, or
 * for a move saved with only a position (an older client's), that position with the node's rotation and scale as they
 * were. Null when the move holds neither.
 */
export function movedEditNodeMatrix(captured: readonly number[], move: TransformPatch): number[] | null {
  if (isMatrix16(move.matrix)) return [...move.matrix]
  const position = move.position
  if (!position || !finite(position.x) || !finite(position.y) || !finite(position.z)) return null
  const matrix = [...captured]
  matrix[12] = position.x
  matrix[13] = position.y
  matrix[14] = position.z
  return matrix
}

/**
 * The tag node's local matrix after `move` (a move patch's `transform`): see the header. Null when the move holds no
 * place, or the child's matrix cannot be inverted (a mesh squashed flat), so the caller leaves the tag where it was.
 */
export function movedTagMatrix(frames: TagNodeFrames, move: TransformPatch): number[] | null {
  const moved = movedEditNodeMatrix(frames.geometry ?? frames.node, move)
  if (!moved) return null
  if (!frames.geometry) return moved
  const inverse = invertAffine([...frames.geometry])
  if (!inverse) return null
  return multiplyMat4(multiplyMat4(frames.node, moved), inverse)
}

/** The Hamilton product `a · b`: the rotation `b`, then `a`. */
export function multiplyQuat(a: QuatLike, b: QuatLike): QuatLike {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  }
}

/** What a move did to a tag, in its scan's frame (tagMotion). */
export interface TagMotion {
  /** Takes a point that moves with the tag from where the capture put it to where the move put it. */
  matrix: number[]
  /** The turn the move added: an orientation `q` of the tag becomes `turn · q`. */
  turn: QuatLike
  /** How many times longer each of the tag node's own axes became. */
  stretch: Vec3Like
}

/**
 * What `move` did to the tag node whose frames are `frames` (`parent`: where its parent sits in the scan). Null when the
 * move cannot be placed (movedTagMatrix) or the node's own matrix cannot be undone (an axis of length 0).
 */
export function tagMotion(frames: TagNodeFrames & { parent: readonly number[] }, move: TransformPatch): TagMotion | null {
  const moved = movedTagMatrix(frames, move)
  if (!moved) return null
  const before = multiplyMat4(frames.parent, frames.node)
  const after = multiplyMat4(frames.parent, moved)
  const undo = invertAffine(before)
  if (!undo) return null
  const was = decomposeMat4(before)
  const now = decomposeMat4(after)
  // The turn from the old orientation to the new one, in the scan frame: now · was⁻¹ (the conjugate, for unit quaternions).
  const turn = multiplyQuat(now.rotation, { x: -was.rotation.x, y: -was.rotation.y, z: -was.rotation.z, w: was.rotation.w })
  const length = Math.hypot(turn.x, turn.y, turn.z, turn.w)
  const stretch = { x: now.scale.x / was.scale.x, y: now.scale.y / was.scale.y, z: now.scale.z / was.scale.z }
  const matrix = multiplyMat4(after, undo)
  const numbers = [...matrix, length, stretch.x, stretch.y, stretch.z]
  if (!numbers.every(Number.isFinite) || length === 0) return null
  return {
    matrix,
    turn: { x: turn.x / length, y: turn.y / length, z: turn.z / length, w: turn.w / length },
    stretch,
  }
}
