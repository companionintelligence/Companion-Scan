import * as THREE from 'three'
import type { DirectionalScenery } from './trained-report.ts'

/** Paint observed distant colors before the transparent splats. This one
 * screen triangle has no depth, scale, position or interaction surface. */
export function trainedScenery(data: DirectionalScenery, worldFromPreview: THREE.Matrix4) {
  const { width, height, fx, fy, cx, cy, axes, rgba } = data
  // The report stores world-from-atlas in row order. Loading those rows
  // as Three's columns gives the inverse rotation, atlas-from-world.
  const atlasFromPreview = new THREE.Matrix3().fromArray(axes.flat())
    .multiply(new THREE.Matrix3().setFromMatrix4(worldFromPreview))
  const texture = new THREE.DataTexture(rgba, width, height)
  // Unconverted RGB matches Spark's screen output. Transparent pixels are
  // validated black, so linear filtering already weights color by coverage.
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const material = new THREE.ShaderMaterial({
    depthWrite: false, depthTest: false, toneMapped: false,
    uniforms: {
      atlasFromPreview: { value: atlasFromPreview },
      atlas: { value: texture },
      intrinsics: { value: new THREE.Vector4(fx, -fy, cx, cy) },
      size: { value: new THREE.Vector2(width, height) },
    },
    vertexShader: `
      uniform mat3 atlasFromPreview;
      varying vec3 direction;
      void main() {
        // Three supplies the actual asymmetric projection and view per eye.
        // Right-multiply the ray by the view rotation to undo rotation only.
        vec4 ray = inverse(projectionMatrix) * vec4(position.xy, -1.0, 1.0);
        direction = atlasFromPreview * (ray.xyz * mat3(viewMatrix));
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D atlas;
      uniform vec4 intrinsics;
      uniform vec2 size;
      varying vec3 direction;
      void main() {
        if (direction.z >= 0.0) discard;
        vec2 pixel = intrinsics.zw + intrinsics.xy * direction.xy / -direction.z;
        if (any(lessThan(pixel, vec2(0.0))) || any(greaterThanEqual(pixel, size))) discard;
        gl_FragColor = vec4(texture2D(atlas, pixel / size).rgb, 1.0);
      }`,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  return {
    mesh,
    dispose() {
      geometry.dispose()
      material.dispose()
      texture.dispose()
    },
  }
}
