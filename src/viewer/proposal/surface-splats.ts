// Mesh-constrained surface Gaussians. One anisotropic disk per sampled
// triangle. The three corners lie at 120° intervals on the unit ellipse.
// Use the SAME basis for image coordinates, so edits never leave a ghost.
import * as T from 'three'
import type { Part } from './model.ts'

export function sampleFaces(part: Part, offset: number, count: number, budget: number) {
  const faces = part.vertices.length / 9
  if (![faces, offset, count, budget].every(Number.isSafeInteger) || part.uv.length !== faces * 6 ||
      offset < 0 || count < 0 || budget < 1 || count > 4096 || offset + count > Math.min(budget, faces))
    throw new Error('Invalid face range')
  const xyz = new Float32Array(count * 9)
  const uv = new Float32Array(count * 6)
  let size = 0
  for (let n = offset; n < offset + count; n++) {
    const face = Math.floor((n + 0.5) * faces / Math.min(budget, faces))
    const p = face * 9
    const v = part.vertices
    const x = v[p + 3] - v[p], y = v[p + 4] - v[p + 1], z = v[p + 5] - v[p + 2]
    const i = v[p + 6] - v[p], j = v[p + 7] - v[p + 1], k = v[p + 8] - v[p + 2]
    const area = Math.hypot(y * k - z * j, z * i - x * k, x * j - y * i)
    // Avoid degenerate or needle-like triangles at depth discontinuities.
    if (!(area > Math.max(x*x+y*y+z*z, i*i+j*j+k*k) * 0.006)) continue
    xyz.set(v.subarray(p, p + 9), size * 9)
    uv.set(part.uv.subarray(face * 6, face * 6 + 6), size * 6)
    size++
  }
  return { xyz, uv, size }
}

export function splatLimits(narrow: boolean, immersive: boolean) {
  return immersive ? 42000 : narrow ? 54000 : 144000
}

const vertexShader = `
attribute vec2 texA, texB, texC;
varying vec2 a, b, c;
varying vec3 weights;
varying float light;
void main(){
  // Non-indexed triangles are drawn in one call, with no per-face instances.
  int corner = gl_VertexID % 3;
  weights = vec3(-0.075);
  if (corner == 0) weights.x = 1.15;
  else if (corner == 1) weights.y = 1.15;
  else weights.z = 1.15;
  a = texA; b = texB; c = texC;
  vec3 n = normalize(normalMatrix * normal);
  vec3 lamp = normalize(mat3(viewMatrix) * vec3(-0.4,0.75,0.52));
  light = abs(dot(n, lamp));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
}`

const fragmentShader = `
uniform sampler2D atlas;
uniform float relight;
uniform vec3 tint;
varying vec2 a, b, c;
varying vec3 weights;
varying float light;
void main(){
  float d = 1.5 * dot(weights,weights) - 0.5;
  float margin = min(weights.x, min(weights.y, weights.z));
  vec3 t = max(weights,vec3(0.));
  t /= dot(t,vec3(1.));
  vec2 photo = a*t.x + b*t.y + c*t.z;
  vec3 col = texture2D(atlas,photo).rgb * tint;
  if(d>1. || margin < -0.075) discard;
  float alpha = exp(-1.65*d) * smoothstep(-0.075, 0., margin);
  gl_FragColor = vec4(col * mix(1.,0.57+0.9*light,relight),alpha);
  #include <colorspace_fragment>
}`

/** Clip the Gaussian to a triangle with a small feather. The three original
 * corners map to the unit ellipse. Their UVs stay distinct, even at atlas
 * seams. One contiguous draw per batch also works on software WebGL. */
export function surfaceGeometry(batch: ReturnType<typeof sampleFaces>) {
  const g = new T.BufferGeometry()
  const positions = new Float32Array(batch.size * 9)
  const texels = new Float32Array(batch.size * 18)
  for (let i = 0; i < batch.size; i++) {
    const p = i * 9
    for (let axis = 0; axis < 3; axis++) {
      const x = p + axis
      const offset = .075 * (batch.xyz[x] + batch.xyz[x+3] + batch.xyz[x+6])
      for (let k = x; k <= x+6; k += 3) positions[k] = 1.225 * batch.xyz[k] - offset
    }
    for (let j = 0; j < 6; j++) {
      const k = i * 18 + j
      texels[k] = texels[k+6] = texels[k+12] = batch.uv[i * 6 + j]
    }
  }
  g.setAttribute('position', new T.BufferAttribute(positions, 3))
  g.computeVertexNormals()
  const coords = new T.InterleavedBuffer(texels, 6)
  for (const [i, suffix] of ['A','B','C'].entries()) {
    g.setAttribute('tex'+suffix, new T.InterleavedBufferAttribute(coords, 2, 2*i))
  }
  g.computeBoundingSphere()
  return g
}

