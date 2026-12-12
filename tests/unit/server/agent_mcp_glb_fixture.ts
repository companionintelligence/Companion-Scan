/**
 * A made-up scan GLB as src/export/gltf.ts writes one, holding what no file the agent server gives may: where it was
 * taken, a value, a description, a photo crop, a texture, the walk's path and a person.
 */
import { Document, NodeIO } from '@gltf-transform/core'

/** Strings of the fixture that may appear in no agent file. */
export const FIXTURE_SECRETS = ['1 Fixture Street', '37.7749', '122.4194', 'a worn reading chair', 'FIXTURE-CROP', 'data:image/jpeg', 'Home walk', 'camera']

/** A 1 x 1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

export async function scanGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const vec3 = (values: number[]) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(values)).setBuffer(buffer)
  const texture = doc.createTexture('FIXTURE-CROP').setMimeType('image/png').setImage(new Uint8Array(PNG))
  const material = doc.createMaterial('camera frame').setBaseColorTexture(texture)
  const triangle = (dx: number) => doc.createPrimitive()
    .setAttribute('POSITION', vec3([dx, 0, 0, dx + 1, 0, 0, dx, 1, 0]))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer))
    .setMaterial(material)
  const lines = () => doc.createPrimitive().setMode(1).setAttribute('POSITION', vec3([0, 0, 0, 1, 1, 1]))

  const scene = doc.createScene('room-scan').setExtras({
    generator: 'ci-spatial', scanName: 'Home walk', geoLat: 37.7749, geoLng: -122.4194, geoAccuracy: 5, geoAltitudeM: 12, geoBearing: 90,
    geoAddress: '1 Fixture Street', geoDisplayAddress: '1 Fixture Street, Nowhere', geoFixedAt: '2026-11-10T18:00:00.000Z', floorY: 0,
  })
  doc.getRoot().setDefaultScene(scene)
  const floor = doc.createNode('Floor_Ground').setExtras({ type: 'floor' })
  const room = doc.createNode('Room_Unknown').setExtras({ type: 'room', scanName: 'Home walk' })
  scene.addChild(floor.addChild(room))

  const cloud = doc.createPrimitive().setMode(0).setAttribute('POSITION', vec3([0, 0, 0, 2, 0, 0, 0, 0, 2]))
    .setAttribute('COLOR_0', vec3([1, 0, 0, 0, 1, 0, 0, 0, 1]))
  room.addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(cloud)).setExtras({ type: 'slam_feature_points', count: 3 }))
  const path = doc.createPrimitive().setMode(3).setAttribute('POSITION', vec3([0, 1.5, 0, 1, 1.5, 0, 2, 1.5, 1]))
  room.addChild(doc.createNode('camera-path').setMesh(doc.createMesh().addPrimitive(path)).setExtras({ type: 'camera_trajectory', poseCount: 3 }))

  const detections = doc.createNode('detections').setExtras({ type: 'detections' })
  room.addChild(detections)
  const box = (name: string, dx: number, extras: Record<string, unknown>) => {
    const node = doc.createNode(name).setTranslation([dx, 0, 0]).setMesh(doc.createMesh(name).addPrimitive(triangle(0)))
      .setExtras({ objectId: name, objectType: 'detection', dimensionsEstimated: true, placeholder: true, ...extras })
    node.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(lines())))
    detections.addChild(node)
  }
  box('chair_001', 1, {
    label: 'chair', aiLabel: 'chair', description: 'a worn reading chair', thumbnailUrl: 'FIXTURE-CROP.jpg', thumbnailDataUrl: 'data:image/jpeg;base64,AAAA',
    facts: { estimatedValue: 450, currency: 'USD', brand: 'Fixture' }, factSources: { estimatedValue: 'vision' },
  })
  box('person_002', 3, { label: 'person', aiLabel: 'person' })
  box('lamp_003', 5, { label: 'lamp', dimensionsEstimated: false, placeholder: false })
  return new NodeIO().writeBinary(doc)
}

/** The JSON chunk of a GLB: everything in it but the numbers and pictures of its buffer. */
export function glbJson(glb: Uint8Array): Record<string, unknown> & { nodes?: Array<{ name?: string; extras?: Record<string, unknown>; mesh?: number }> } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  const length = view.getUint32(12, true)
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)))
}
