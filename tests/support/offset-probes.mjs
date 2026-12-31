// Evaluation only. Probe poses depend only on the original 18-view camera ring.
// Optional tilted or return exposures can disqualify a coincident probe.
import assert from 'node:assert/strict'
import { Matrix4, Vector3 } from 'three'

function pair(probes, label, origin, centre, tilt, yaw = 0) {
  const turn = Math.atan2(origin.x - centre.x, origin.z - centre.z) + yaw
  for (const [name, sign] of [['down', -1], ['up', 1]]) {
    const rotation = new Matrix4().makeRotationY(turn)
      .multiply(new Matrix4().makeRotationX(sign * tilt))
    probes.push([name + '-' + label, origin, rotation])
  }
}

export function offsetProbes(rows, centre) {
  const probes = []
  for (const i of [1, 5, 10, 14]) {
    const origin = new Vector3().copy(rows[i].pose.position).lerp(centre, .5)
    pair(probes, i, origin, centre, 5 * Math.PI / 12)
  }
  return probes
}

function positionsOf(rows) {
  assert(rows.length >= 18, 'Expected the original camera ring')
  return rows.map(row => {
    const { x, y, z } = row.pose.position
    assert([x, y, z].every(Number.isFinite), 'Invalid capture position')
    return new Vector3(x, y, z)
  })
}

// Four interior positions at a shallower pitch than the standard probes.
export function extraProbes(rows, centre) {
  const positions = positionsOf(rows)
  const used = [centre, ...positions, ...offsetProbes(rows, centre).map(([, origin]) => origin)]
  const probes = []
  for (const i of [2, 6, 11, 15]) {
    const midpoint = positions[i].clone().lerp(positions[i + 1], .5)
    const origin = centre.clone().lerp(midpoint, .65)
    assert(used.every(p => origin.distanceTo(p) > .001), 'Extra probe coincides with a camera or another probe')
    used.push(origin)
    pair(probes, i + '-' + (i + 1), origin, centre, 65 * Math.PI / 180, 7 * Math.PI / 180)
  }
  return probes
}

// One downward view in every sector, including the seam back to camera 0.
// Fix all poses before comparing either model. A collision invalidates the run.
export function tiltedFloorProbes(rows, centre) {
  const positions = positionsOf(rows)
  const other = [...offsetProbes(rows, centre), ...extraProbes(rows, centre)]
  const used = [centre, ...positions, ...other.map(([, origin]) => origin)]
  const probes = []
  for (let i = 0; i < 18; i++) {
    const between = positions[i].clone().lerp(positions[(i + 1) % 18], .56)
    const origin = centre.clone().lerp(between, .65)
    assert(used.every(p => origin.distanceTo(p) > .001), 'Tilted probe coincides with another view')
    used.push(origin)
    const yaw = Math.atan2(origin.x - centre.x, origin.z - centre.z) + 3 * Math.PI / 180
    const rotation = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(-77 * Math.PI / 180))
    probes.push(['down-tilted-' + i, origin, rotation])
  }
  return probes
}