export type SurfaceSource = { parts: Part[], meshes: T.Mesh<T.BufferGeometry,T.MeshBasicMaterial>[], texture: T.Texture }
export type Appearance = 'mesh' | 'hybrid' | 'light'

/** Only active sections get detail buffers. Parent each tile to its editable
 * mesh, keep hit-testing on the original surface, and cancel pending work on
 * switches or sign-out. No copies or changes to the original atlas. */
export function surfaceStream(sources: SurfaceSource[], draw: () => void, status: (n: number) => void) {
  let appearance: Appearance = 'mesh'
  let active: number[] = []
  let immersive = false
  let closed = false
  let scheduled = 0
  let settle = 0
  const tiles: T.Mesh<T.BufferGeometry,T.ShaderMaterial>[] = []
  const materials = new Set<T.ShaderMaterial>()
  function clear() {
    clearTimeout(settle)
    settle = 0
    cancelAnimationFrame(scheduled)
    for (const tile of tiles) { tile.removeFromParent(); tile.geometry.dispose() }
    for (const m of materials) m.dispose()
    materials.clear()
    tiles.length = 0
  }
  function start() {
    clear()
    status(0)
    if (closed || appearance === 'mesh' || !active.length) return
    const limit = splatLimits(matchMedia('(max-width: 780px), (pointer: coarse)').matches, immersive)
    const queue = active.flatMap(index => {
      const { meshes, parts, texture } = sources[index]
      const total = parts.reduce((s,p) => s + p.vertices.length/9, 0)
      return parts.map((part,i) => {
        const faces = part.vertices.length/9
        const budget = Math.min(faces, Math.floor(limit / active.length * faces / total))
        return { part, mesh: meshes[i], texture, budget, offset: 0 }
      }).filter(t => t.budget > 0).sort((a,b) => b.budget-a.budget)
    })
    let count = 0
    const advance = () => {
      if (closed) return
      let remaining = 4096
      while (remaining > 0 && queue.length) {
        const task = queue.shift()!
        const { mesh, texture, part, offset, budget } = task
        const length = Math.min(remaining, budget-offset)
        const batch = sampleFaces(part, offset, length, budget)
        task.offset += length
        remaining -= length
        if (task.offset < budget) queue.push(task)
        if (!batch.size) continue
        const m = new T.ShaderMaterial({
          vertexShader, fragmentShader, side:T.DoubleSide, transparent:true,
          depthWrite:false, polygonOffset:true, polygonOffsetFactor:-0.2, polygonOffsetUnits:-1,
          uniforms:{ atlas:{value:texture}, tint:{value:mesh.material.color}, relight:{value:appearance==='light'?1:0} },
        })
        m.forceSinglePass = true
        materials.add(m)
        const tile = new T.Mesh(surfaceGeometry(batch), m)
        mesh.geometry.computeBoundingBox()
        tile.geometry.boundingBox = mesh.geometry.boundingBox!.clone()
        tile.onBeforeRender = () => { m.uniforms.tint.value = mesh.material.color }
        tile.raycast = () => {}
        tile.visible = !settle
        mesh.add(tile)
        tiles.push(tile)
        count += batch.size
      }
      status(count)
      if (!settle) draw()
      if (queue.length) scheduled = requestAnimationFrame(advance)
    }
    scheduled = requestAnimationFrame(advance)
  }
  return {
    set(choice: Appearance, indices: number[], xr: boolean) {
      if (closed || (choice===appearance && xr===immersive && active.join(',')===indices.join(','))) return
      appearance = choice
      active = [...indices]
      immersive = xr
      start()
      draw()
    },
    // Moving the divider, furniture or camera can outrun a software GPU.
    // Keep transforms and buffers, then restore the detail without rebuilding.
    interact() {
      if (closed || immersive || appearance === 'mesh') return
      if (!settle) for (const tile of tiles) tile.visible = false
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        settle = 0
        if (closed) return
        for (const tile of tiles) tile.visible = true
        draw()
      }, 160)
    },
    dispose() { closed = true; clear() },
  }
}
