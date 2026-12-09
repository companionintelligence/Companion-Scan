/**
 * The camera picture a WebXR session gives a page that was granted `camera-access` (WebXR Raw Camera Access,
 * https://immersive-web.github.io/raw-camera-access/): the image the runtime tracks against, aligned with the view, so
 * the view's pose is the picture's pose and its intrinsics follow from the view's projection matrix. The companion
 * getUserMedia stream (./webxr.ts) is none of those things.
 *
 * The browser hands it over as a texture that lives for one XR frame, so it is read inside that frame: drawn into a
 * render target of its own size and read back, with the frame's own target put back after.
 *
 * Row order: the picture is read as GL textures are drawn, bottom row first, and turned over. That is the order the spec's
 * "aligned with the view" implies and the one three.js assumes. It gave an upright picture on Android Chrome 158, on a
 * tablet in landscape; no phone, and portrait, are unchecked (DEVICE_TESTING.md).
 */
import * as THREE from 'three'

/** RGBA rows turned upside down: GL reads the bottom row first, and a captured frame starts at the top. */
export function flipRows(rows: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const stride = width * 4
  const out = new Uint8ClampedArray(stride * height)
  for (let y = 0; y < height; y++) {
    out.set(rows.subarray(y * stride, (y + 1) * stride), (height - 1 - y) * stride)
  }
  return out
}

export class CameraImageReader {
  private readonly renderer: THREE.WebGLRenderer
  private readonly source = new THREE.ExternalTexture()
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly geometry = new THREE.PlaneGeometry(2, 2)
  private readonly material: THREE.ShaderMaterial
  private target: THREE.WebGLRenderTarget | null = null
  private rows = new Uint8Array(0)

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer
    // A copy and nothing else: no colour conversion, no blending, no depth.
    this.material = new THREE.ShaderMaterial({
      uniforms: { picture: { value: this.source } },
      vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D picture; varying vec2 at; void main() { gl_FragColor = vec4(texture2D(picture, at).rgb, 1.0); }',
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    })
    const quad = new THREE.Mesh(this.geometry, this.material)
    quad.frustumCulled = false
    this.scene.add(quad)
  }

  /** The texture's RGBA bytes, `width * height` of them, top row first. The array is the caller's to keep. */
  read(texture: WebGLTexture, width: number, height: number): Uint8ClampedArray {
    const renderer = this.renderer
    if (!this.target || this.target.width !== width || this.target.height !== height) {
      this.target?.dispose()
      this.target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false })
      this.rows = new Uint8Array(width * height * 4)
    }
    this.source.sourceTexture = texture
    const previous = renderer.getRenderTarget()
    // Off while this draws: a presenting XR renderer swaps in its own eye camera for every render.
    const presenting = renderer.xr.enabled
    renderer.xr.enabled = false
    try {
      renderer.setRenderTarget(this.target)
      renderer.render(this.scene, this.camera)
      renderer.readRenderTargetPixels(this.target, 0, 0, width, height, this.rows)
    } finally {
      renderer.setRenderTarget(previous)
      renderer.xr.enabled = presenting
      this.source.sourceTexture = null
    }
    return flipRows(this.rows, width, height)
  }

  dispose(): void {
    this.target?.dispose()
    this.target = null
    this.rows = new Uint8Array(0)
    this.geometry.dispose()
    this.material.dispose()
  }
}
