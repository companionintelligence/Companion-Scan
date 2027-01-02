// Compare two completed recognition replays with the same detector output.
// Memory can mint different thing IDs for different imports. Follow the feed
// mapping within each replay, then compare both by stable scan object ID.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [before, after] = process.argv.slice(2)
assert(before && after && before !== after, 'Pass original and repaired replay directories')
const read = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'))
const catalog = read('public/simulation/environments.json')
  .map((s) => s.name)
  .sort()
assert.equal(catalog.length, 15)
function indexed(rows, key) {
  const map = new Map(rows.map((row) => [row[key], row]))
  assert.ok([...map.keys()].every((id) => typeof id === 'string' && id.length > 0))
  assert.equal(map.size, rows.length, 'Duplicate ' + key)
  return map
}
function inspect(root) {
  const scores = read(root, 'results.json')
  assert.equal(scores.stage, 'Compass')
  const scenes = indexed(scores.scenes, 'name')
  const markers = read(root, 'markers.json')
  assert.deepEqual([...scenes.keys()].sort(), catalog)
  assert.deepEqual(Object.keys(markers).sort(), catalog)
  const results = new Map()
  let total = 0,
    tags = 0,
    maxDriftM = 0
  for (const name of catalog) {
    const scene = scenes.get(name)
    const feed = read(root, 'feeds', name + '.json')
    const bytes = readFileSync(join(root, 'exports', name, 'scan.glb'))
    const glb = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
    assert.equal(glb.scenes[glb.scene].extras.simulation.environment, name)
    const nodes = glb.nodes.filter((node) => node.extras?.objectId)
    const objects = indexed(markers[name], 'objectId')
    assert.equal(indexed(markers[name], 'id').size, nodes.length)
    assert.equal(scene.tags, nodes.length)
    assert.deepEqual([...objects.keys()].sort(), Object.keys(feed.thingIds).sort())
    const observed = new Map()
    for (const node of nodes) {
      const { objectId, label } = node.extras
      const marker = objects.get(objectId)
      assert.ok(marker && !observed.has(objectId), name + ' missing or repeated ' + objectId)
      assert.equal(marker.id, feed.thingIds[objectId])
      assert.equal(marker.label, label)
      const xyz = node.matrix.slice(12, 15)
      assert.equal(xyz.length, 3)
      assert.equal(marker.position.length, 3)
      const distance = Math.hypot(...xyz.map((n, i) => n - marker.position[i]))
      assert.ok(distance < 1e-5, name + ' round trip drift ' + objectId)
      maxDriftM = Math.max(maxDriftM, distance)
      observed.set(objectId, { label, xyz, position: marker.position })
    }
    const matches = indexed(scene.matches, 'reference')
    assert.equal(matches.size, scene.total)
    assert.equal(indexed(scene.matches, 'objectId').size, scene.total)
    assert.equal(scene.placed, scene.total)
    for (const [reference, { thingId, ...match }] of matches) {
      assert.ok(objects.has(match.objectId) && objects.get(match.objectId).id === thingId)
      assert.ok(
        Number.isFinite(match.iou) &&
          match.iou >= 0.5 &&
          Number.isFinite(match.errorM) &&
          match.errorM >= 0 &&
          match.errorM <= 0.25,
        name + ' ' + reference,
      )
      matches.set(reference, match)
    }
    results.set(name, { observed, matches })
    total += matches.size
    tags += observed.size
  }
  assert.equal(total, 55)
  assert.equal(tags, scores.totals.tags)
  console.log(
    root,
    catalog.length,
    'environments,',
    tags,
    'tags,',
    total,
    'references, maximum drift',
    maxDriftM,
    'm',
  )
  return results
}
assert.deepEqual(inspect(after), inspect(before))
console.log('All source object IDs, labels, GLB and Compass positions and reference matches are unchanged.')
