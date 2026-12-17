/**
 * The 3D dots coloured by height (Show > Colour): deep teal at the floor to sage at the ceiling, over the scene's own heights,
 * so a wall reads as one sweep in a scan whose photos gave it patchy colours. A scan's own colours are kept beside it.
 */
import * as THREE from 'three'

/** The floor's colour and, this far up and over, the top's. */
const LOW = new THREE.Color(0x12636a)
const HIGH = new THREE.Color(0xc5e8dc)

type Kept = { own: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null; vertexColors: boolean }

/** Colours a cloud by how high each dot is in the scene, between `low` and `high`, or gives it its own colours back with null. */
export function colourByHeight(cloud: THREE.Points, range: { low: number; high: number } | null): void {
  const { geometry } = cloud
  const material = [cloud.material].flat()[0] as THREE.PointsMaterial
  const kept = cloud.userData['ownColour'] as Kept | undefined
  if (range === null) {
    if (!kept) return
    if (kept.own) geometry.setAttribute('color', kept.own)
    else geometry.deleteAttribute('color')
    material.vertexColors = kept.vertexColors
    material.needsUpdate = true
    delete cloud.userData['ownColour']
    return
  }
  const position = geometry.getAttribute('position')
  if (!position) return
  if (!kept) cloud.userData['ownColour'] = { own: geometry.getAttribute('color') ?? null, vertexColors: material.vertexColors } satisfies Kept
  cloud.updateWorldMatrix(true, false)
  const point = new THREE.Vector3()
  const colour = new THREE.Color()
  const colours = new Float32Array(position.count * 3)
  const tall = Math.max(range.high - range.low, 0.01)
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i).applyMatrix4(cloud.matrixWorld)
    colour.lerpColors(LOW, HIGH, Math.min(1, Math.max(0, (point.y - range.low) / tall))).toArray(colours, i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3))
  material.vertexColors = true
  material.needsUpdate = true
}
