import { inspectRoom } from '../../explore/room-model.ts'
import { FLOAT, UNSIGNED_INT, UNSIGNED_SHORT, parseGlb } from '../../shared/glb-read.ts'
import { builder, type Mesh } from './reconstruction-geometry.ts'

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw Error('The Build room file has damaged or unsupported geometry.')
}

/** Read the measured Room surface or Fused depth scene from Scan's Build room.
 * Use no image, loader or URL. The exporter (scripts/reconstruct-room.mjs)
 * writes untransformed triangle lists and one explicit Measurements scene. */
export function importRoom(bytes: ArrayBuffer): Mesh {
  const model = inspectRoom(bytes)
  const { json: j, bin } = parseGlb(new Uint8Array(bytes))
  const r = j.extras?.roomReconstruction
  if (
    r?.version !== 1 ||
    r.scale !== 'metric' ||
    r.poseSource !== 'capture' ||
    !Number.isSafeInteger(r.epoch) ||
    r.epoch < 0
  )
    throw Error(
      'Choose a metric Build room file with a single tracked capture. Relative scale cannot anchor a guide.',
    )
  const floors = model.anchors.filter((a) => a.role === 'surface' && a.tag === 'FLOOR')
  const floor = floors[0]
  if (
    floors.length !== 1 ||
    !model.plan ||
    !floor.corners ||
    floor.boundary !== 'contour' ||
    floor.corners.length < 3 ||
    Math.abs(floor.center[1]) > 100 ||
    floor.corners.some((p) => Math.max(...p.map(Math.abs)) > 100 || Math.abs(p[1] - floor.center[1]) > 0.02)
  )
    throw Error('The room needs one level, measured floor contour. Capture it before building the room again.')
  requireValid(model.scenes.bounds !== undefined && j.scenes[model.scenes.bounds].name === 'Measurements')
  const length = j.buffers[0].byteLength
  requireValid(
    j.asset?.version === '2.0' &&
      bin &&
      Number.isSafeInteger(length) &&
      length > 0 &&
      bin.byteLength % 4 === 0 &&
      length <= bin.byteLength &&
      bin.byteLength - length <= 3,
  )
  // Only the flat, uncompressed accessor layout produced by the room worker.
  const data = bin
  function attribute(index: number, position: boolean) {
    requireValid(Number.isSafeInteger(index))
    const a = j.accessors[index],
      v = j.bufferViews[a?.bufferView]
    requireValid(
      a &&
        v &&
        !a.normalized &&
        !a.extensions &&
        !v.extensions &&
        v.buffer === 0 &&
        a.type === (position ? 'VEC3' : 'SCALAR') &&
        (position ? a.componentType === FLOAT : [UNSIGNED_INT, UNSIGNED_SHORT].includes(a.componentType)) &&
        a.count <= 600_000 &&
        (a.byteOffset ?? 0) === 0,
    )
    const size = a.componentType === UNSIGNED_SHORT ? 2 : 4
    const stride = position ? 12 : size
    const offset = v.byteOffset ?? 0,
      end = offset + v.byteLength
    requireValid(
      Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset % size === 0 &&
        (v.byteStride ?? stride) === stride &&
        v.byteLength === a.count * stride &&
        end <= length,
    )
    for (const image of j.images ?? []) {
      const imageView = j.bufferViews[image.bufferView]
      const start = imageView.byteOffset ?? 0
      requireValid(end <= start || offset >= start + imageView.byteLength)
    }
    const start = data.byteOffset + offset
    return position
      ? new Float32Array(bytes, start, a.count * 3)
      : size === 2
        ? new Uint16Array(bytes, start, a.count)
        : new Uint32Array(bytes, start, a.count)
  }
  function sceneGeometry(index: number, depth: boolean) {
    const scene = j.scenes[index]
    const node = j.nodes[scene.nodes?.[0]]
    const prims = j.meshes[node?.mesh]?.primitives
    const p = prims?.[0]
    requireValid(
      Array.isArray(scene.nodes) &&
        scene.name === (depth ? 'Fused depth' : 'Room surface') &&
        scene.nodes.length === 1 &&
        node &&
        !node.children &&
        !node.extensions &&
        !node.matrix &&
        !node.translation &&
        !node.rotation &&
        !node.scale &&
        node.skin === undefined &&
        prims?.length === 1 &&
        (p.mode ?? 4) === 4 &&
        !p.targets &&
        !p.extensions,
    )
    const points = attribute(p.attributes.POSITION, true)
    if (depth) {
      const indices = attribute(p.indices, false)
      requireValid(
        r.fusedDepth?.triangles === indices.length / 3 &&
          Number.isInteger(r.fusedDepth.frames) &&
          r.fusedDepth.frames >= 2 &&
          r.fusedDepth.frames <= 48,
      )
      return { points, indices }
    }
    requireValid(p.indices === undefined && r.triangles === points.length / 9)
    return { points, indices: undefined }
  }

  const surface = model.scenes.room
  // Native measured triangles win. A registered depth scene adds detail to
  // a planar shell in the same capture frame. Never use unregistered clouds.
  const fusion = model.scenes.fusion
  const depth = fusion !== undefined && (r.source === 'planes' || r.source === 'points')
  if (!depth && !model.reconstructed)
    throw Error('No measured 3D surfaces. A camera path, a point cloud or a floor sketch alone is insufficient.')
  const result = builder('import', depth ? 'depth' : model.reconstructed!, floor.center[1])
  if (model.reconstructed) {
    requireValid(surface !== undefined && surface === (j.scene ?? 0))
    result.add(sceneGeometry(surface, false).points)
  }
  if (depth) {
    const { points, indices } = sceneGeometry(fusion, true)
    result.add(points, indices)
  }
  return result.finish()
}
