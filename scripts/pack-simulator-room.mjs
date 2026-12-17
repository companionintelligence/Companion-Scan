// Package three registered scenes (native mesh, measured scene and neural cloud).
// Usage: node scripts/pack-simulator-room.mjs ROOM_DIR VERIFIED_NATIVE_DIR FIELD_DIR [--embed-field]
import { withField } from './lib/embedded-field.mjs'
import { NodeIO } from '@gltf-transform/core'
import { mergeDocuments, unpartition } from '@gltf-transform/functions'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { Quaternion, Vector3 } from 'three'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { check } from './lib/simulator-gltf.mjs'
const json = (x) => JSON.parse(fs.readFileSync(x))
const hash = (x) => crypto.createHash('sha256').update(fs.readFileSync(x)).digest('hex')
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
const near = 0.1
function surface(a) {
  const q = new Quaternion(...a.rotation).invert(),
    at = new Vector3(...a.center)
  const [u, v, w] = a.size.map((x) => x / 2)
  const here = new Vector3()
  const local = (x) => new Vector3(...x).sub(at).applyQuaternion(q)
  const poly = a.boundary === 'contour' ? a.corners.map(local) : null
  return (x, y, z) => {
    here.set(x, y, z).sub(at).applyQuaternion(q)
    const dx = Math.abs(here.x) - u,
      dy = Math.abs(here.y) - v,
      dz = Math.abs(here.z) - w
    if (!poly) {
      if (dx > near || dy > near || dz > near) return Infinity
      // Distance to the boundary (a point, plane, or the six faces of a volume).
      if (dx <= 0 && dy <= 0 && dz <= 0) return Math.max(dx, dy, dz) ** 2
      return Math.max(0, dx) ** 2 + Math.max(0, dy) ** 2 + Math.max(0, dz) ** 2
    }
    if (dz > near) return Infinity
    let inside = false,
      d = Infinity
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const A = poly[j],
        B = poly[i],
        tx = B.x - A.x,
        ty = B.y - A.y
      const rx = here.x - A.x,
        ry = here.y - A.y
      if (B.y > here.y !== A.y > here.y && rx < (ry * tx) / ty) inside = !inside
      const t = Math.max(0, Math.min(1, (rx * tx + ry * ty) / (tx * tx + ty * ty || 1)))
      d = Math.min(d, (rx - t * tx) ** 2 + (ry - t * ty) ** 2)
    }
    return (inside ? 0 : d) + dz ** 2
  }
}

