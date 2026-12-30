/** Synthetic metric Build room with a separate floor datum, a counter and a table. */
import { Document, NodeIO, VertexLayout } from '@gltf-transform/core'
import { BoxGeometry, PlaneGeometry } from 'three'

export async function roomFile(
  metadata: Record<string, unknown> = {},
  floor: Record<string, unknown> | null = {},
  fusion = false,
  dense = false,
) {
  const y = 1.25
  const shell = new BoxGeometry(4, 2.6, 5).translate(0, 1.3 + y, -1)
  const counter = new BoxGeometry(0.6, 0.9, 2).translate(1.7, 0.45 + y, -1)
  const table = new BoxGeometry(0.8, 0.8, 1.2).translate(-1.3, 0.4 + y, -1)
  const surfaces = [
    shell,
    counter,
    table,
    ...(dense ? [new PlaneGeometry(4, 2.6, 160, 128).translate(0, 1.3 + y, -2)] : []),
  ]
  const positions = Float32Array.from(
    surfaces.flatMap((g) => Array.from(g.toNonIndexed().getAttribute('position').array)),
  )
  const doc = new Document(),
    buf = doc.createBuffer()
  function prim(points: Float32Array<ArrayBuffer>) {
    return doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setBuffer(buf).setArray(points).setType('VEC3'))
  }
  const scene = doc
    .createScene('Room surface')
    .addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim(positions))))
  if (floor)
    doc.createScene('Measurements').addChild(
      doc.createNode().setExtras({
        role: 'surface',
        tag: 'FLOOR',
        id: 'private marker',
        nodeName: 'floor',
        boundary: 'contour',
        center: [0, y, -1],
        rotation: [0, 0, 0, 1],
        size: [4, 0, 5],
        corners: [
          [-2, y, -3.5],
          [2, y, -3.5],
          [2, y, 1.5],
          [-2, y, 1.5],
        ],
        ...floor,
      }),
    )
  if (fusion) {
    const depth = prim(positions.slice(0, 108)).setIndices(
      doc
        .createAccessor()
        .setBuffer(buf)
        .setType('SCALAR')
        .setArray(Uint32Array.from({ length: 36 }, (_, i) => i)),
    )
    doc
      .createScene('Fused depth')
      .setExtras({ derived: 'open3d-tsdf-v1' })
      .addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(depth)))
  }
  doc
    .getRoot()
    .setDefaultScene(scene)
    .setExtras({
      private: 'private marker',
      roomReconstruction: {
        version: 1,
        source: 'mesh',
        poseSource: 'capture',
        epoch: 0,
        triangles: positions.length / 9,
        scale: 'metric',
        ...(fusion ? { fusedDepth: { frames: 2, triangles: 12 } } : {}),
        ...metadata,
      },
    })
  return Uint8Array.from(await new NodeIO().setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)).buffer
}
