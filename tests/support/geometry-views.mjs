import { Matrix4, Vector3 } from 'three'

// Only this walk's camera positions inform the return pass. Do not inspect
// the source mesh, reference depth, or the poses of either scoring ring.
export function captureViews(cameras, offset, mode) {
  const at = sample => cameras[6 + sample + offset * 3]
  const views = Array.from({ length: 18 }, (_, i) => at(10 * i))
  if (offset === 2 || !mode) return views
  // Preserve the second and held-out paths exactly. Only the capture path moves.
  const floorStep = mode === '--floor-step' && offset === 0
  const ceilingStep = mode === '--ceiling-step' || mode === '--floor-step' || mode === '--return-support'
  if (mode !== '--tilt' && mode !== '--return' && !ceilingStep) throw Error('Expected --tilt, --return, --ceiling-step, --floor-step or --return-support')
  function look(camera, turn, pitch) {
    const m = new Matrix4().makeRotationY(turn)
      .multiply(new Matrix4().makeRotationX(pitch))
      .setPosition(new Vector3(...camera.position)).transpose().elements
    views.push({ ...camera, transform: [0, 4, 8, 12].map(i => m.slice(i, i + 4)) })
  }
  // Keep the original 12 downward and 12 upward views unchanged.
  for (const pitch of [-.95, .95]) {
    for (let sample = 0; sample < 180; sample += 15) {
      look(at(sample), -2 * Math.PI * (sample + offset * 3) / 180, pitch)
    }
  }
  if (mode === '--return' || ceilingStep) {
    const centre = new Vector3()
    for (const camera of views.slice(0, 18)) centre.add(new Vector3(...camera.position))
    centre.divideScalar(18)
    // Looking out from the ring misses what's underfoot and overhead. Aim
    // back across it at three points, within the 48-frame fusion budget.
    for (const pitch of [floorStep ? -1.34 : -1.05, ceilingStep ? 1.18 : 1.05]) {
      for (const sample of [0, 60, 120]) {
        // For a return look, shift inward and rotate down to see the floor between
        // the outward-facing views. Each pose stays off-centre and oblique.
        // Render new RGB and depth here. Never relabel an existing image's pose.
        const origin = at(sample)
        const step = pitch > 0 ? (ceilingStep ? .5 : 0) : (floorStep ? .7 : 0)
        const camera = step
          ? { ...origin, position: new Vector3(...origin.position).lerp(centre, step).toArray() }
          : origin
        const [x, , z] = camera.position
        look(camera, Math.atan2(x - centre.x, z - centre.z), pitch)
      }
    }
  }
  return views
}
