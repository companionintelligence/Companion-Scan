// Evaluation only. Pose the probes between the centre and the original
// camera ring, never using any of the optional tilted or return exposures.
import { Matrix4, Vector3 } from 'three'

export function offsetProbes(rows, centre) {
  const probes = []
  for (const i of [1, 5, 10, 14]) {
    const { x, y, z } = rows[i].pose.position
    const origin = new Vector3(x, y, z).lerp(centre, .5)
    const turn = Math.atan2(origin.x - centre.x, origin.z - centre.z)
    for (const [name, sign] of [['down', -1], ['up', 1]]) {
      const rotation = new Matrix4().makeRotationY(turn)
        .multiply(new Matrix4().makeRotationX(sign * 5 * Math.PI / 12))
      probes.push([name + '-' + i, origin, rotation])
    }
  }
  return probes
}
