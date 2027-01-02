import * as THREE from 'three'
import {
  framePinhole,
  framePosed,
  projectToFrame,
  type ProjectableFrame,
} from '../shared/frame-projection.ts'
import type { FrameObservation } from '../world/types.ts'
import type { PhotoCamera, PhotoView } from './photo-review-types.ts'

export type ReviewFrame = ProjectableFrame & { frameId: string }
export interface ReviewObject {
  id: string
  label: string
  node: THREE.Object3D
}

function encode(data: Uint8Array | Uint8ClampedArray) {
  const chunks: string[] = []
  for (let i = 0; i < data.length; i += 16384)
    chunks.push(String.fromCharCode(...data.subarray(i, i + 16384)))
  return btoa(chunks.join(''))
}

// Keep the actual buffers in the viewer. Only the temporary materials and the new context belong here.
export type CaptureMaterial = (mesh: THREE.Mesh) => THREE.Material | THREE.Material[]
function reviewScene(root: THREE.Object3D, candidates: Iterable<THREE.Object3D>, material: CaptureMaterial) {
  root.updateWorldMatrix(true, true)
  const inv = root.matrixWorld.clone().invert()
  const scene = new THREE.Scene()
  const owned: THREE.Material[] = []
  let estimated = false
  for (const node of candidates) {
    if (!(node instanceof THREE.Mesh)) continue
    let skip = false
    for (let p: THREE.Object3D | null = node; p && p !== root; p = p.parent) {
      // The editor assigns object IDs to the structural nodes as well as tags.
      if (p.userData['simulated'] || p.userData['scaleKind'] === 'estimated-metric') estimated = true
      if (p.userData['label'] || p.userData['objectType'] === 'detection') skip = true
    }
    if (skip) continue
    const original = material(node)
    const materials = (Array.isArray(original) ? original : [original]) as (THREE.Material & {
      map?: THREE.Texture | null
    })[]
    const colors = !!node.geometry.getAttribute('color')
    if (!colors && !materials.some((m) => m.map)) continue
    const copies = materials.map(
      (m) =>
        new THREE.MeshBasicMaterial({
          side: THREE.DoubleSide,
          map: m.map ?? null,
          vertexColors: colors,
          alphaTest: 0.5,
          visible: Boolean(m.map || colors),
          toneMapped: false,
        }),
    )
    owned.push(...copies)
    const mesh = new THREE.Mesh(node.geometry, Array.isArray(original) ? copies : copies[0])
    mesh.matrixAutoUpdate = false
    mesh.matrix.multiplyMatrices(inv, node.matrixWorld)
    scene.add(mesh)
  }
  if (!owned.length)
    throw new Error('This scan needs a textured or vertex-coloured mesh. Build the mesh first.')
  return { scene, owned, estimated }
}

function targetsFor(frame: ReviewFrame, root: THREE.Object3D, objects: ReviewObject[]) {
  const { width, height, fx, fy } = framePinhole(frame)!
  const inv = root.matrixWorld.clone().invert()
  const used = new Set<string>()
  return objects
    .flatMap(({ id, label, node }) => {
      if (
        !id ||
        !label ||
        used.has(id) ||
        id.length > 160 ||
        label.length > 160 ||
        /[\x00-\x1f]/.test(id + label)
      )
        return []
      const point = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).applyMatrix4(inv)
      const hit = projectToFrame(frame, point, { farM: 65 })
      if (!hit) return []
      used.add(id)
      // A small neighbourhood of a projected tag, not a claim about its silhouette.
      const x = hit.u / width,
        y = hit.v / height
      const rx = THREE.MathUtils.clamp((0.16 * fx) / (width * hit.depthM), 0.035, 0.095)
      const ry = THREE.MathUtils.clamp((0.16 * fy) / (height * hit.depthM), 0.035, 0.12)
      return [
        {
          id,
          label,
          depthM: hit.depthM,
          box: [Math.max(0, x - rx), Math.max(0, y - ry), Math.min(1, x + rx), Math.min(1, y + ry)],
        },
      ]
    })
    .sort((a, b) => a.depthM - b.depthM)
    .slice(0, 128)
}

// Pack positive optical depth in millimetres. No tone mapping, interpolation between samples or sRGB conversion.
function depthBuffer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  w: number,
  h: number,
) {
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader:
      'varying float depthM; void main(){vec4 p=modelViewMatrix*vec4(position,1.); depthM=-p.z; gl_Position=projectionMatrix*p;}',
    fragmentShader:
      'varying float depthM; void main(){float mm=floor(depthM*1000.+0.5); if(mm>65535.)discard; gl_FragColor=vec4(mod(mm,256.),floor(mm/256.),0.,255.)/255.;}',
  })
  scene.overrideMaterial = material
  try {
    renderer.render(scene, camera)
    const gl = renderer.getContext(),
      raw = new Uint8Array(w * h * 4),
      out = new Uint8Array(w * h * 2)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = ((h - y - 1) * w + x) * 4,
          j = (y * w + x) * 2
        out[j] = raw[i]
        out[j + 1] = raw[i + 1]
      }
    return encode(out)
  } finally {
    scene.overrideMaterial = null
    material.dispose()
  }
}

