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

// Use four other parts of the ring, farther from centre and with shallower
// pitch. Reject collisions rather than choosing new angles based on the scan.
export function extraProbes(rows, centre) {
  assert(rows.length >= 18, 'Expected the original camera ring')
  const positions = rows.map(row => {
    const { x, y, z } = row.pose.position
    assert([x, y, z].every(Number.isFinite), 'Invalid capture position')
    return new Vector3(x, y, z)
  })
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
