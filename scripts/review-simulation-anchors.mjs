// Manual review of the original EXR in the 960 × 720 level camera. No prediction inputs.
// Keep the same observation, silhouette and Thing. Only its representative ray is corrected.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { castSceneRay } from '../src/spatial/scene-raycast.ts'
import { decodeGrid } from '../src/simulation/geometry.ts'
import { enuToGeodetic, enuFromScene } from '../src/world/enu.ts'

export function reviewAnchors(catalog, folder) {
  const env = catalog.find(e => e.name === 'suburban_garden_4k')
  assert.equal(env.exrSha256, 'fe13dafff24598869e908a9e4fc73b5b8f2cf973767774be76a108e5a8f2171c')
  assert.equal(env.yaw, 90)
  const house = env.objects.find(o => o.objectId === '3510d27e-4302-435c-a0e2-6c56f3ec86b4')
  assert.equal(house.label, 'house')
  assert.deepEqual(house.pixel, [315, 323])
  const feature = env.projection.features.find(f => f.id === house.id)
  assert.equal(feature.properties.name, house.label)
  const bytes = readFileSync(join(folder, env.name + '.bin'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), env.gridSha256)
  const grid = decodeGrid(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))

  // Approximate corners of the unobstructed roof plane, clockwise from the ridge.
  const corners = [[296,232], [470,240], [590,330], [444,334]]
  const pixel = [0, 1].map(k => Math.round(corners.reduce((s, p) => s + p[k], 0) / corners.length))
  const dir = [480, 359.5 - pixel[1], pixel[0] - 479.5] // +90° yaw, +X forward
  const ray = dir.map(v => v / Math.hypot(...dir))
  const [x, y, z] = ray
  const hit = castSceneRay({ meshes: [{ id: env.name }], planes: [], volumes: [] },
    { x: 0, y: 0, z: 0 }, { x, y, z }, () => grid, { near: .5, far: 80 })
  assert.ok(hit && hit.distance > 5, 'Roof must land on the intact depth mesh')
  const { lat, lon, altitude } = env.origin
  const geo = enuToGeodetic({ lat, lng: lon, altitudeM: altitude }, enuFromScene(hit.point))
  house.anchorReview = { from: house.pixel, reason: 'Tree occludes house', surface: 'roof', corners }
  Object.assign(house, { pixel, ray, rangeM: hit.distance, position: [hit.point.x, hit.point.y, hit.point.z] })
  feature.geometry.coordinates = [geo.lng, geo.lat, geo.altitudeM]
  env.projection.version = createHash('sha256').update(JSON.stringify(env.projection)).digest('hex').slice(0, 32)
}