const [r, geometry, dir, option] = process.argv.slice(2)
check(
  r && geometry && dir,
  'Supply exported room, native space records matched to the scene and trained field',
)
check(process.argv.length <= 6 && (!option || option === '--embed-field'), 'Unknown packaging option')
async function pack() {
  const doc = await io.read(r + '/room.glb'),
    root = doc.getRoot(),
    model = root.getDefaultScene()
  const anchors = json(r + '/anchors.json'),
    images = json(r + '/cameras.json')
  const spaces = json(geometry + '/spaces.json')
  for (const item of spaces.spaces) {
    if (Number.isInteger(item.originalSceneIndex)) {
      const old = anchors[item.originalSceneIndex]
      if (old.tag !== item.label) throw Error(old.tag + ' vs ' + item.label)
      const node = root.listNodes().find((x) => x.getExtras().id === old.id)
      node.setExtras({ ...node.getExtras(), nativeSpace: item })
      old.nativeUuid = item.uuid
    } else if (item.box3 && !item.label) {
      const node = root.listNodes().find((x) => x.getExtras().nativeUuid === item.uuid)
      check(node, 'Re-export the room with all native volumes before packaging')
      node.setExtras({ ...node.getExtras(), nativeSpace: item })
    } else if (!item.layout && item.label !== 'GLOBAL_MESH')
      throw Error('Unassigned record ' + item.queryIndex)
  }
  check(
    anchors.every((a) => a.nativeUuid) && new Set(anchors.map((a) => a.nativeUuid)).size === anchors.length,
    'Incomplete mapping of native spaces',
  )
  const dist = anchors.map(surface)
  const native = json(r + '/surface.json')
  const measured = json(geometry + '/verification.json')
  const extra = native.textureCameras ?? []
  check(
    native.cameras === images.length + extra.length && extra.every((c) => c.role === 'texture-only'),
    'Texture cameras missing',
  )
  if (extra.length) {
    const cameraRig = doc.createNode('Texture-only views')
    model.addChild(cameraRig)

    for (const [i, c] of extra.entries()) {
      const name = 'Texture-only ' + c.eye + ' ' + i
      const camera = doc
        .createCamera(name)
        .setType('perspective')
        .setYFov(2 * Math.atan(c.h / (2 * c.fy)))
        .setAspectRatio(c.w / c.h)
        .setZNear(0.025)
        .setZFar(100)
      cameraRig.addChild(
        doc
          .createNode(name)
          .setCamera(camera)
          .setTranslation(c.position)
          .setRotation(c.rotation)
          .setExtras(c),
      )
    }
  }
  const rebuilt = !!native.correctedMeshSha256
  if (rebuilt) {
    const correction = json(r + '/corrected.json')
    check(
      correction.meshSha256 === native.meshSha256 &&
        correction.fieldSha256 === hash(dir + '/field.npz') &&
        native.correctedMeshSha256 === hash(r + '/corrected.bin') &&
        correction.indices === 3 * native.triangles,
      'Different reconstructed surface',
    )
  } else if (native.triangles !== measured.triangles) throw Error('Native topology mismatch')
  fs.writeFileSync(r + '/atlas-anchors.json', JSON.stringify(anchors, null, 2) + '\n')
  const legend = anchors.map((a) => ({
    number: a.index + 1,
    id: a.id,
    name: a.nodeName,
    role: a.role,
    tag: a.tag,
  }))
  const provenance = {
    units: 'm',
    axes: 'OpenXR STAGE',
    method:
      'Closest measured proxy face, contour or isolated point within 10 cm. Spatial association only. A value of zero means no close anchor. No labels inferred by the neural model.',
    records: legend,
    fields: [],
  }
  {
    const variant = option ? 'Joint surface and appearance' : 'Geometry-guided'
    const f = dir,
      field = await io.read(f + '/field-points.glb'),
      metrics = json(f + '/metrics.json')
    check(metrics.guidance.mesh_sha256 === native.meshSha256, 'Different native mesh')
    const src = new Map(metrics.manifest.map((m) => [m.source, m.sha256]))
    if (src.size !== images.length || !images.every((c) => c.sha256 === src.get(c.file)))
      throw Error('Different training data')
    const table = mergeDocuments(doc, field),
      node = table.get(field.getRoot().listScenes()[0])
    node.setName(model.getName() + ' · ' + variant + ' NeRF')
    const mesh = node.listChildren()[0].getMesh(),
      prim = mesh.listPrimitives()[0]
    if (mesh.getExtras().frame !== 'OpenXR STAGE' || prim.getMode() !== 0)
      throw Error('Expected OpenXR point set')
    const x = prim.getAttribute('POSITION').getArray(),
      index = new Uint16Array(x.length / 3)
    const counts = Array(dist.length + 1).fill(0)
    for (let k = 0; k < index.length; k++) {
      let score = near * near + 1e-12,
        hit = 0
      for (let j = 0; j < dist.length; j++) {
        const d = dist[j](x[3 * k], x[3 * k + 1], x[3 * k + 2])
        if (d < score) {
          score = d
          hit = j + 1
        }
      }
      index[k] = hit
      counts[hit]++
    }
    prim.setAttribute(
      '_ANCHOR',
      doc.createAccessor().setType('SCALAR').setArray(index).setBuffer(root.listBuffers()[0]),
    )
    const meta = {
      variant,
      points: index.length,
      within10cm: index.length - counts[0],
      unmatched: counts[0],
      countsByNumber: counts,
      sourceSHA256: hash(f + '/field-points.glb'),
      checkpointSHA256: hash(f + '/field.pt'),
      heldOutPSNRdB: metrics.heldout_pre_refit.psnr_db,
    }
    node.setExtras(meta)
    provenance.fields.push(meta)
  }
  const source = await io.read(r + '/surface.glb')
  const mapping = mergeDocuments(doc, source)
  const env = mapping.get(source.getRoot().listScenes()[0])
  env.setName(model.getName() + (rebuilt ? ' · Reconstructed surface' : ' · Native global mesh'))
  env.setExtras({
    nativeSpace: spaces.spaces.find((o) => o.label === 'GLOBAL_MESH'),
    triangles: native.triangles,
    measuredTriangles: measured.triangles,
    ...(rebuilt ? { reconstruction: json(r + '/corrected.json') } : {}),
  })
  model.setExtras({
    ...model.getExtras(),
    nativeLayout: spaces.spaces.find((o) => o.layout),
    nativeSpaceCount: spaces.spaces.length,
    measuredBounds: anchors.length,
    associations: provenance,
  })
  root.listTextures()[1].setURI('surface.jpg')
  root.setDefaultScene(env)
  await doc.transform(unpartition())
  root.listTextures()[0].setURI('atlas.jpg')
  await io.write(r + '/atlas.gltf', doc)
  if (option) {
    const weight = fs.readFileSync(dir + '/field.npz')
    const field = withField(await io.writeBinary(doc), weight, json(dir + '/novel-cameras.json'))
    fs.writeFileSync(r + '/atlas.glb', field)
  } else await io.write(r + '/atlas.glb', doc)
  for (const ext of ['glb', 'gltf']) {
    const v = (await io.read(r + '/atlas.' + ext)).getRoot()
    if (
      v.listMeshes().length !== anchors.length + 2 ||
      v.listCameras().length !== images.length + extra.length ||
      v.listScenes().length !== 3
    )
      throw Error('Counts changed')
    for (const [j, f] of provenance.fields.entries()) {
      const a = v
        .listScenes()
        [j + 1].listChildren()[0]
        .getMesh()
        .listPrimitives()[0]
        .getAttribute('_ANCHOR')
        .getArray()
      if (a.length !== f.points || a.filter((x) => x === 0).length !== f.unmatched)
        throw Error('lost association')
    }
  }
  console.log(
    native.name,
    provenance.fields.map((f) => [f.points, f.within10cm]),
  )
  fs.writeFileSync(r + '/association.json', JSON.stringify(provenance, null, 2) + '\n')
}

await pack()
