/** Local-only export from a saved walk. Rebuild the files from a whitelist,
 * never copy sidecars, image URLs, model paths, GPS or unreviewed detections. */
import { cutDoor, type DoorReview } from './room-door.ts'
import { Document, WebIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { strToU8, zipSync } from 'fflate'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { inspectRoom } from '../explore/room-model.ts'
import { solvedViews, type Frame } from './walk-model.ts'
import {
  checkBodies,
  collisionShell,
  stageUsd,
  type Shell,
  type Body,
  type BodyReview,
} from './room-collision.ts'

export type Camera = Pick<Frame, 'index' | 'pose' | 'intrinsics' | 'epoch'>
export interface PackageSplat {
  bytes: Uint8Array
  info: {
    status: string
    scanId?: string
    sessionId?: string
    poseFrame?: string
    frameCount?: number
    gaussianCount?: number
    quality?: { degenerate?: boolean }
    otherEpochFrames?: number
  }
  scanId: string
  sessionId: string
  solverFrames?: unknown
}

export function cameraMap(frames: Camera[], epoch: number) {
  const seen = new Set<number>()
  if (!frames.length || frames.length > 2000 || !Number.isSafeInteger(epoch) || epoch < 0)
    throw Error('Missing tracked views.')
  return frames.map((f) => {
    const { x, y, z } = f.pose.position
    const r = f.pose.rotation,
      q = new Quaternion(r.x, r.y, r.z, r.w)
    if (
      ![r.x, r.y, r.z, r.w].every(Number.isFinite) ||
      !Number.isInteger(f.index) ||
      f.index < 0 ||
      f.index > 99999 ||
      seen.has(f.index) ||
      f.epoch !== epoch ||
      ![x, y, z].every((n) => Number.isFinite(n) && Math.abs(n) < 1000) ||
      !(Math.abs(q.length() - 1) < 0.01)
    )
      throw Error('The cameras must share a single tracking segment.')
    seen.add(f.index)
    const lens = f.intrinsics
    const matrix = new Matrix4().makeRotationFromQuaternion(q.normalize()).setPosition(x, y, z)
    return {
      index: f.index,
      file: 'kf-' + String(f.index).padStart(5, '0') + '.jpg',
      cameraToRoom: matrix.toArray(),
      intrinsics: Object.fromEntries(
        (['fx', 'fy', 'cx', 'cy', 'width', 'height', 'fovYDeg'] as const)
          .filter((k) => Number.isFinite(lens[k]))
          .map((k) => [k, lens[k]]),
      ),
    }
  })
}

type Views = ReturnType<typeof cameraMap>
export function cameraDiagram(shell: Shell, cameras: Views, edge?: number) {
  const line = shell.polygon.map((p) => [p.x, p.y])
  const path = cameras.map(({ cameraToRoom: m }) => [m[12], m[14]])
  const bounds = [...path, ...line]
  const xs = bounds.map((p) => p[0]),
    zs = bounds.map((p) => p[1])
  const x = Math.min(...xs),
    z = Math.min(...zs)
  const s = 700 / Math.max(Math.max(...xs) - x, Math.max(...zs) - z)
  const xy = ([u, v]: number[]) => [(u - x) * s + 50, (v - z) * s + 50].map(Math.round).join(',')
  const selected = edge === undefined ? [] : [line[edge], line[(edge + 1) % line.length]]
  const highlight = selected.length
    ? `<polyline points="${selected.map(xy).join(' ')}" fill="none" stroke="#ffb75b" stroke-width="10"/>` +
      selected
        .map(
          (p, i) =>
            `<g transform="translate(${xy(p)})"><circle r="31" fill="#ffb75b"/><text y="14" text-anchor="middle" font-family="sans-serif" font-size="40">${i ? 'B' : 'A'}</text></g>`,
        )
        .join('')
    : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" role="img">
<title>Tracked views from above. X right, Z down. Green marks the first camera.</title>
<rect width="800" height="800" fill="#061820"/>
<polygon points="${line.map(xy).join(' ')}" fill="#103240" stroke="#7dabb4" stroke-width="3"/>
<polyline points="${path.map(xy).join(' ')}" fill="none" stroke="#89d6ff" stroke-width="3"/>
${cameras.map(({ cameraToRoom: m, index }, i) => `<g transform="translate(${xy(path[i])})"><title>Photo ${index + 1}</title><path d="M0 0l${-m[8] * 20} ${-m[10] * 20}" stroke="#fff" stroke-width="2"/><circle r="${i ? 3 : 7}" fill="${i ? '#89d6ff' : '#91f0d5'}"/></g>`).join('')}
${highlight}
</svg>`
}

// A solver's placement is normally unrelated to the device. Only admit
// the special case of a fixed camera solve, checked against every pose.
export function alignedPly(s: PackageSplat, frames: Camera[], views: Views) {
  const { info: m, bytes } = s
  if (
    m.status !== 'ok' ||
    m.quality?.degenerate !== false ||
    !s.sessionId ||
    !s.scanId ||
    m.scanId !== s.scanId ||
    m.sessionId !== s.sessionId ||
    m.otherEpochFrames ||
    !Number.isSafeInteger(m.frameCount) ||
    !(m.frameCount! > 0 && m.frameCount! <= frames.length)
  )
    throw Error('The splat does not match this walk. Export without it or retrain.')
  if (m.poseFrame === 'solver') {
    const raw = s.solverFrames
    const solved = solvedViews(raw, frames)
    if (
      !Array.isArray(raw) ||
      raw.length !== frames.length ||
      solved.size !== frames.length ||
      m.frameCount !== frames.length ||
      views.some((v) => {
        const a = solved.get(v.index)
        return (
          !a ||
          new Matrix4()
            .fromArray(a)
            .transpose()
            .elements.some((n, i) => Math.abs(n - v.cameraToRoom[i]) > 1e-4)
        )
      })
    )
      throw Error('The solved cameras moved. Uncheck the splat or retrain with recorded poses.')
  } else if (m.poseFrame !== 'capture') throw Error('The splat uses an unknown or mixed coordinate frame.')
  const head = new TextDecoder().decode(bytes.subarray(0, 8192))
  const end = head.indexOf('end_header\n') + 11
  const lines = head
    .slice(0, end)
    .trimEnd()
    .split('\n')
    .filter((l) => !l.startsWith('comment '))
  const fields = lines.slice(3, -1)
  const n = m.gaussianCount!
  const valid =
    Number.isInteger(n) &&
    n > 0 &&
    n <= 1500000 &&
    end > 11 &&
    lines[0] === 'ply' &&
    lines[1] === 'format binary_little_endian 1.0' &&
    lines[2] === 'element vertex ' + n &&
    fields.every((l) => /^property float [a-z0-9_]+$/.test(l)) &&
    new Set(fields).size === fields.length &&
    [
      'x',
      'y',
      'z',
      'opacity',
      'rot_0',
      'rot_1',
      'rot_2',
      'rot_3',
      'scale_0',
      'scale_1',
      'scale_2',
      'f_dc_0',
      'f_dc_1',
      'f_dc_2',
    ].every((k) => fields.includes('property float ' + k)) &&
    bytes.length === end + n * fields.length * 4
  if (!valid) throw Error('Expected a complete binary Gaussian PLY matching the training report.')
  const data = new DataView(bytes.buffer, bytes.byteOffset + end, bytes.length - end)
  for (let i = 0; i < data.byteLength; i += 4)
    if (!Number.isFinite(data.getFloat32(i, true))) throw Error('The splat contains invalid values.')
  const header = strToU8(lines.join('\n') + '\n')
  const out = new Uint8Array(header.length + bytes.length - end)
  out.set(header)
  out.set(bytes.subarray(end), header.length)
  return out
}

interface Geometry {
  xyz: Float32Array
  uv: Float32Array
  image: Uint8Array<ArrayBuffer>
}

// Read only reconstruct-room's unindexed, untransformed surface. inspectRoom
// has already validated chunk bounds, scene hierarchy and embedded resources.
export function packageSource(bytes: ArrayBuffer, epoch: number) {
  const model = inspectRoom(bytes)
  const length = new DataView(bytes).getUint32(12, true)
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)))
  const metadata = j.extras?.roomReconstruction
  if (
    !model.reconstructed ||
    !model.scale ||
    !['metric', 'estimated-metric'].includes(model.scale) ||
    metadata?.epoch !== epoch ||
    metadata?.poseSource !== 'capture' ||
    model.scenes.room === undefined ||
    model.anchors.filter((a) => a.tag === 'FLOOR' && a.role === 'surface').length !== 1 ||
    model.anchors.filter((a) => a.tag === 'CEILING' && a.role === 'surface').length !== 1
  )
    throw Error('Use a single measured room with tracked cameras, a floor and a ceiling.')
  const floor = model.anchors.find((a) => a.tag === 'FLOOR' && a.role === 'surface')!
  const ceiling = model.anchors.find((a) => a.tag === 'CEILING' && a.role === 'surface')!
  if (
    !floor.corners ||
    floor.boundary !== 'contour' ||
    !ceiling.corners ||
    [floor, ceiling].some((a) => a.corners!.some((p) => Math.abs(p[1] - a.center[1]) > 0.02))
  )
    throw Error('Use level floor and ceiling contours for collision.')
  const shell = collisionShell({
    floorZ: floor.center[1],
    ceilingZ: ceiling.center[1],
    walls: [],
    rooms: [{ polygon: floor.corners.map(([x, , z]) => [x, -z]) }],
  })
  const scene = j.scenes[model.scenes.room]
  const node = j.nodes[scene.nodes[0]]
  const prims = j.meshes[node.mesh]?.primitives
  const p = prims?.[0]
  const texture = j.materials?.[p?.material]?.pbrMetallicRoughness?.baseColorTexture
  const image = j.images?.[j.textures?.[texture?.index]?.source]
  if (
    scene.nodes.length !== 1 ||
    !node ||
    node.matrix ||
    node.scale ||
    node.translation ||
    node.rotation ||
    node.children ||
    prims?.length !== 1 ||
    (p.mode ?? 4) !== 4 ||
    p.indices !== undefined ||
    image?.mimeType !== 'image/jpeg'
  )
    throw Error('This room needs a textured reconstruction first.')
  const attribute = (name: string, size: number) => {
    const a = j.accessors[p.attributes[name]],
      b = j.bufferViews[a?.bufferView]
    if (
      !a ||
      a.type !== 'VEC' + size ||
      a.componentType !== 5126 ||
      !b ||
      a.byteOffset ||
      (b.byteStride ?? size * 4) !== size * 4 ||
      b.byteLength !== a.count * size * 4 ||
      a.count % 3 ||
      a.count > 600000
    )
      throw Error('Unsupported room geometry.')
    const values = new Float32Array(bytes, length + 28 + (b.byteOffset ?? 0), a.count * size)
    if (!values.every((n) => Number.isFinite(n) && Math.abs(n) < 1000)) throw Error('Invalid coordinates.')
    return values
  }
  const xyz = attribute('POSITION', 3),
    uv = attribute('TEXCOORD_0', 2)
  const v = j.bufferViews[image.bufferView]
  if (!v || xyz.length * 2 !== uv.length * 3 || v.byteLength > 20 * 1024 * 1024)
    throw Error('Invalid room texture.')
  const atlas = new Uint8Array(bytes, length + 28 + (v.byteOffset ?? 0), v.byteLength)
  if (atlas[0] !== 255 || atlas[1] !== 216 || atlas[2] !== 255) throw Error('Expected a JPEG texture.')
  return { model, shell, mesh: { xyz, uv, image: atlas }, epoch }
}
export type PackageSource = ReturnType<typeof packageSource>

// Clip at true edge intersections, interpolating UVs. Dropping intersecting
// triangles would remove entire walls in a sparsely triangulated room.
export function cutMesh(mesh: Geometry, top: number) {
  const xyz: number[] = [],
    uv: number[] = []
  for (let i = 0; i < mesh.xyz.length / 3; i += 3) {
    const tri = []
    for (let j = i; j < i + 3; j++) {
      const k = j === i + 2 ? i : j + 1
      const a = [...mesh.xyz.subarray(3 * j, 3 * j + 3), ...mesh.uv.subarray(2 * j, 2 * j + 2)]
      const b = [...mesh.xyz.subarray(3 * k, 3 * k + 3), ...mesh.uv.subarray(2 * k, 2 * k + 2)]
      if (a[1] <= top) tri.push(a)
      if ((a[1] < top && b[1] > top) || (a[1] > top && b[1] < top)) {
        const t = (top - a[1]) / (b[1] - a[1])
        tri.push(a.map((x, l) => x + t * (b[l] - x)))
      }
    }
    for (let j = 2; j < tri.length; j++)
      for (const [x, y, z, u, v] of [tri[0], tri[j - 1], tri[j]]) {
        xyz.push(x, y, z)
        uv.push(u, v)
      }
  }
  if (!xyz.length) throw Error('The cut leaves no surface.')
  return { xyz: Float32Array.from(xyz), uv: Float32Array.from(uv), image: mesh.image }
}

// Visible subset, not a completed solid. Stay off the floor and discard
// any triangle crossing the reviewed bounds to keep walls out of the crop.
export function cropMesh(mesh: Geometry, b: Body) {
  const inv = b.q.clone().invert(),
    p = new Vector3()
  const xyz: number[] = [],
    uv: number[] = []
  outer: for (let i = 0; i < mesh.xyz.length; i += 9) {
    for (let j = i; j < i + 9; j += 3) {
      p.fromArray(mesh.xyz, j).sub(b.center).applyQuaternion(inv)
      if (
        Math.abs(p.x) > b.size.x / 2 ||
        Math.abs(p.z) > b.size.z / 2 ||
        p.y <= -b.size.y / 2 + 0.01 ||
        p.y > b.size.y / 2
      )
        continue outer
    }
    xyz.push(...mesh.xyz.subarray(i, i + 9))
    uv.push(...mesh.uv.subarray((i * 2) / 3, (i * 2) / 3 + 6))
    if (xyz.length > 900000) throw Error('Object is too large to isolate here.')
  }
  if (xyz.length < 9)
    throw Error('No complete surface triangle inside this box. Exclude it or capture more detail.')
  return { xyz: Float32Array.from(xyz), uv: Float32Array.from(uv), image: mesh.image }
}

// glTF Transform requires ArrayBuffer-backed views. Keep normal room
// meshes zero-copy and take an owned copy if shared memory supplied a view.
function exportArray(values: Float32Array) {
  return values.buffer instanceof ArrayBuffer
    ? new Float32Array(values.buffer, values.byteOffset, values.length)
    : values.slice()
}

async function glb(name: string, xyz: Float32Array, texture?: Geometry) {
  const doc = new Document(),
    buffer = doc.createBuffer()
  const prim = doc
    .createPrimitive()
    .setAttribute(
      'POSITION',
      doc.createAccessor().setType('VEC3').setArray(exportArray(xyz)).setBuffer(buffer),
    )
  const mat = doc.createMaterial().setDoubleSided(true).setMetallicFactor(0)
  if (texture) {
    prim.setAttribute(
      'TEXCOORD_0',
      doc.createAccessor().setType('VEC2').setArray(exportArray(texture.uv)).setBuffer(buffer),
    )
    const image = doc.createTexture().setImage(texture.image).setMimeType('image/jpeg')
    mat
      .setBaseColorTexture(image)
      .setExtension('KHR_materials_unlit', doc.createExtension(KHRMaterialsUnlit).createUnlit())
  }
  const scene = doc
    .createScene(name)
    .addChild(doc.createNode(name).setMesh(doc.createMesh().addPrimitive(prim.setMaterial(mat))))
  doc.getRoot().setDefaultScene(scene)
  return new WebIO().registerExtensions([KHRMaterialsUnlit]).writeBinary(doc)
}

export async function buildPackage(
  source: PackageSource,
  frames: Camera[],
  options: {
    cutHeightM: number
    splat?: PackageSplat
    simulation?: { reviewed: true; bodies: BodyReview[]; door?: DoorReview }
    maxBytes?: number
  },
) {
  const { mesh, model, shell, epoch } = source
  const { cutHeightM, simulation, splat } = options
  const cameras = cameraMap(frames, epoch)
  if (!(cutHeightM >= 0.1 && cutHeightM < shell.ceiling - shell.floor))
    throw Error('Choose a cut below the ceiling.')
  if (simulation && simulation.reviewed !== true) throw Error('Confirm the collision proxy before exporting.')
  const bodies = checkBodies(shell, model.anchors, simulation?.bodies ?? [])
  if (simulation?.door && model.scale !== 'metric')
    throw Error('A measured scale is required to open a doorway.')
  const opening = simulation?.door ? cutDoor(shell, bodies, simulation.door) : undefined
  const collision = opening?.shell ?? shell
  const files: Record<string, Uint8Array> = {}
  const maxBytes = Math.min(options.maxBytes ?? 160 * 1024 ** 2, 160 * 1024 ** 2)
  let total = 0
  const add = (name: string, data: Uint8Array) => {
    total += data.length
    if (total > maxBytes) throw Error('Package too large. Exclude the splat or select fewer objects.')
    files[name] = data
  }
  const json = (data: unknown) => strToU8(JSON.stringify(data, null, 2) + '\n')
  if (splat) {
    if (splat.bytes.length > maxBytes) throw Error('Splat too large for this package.')
    add('gaussians.ply', alignedPly(splat, frames, cameras))
  }
  add(
    'cameras.json',
    json({ convention: 'Camera to room, column major, +Y up, -Z forward, metres', epoch, cameras }),
  )
  add('cameras.svg', strToU8(cameraDiagram(shell, cameras)))
  add('room.glb', await glb('Room', mesh.xyz, mesh))
  const cut = cutMesh(mesh, shell.floor + cutHeightM)
  add('cutaway.glb', await glb('Cutaway', cut.xyz, cut))
  add('collision.glb', await glb('Collision', collision.xyz))
  const objects = []
  for (const [i, b] of bodies.entries()) {
    const crop = cropMesh(mesh, b)
    const file = 'objects/body-' + i + '.glb'
    add(file, await glb('Body_' + i, crop.xyz, crop))
    objects.push({
      file,
      prim: '/Room/Body_' + i,
      label: b.anchor.tag,
      review: b.review,
      observedCenter: b.center.toArray(),
      proxyCenter: b.seated.toArray(),
      rotationXYZW: b.q.toArray(),
      sizeM: b.size.toArray(),
      triangles: crop.xyz.length / 9,
    })
  }
  if (simulation) add('simulation.usda', strToU8(stageUsd(collision, bodies, opening?.replay)))
  const manifest = {
    version: 1,
    frame: 'capture',
    epoch,
    units: 'm',
    axes: 'right-handed Y-up',
    scale: model.scale,
    floorY: shell.floor,
    ceilingY: shell.ceiling,
    cutHeightM,
    cameraCount: cameras.length,
    coverage: { photographed: model.texture, estimated: model.estimated, missing: model.missing },
    gaussianCount: splat?.info.gaussianCount ?? 0,
    objects,
    ...(opening ? { doorReplay: opening.replay } : {}),
    collision: opening
      ? 'One reviewed doorway in the static shell. Inward kinematic leaf in the USD scene only. The textured scan stays unchanged.'
      : 'Single enclosed shell from the floor contour and ceiling. Doors are closed. No stairs or furniture inferred.',
    simulation: opening
      ? 'Reviewed proposal. The inward leaf stops at predicted contact with wall segments or selected body bounds. Actual dynamics may differ.'
      : simulation
        ? bodies.length
          ? 'Reviewed box proxies and static shell. Object GLBs are visible crops in room coordinates and share the full room atlas.'
          : 'Reviewed static shell only.'
        : 'Omitted',
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.length])),
  }
  add('manifest.json', json(manifest))
  return { manifest, bytes: zipSync(files, { level: 0 }) }
}