export function createReviewRenderer(
  root: THREE.Object3D,
  candidates: Iterable<THREE.Object3D>,
  objects: ReviewObject[],
  material: CaptureMaterial = (mesh) => mesh.material,
) {
  const { scene, owned, estimated } = reviewScene(root, candidates, material)
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true })
  renderer.setClearColor(0, 0)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  return {
    capture(frame: ReviewFrame, image: HTMLImageElement, metric = false) {
      const k = framePinhole(frame)
      if (!k || !framePosed(frame)) throw Error('A nearby camera pose and a calibrated image are needed.')
      if (Math.abs(((image.naturalWidth / image.naturalHeight) * k.height) / k.width - 1) > 0.02)
        throw Error('This photo has a different crop from the recorded camera.')
      const factor = Math.min(1, 640 / Math.max(k.width, k.height), Math.sqrt(320000 / (k.width * k.height)))
      const w = Math.round(k.width * factor),
        h = Math.round(k.height * factor)
      if (Math.min(w, h) < 80) throw Error('A higher resolution source photo is needed.')
      const n = 0.025,
        camera = new THREE.PerspectiveCamera()
      camera.position.copy(frame.pose.position)
      camera.quaternion.copy(frame.pose.rotation).normalize()
      camera.projectionMatrix.makePerspective(
        (-k.cx * n) / k.fx,
        ((k.width - k.cx) * n) / k.fx,
        (k.cy * n) / k.fy,
        (-(k.height - k.cy) * n) / k.fy,
        n,
        1000,
      )
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
      renderer.setSize(w, h, false)
      renderer.render(scene, camera)
      canvas.width = w
      canvas.height = h
      ctx.drawImage(image, 0, 0, w, h)
      const photo = encode(ctx.getImageData(0, 0, w, h).data)
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(renderer.domElement, 0, 0)
      const render = encode(ctx.getImageData(0, 0, w, h).data)
      const depth = metric && !estimated ? depthBuffer(renderer, scene, camera, w, h) : undefined
      return {
        frame: frame.frameId,
        width: w,
        height: h,
        lens: [
          (k.fx * w) / k.width,
          (k.fy * h) / k.height,
          (k.cx * w) / k.width - 0.5,
          (k.cy * h) / k.height - 0.5,
        ],
        photo,
        render,
        depth,
        targets: targetsFor(frame, root, objects),
      }
    },
    dispose() {
      owned.forEach((m) => m.dispose())
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

/** Move across the recovered image plane at the existing tag depth. A draft only, never a depth estimate. */
export function offsetPoint(
  frame: ProjectableFrame,
  match: PhotoCamera,
  point: THREE.Vector3,
  dx: number,
  dy: number,
) {
  const k = framePinhole(frame)
  if (
    !k ||
    !framePosed(frame) ||
    !match.rotation ||
    match.mode === 'unresolved' ||
    ![dx, dy].every(Number.isFinite) ||
    Math.hypot(dx, dy) > 0.25
  )
    return null
  const q = new THREE.Quaternion().copy(frame.pose.rotation).normalize()
  const cv = new THREE.Vector3(1, -1, -1)
  const R = new THREE.Matrix3().fromArray(match.rotation.flat()).transpose()
  const p = point
    .clone()
    .sub(frame.pose.position)
    .applyQuaternion(q.clone().invert())
    .multiply(cv)
    .applyMatrix3(R)
  const depth = p.z + (match.translation?.[2] ?? 0)
  if (!(depth > 0.05 && depth < 65)) return null
  const delta = new THREE.Vector3(((dx * k.width) / k.fx) * depth, ((dy * k.height) / k.fy) * depth, 0)
    .applyMatrix3(R.transpose())
    .multiply(cv)
    .applyQuaternion(q)
  if (!(delta.length() > 0.0001 && delta.length() <= 1)) return null
  return point.clone().add(delta)
}

/** Seed a missing pose only from this tracking segment. Never write the seed into the capture. */
export function reviewFrames(selected: FrameObservation, frames: readonly FrameObservation[]) {
  const valid = frames
    .filter(
      (f) =>
        f.scanId === selected.scanId &&
        (f.epoch ?? 0) === (selected.epoch ?? 0) &&
        framePosed(f) &&
        framePinhole(f) &&
        f.rgbUrl &&
        (!selected.poseSource || f.poseSource === selected.poseSource),
    )
    .sort((a, b) => Math.abs(a.timestamp - selected.timestamp) - Math.abs(b.timestamp - selected.timestamp))
  const seed = framePosed(selected) ? selected : valid[0]
  if (!seed || !framePinhole(selected) || !selected.rgbUrl) return []
  const first =
    seed === selected ? selected : { ...selected, pose: seed.pose, posed: true, poseSource: seed.poseSource }
  return [
    first,
    ...valid.filter((f) => f.frameId !== selected.frameId && f.poseSource === seed.poseSource).slice(0, 2),
  ]
}

/** Recover the camera-to-scan transformation, inverting X_photo = R X_render + t.
 * CV uses positive depth and downward Y. The scene uses negative Z and upward Y. */
export function recoveredPose(
  seed: FrameObservation,
  camera: PhotoCamera,
  lens: number[],
): PhotoView['recovered'] {
  if (camera.mode === 'unresolved' || !camera.rotation || !framePosed(seed)) return
  const cv = new THREE.Quaternion(1, 0, 0, 0)
  const inverse = new THREE.Matrix3().fromArray(camera.rotation.flat())
  const rel = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().setFromMatrix3(inverse))
  const q = new THREE.Quaternion()
    .copy(seed.pose.rotation)
    .normalize()
    .multiply(cv)
    .multiply(rel)
    .multiply(cv.clone().invert())
    .normalize()
  const position =
    camera.mode === 'pose' && camera.translation
      ? new THREE.Vector3()
          .fromArray(camera.translation)
          .negate()
          .applyQuaternion(cv)
          .applyQuaternion(q)
          .add(seed.pose.position)
          .toArray()
      : null
  return {
    seedFrameId: seed.frameId,
    poseSource: seed.poseSource,
    epoch: seed.epoch ?? 0,
    rotation: q.toArray(),
    position,
    lens,
  }
}
