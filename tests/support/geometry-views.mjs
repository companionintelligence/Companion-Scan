import { Matrix4, Vector3 } from 'three'

// Only this walk's camera positions inform the return pass. Do not inspect
// the source mesh, reference depth, or the poses of either scoring ring.
export function captureViews(cameras, offset, mode) {
  const at = sample => cameras[6 + sample + offset * 3]
  const views = Array.from({ length: 18 }, (_, i) => at(10 * i))
  if (offset === 2 || !mode) return views
  const ceilingStep = mode === '--ceiling-step'
  if (mode !== '--tilt' && mode !== '--return' && !ceilingStep) throw Error('Expected --tilt, --return or --ceiling-step')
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
    for (const pitch of [-1.05, ceilingStep ? 1.18 : 1.05]) {
      for (const sample of [0, 60, 120]) {
        // In the optional simulation, move only the three ceiling cameras.
        // Render new RGB and depth here. Never relabel an existing image's pose.
        const origin = at(sample)
        const camera = ceilingStep && pitch > 0
          ? { ...origin, position: new Vector3(...origin.position).lerp(centre, .5).toArray() }
          : origin
        const [x, , z] = camera.position
        look(camera, Math.atan2(x - centre.x, z - centre.z), pitch)
      }
    }
  }
  return views
}
