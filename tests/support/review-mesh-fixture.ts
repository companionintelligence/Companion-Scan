import { Document, NodeIO } from '@gltf-transform/core'

/** Small synthetic asset to exercise only the review UI and GLB transport. */
export async function reviewMeshFixture(input: {objectId: string, scanId: string, observed?: boolean} | 'fused') {
  const doc = new Document()
  const shape = (mode: 0 | 4) => {
    const position = doc.createAccessor().setBuffer(doc.getRoot().listBuffers()[0]).setType('VEC3')
      .setArray(Float32Array.from([-.5,0,.2, .25,.65,0, .45,0,-.1]))
    return doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive()
      .setAttribute('POSITION',position).setMode(mode)))
  }
  doc.createBuffer()
  const main = doc.createScene()
  doc.getRoot().setDefaultScene(main)
  if(input === 'fused') {
    main.addChild(shape(0))
    doc.createScene('Derived').setExtras({derived:'open3d-tsdf-v1'}).addChild(shape(4))
  } else {
    main.setExtras({ companionScan: {
      objectId: input.objectId, scanId: input.scanId, schemaVersion: 1, label: 'Cup',
      engine: input.observed ? 'observed' : 'sam-3d-objects',
      basis: input.observed ? 'visible-depth' : 'generated',
      ...(input.observed ? {} : { placement: { accepted: true, views: 2, facingUncertain: true, sizeM: [.08, .11, .08] } }),
      supportingViews: 2, depthCoverage: .93, observation: { keyframe: 'kf-00001.jpg' },
    } }).addChild(shape(4))
  }
  return Buffer.from(await new NodeIO().writeBinary(doc))
}
