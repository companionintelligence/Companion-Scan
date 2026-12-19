import { hideDepthLayer } from './layer-rows.ts'
import { combinePoints, exportCombined } from './walk-fusion.ts'
import type { RoomFit, SyncAnchor } from '../shared/room-sync.ts'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  attachSparkRenderer,
  disposeSplat,
  loadSplat,
  matrix4FromRowMajor,
  type LoadedSplat,
} from './splat-viewer.ts'
import { inspectRoom } from '../explore/room-model.ts'
import type { Frame } from './walk-model.ts'

/** The two models have different origins and potentially different scales.
 * Use the actual training view for each layer. Never overlay one on the other. */
export function walkStage(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x061820)
  const camera = new THREE.PerspectiveCamera(65, 1, 0.01, 1000)
  const controls = new OrbitControls(camera, canvas)
  const points = new THREE.Group(),
    surface = new THREE.Group(),
    samples = new THREE.Group()
  const second = new THREE.Group()
  scene.add(second)
  let merged: THREE.Points | undefined, alternate: LoadedSplat | undefined
  let fit: LoadedSplat | undefined
  let closed = false
  const overhead = (cutHeight:number) => {
    const box = new THREE.Box3().setFromObject(surface)
    if (box.isEmpty()) return
    box.max.y = cutHeight
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    controls.target.copy(sphere.center)
    camera.fov = 46
    camera.up.set(0, 1, 0)
    const aspect = Math.min(1, canvas.clientWidth / Math.max(1, canvas.clientHeight))
    const distance = sphere.radius * 1.06 / Math.sin(Math.atan(Math.tan(23 * Math.PI / 180) * Math.max(.2, aspect)))
    camera.position.set(.3, 1, .55).setLength(distance).add(sphere.center)
    controls.update()
  }
  let next: number | undefined
  let width = 0, height = 0
  // OrbitControls, slider input and Spark may each invalidate the same frame.
  // Present their latest state on the next paint, with no polling between changes.
  function render() {
    next = undefined
    if (closed || canvas.hidden || document.hidden) return
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    // WebGLRenderer.setSize resets the drawing buffer even for identical sizes.
    if (width !== w || height !== h) {
      width = w
      height = h
      renderer.setSize(w, h, false)
      camera.aspect = w / h
    }
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }
  function refresh() {
    if (!closed && next === undefined) next = requestAnimationFrame(render)
  }
  const observer = new ResizeObserver(refresh)
  observer.observe(canvas)
  controls.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  canvas.addEventListener('webglcontextrestored', refresh)
  scene.add(points, surface, samples)

  function release(view: THREE.Object3D) {
    view.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line) {
        obj.geometry.dispose()
        for (const mat of [obj.material].flat()) {
          mat.map?.dispose()
          mat.dispose()
        }
      }
    })
  }
  async function parseRoom(bytes: ArrayBuffer, epoch: number) {
    const m = inspectRoom(bytes)
    if (!m.reconstructed || m.scenes.room === undefined) throw Error('No measured surface')
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((url) => {
      if (!url.startsWith('blob:')) throw Error('External resource')
      return url
    })
    const result = await new GLTFLoader(manager).parseAsync(bytes, '')
    for (const view of result.scenes) hideDepthLayer(view)
    const metadata = result.parser.json.extras?.roomReconstruction
    const aligned =
      metadata?.epoch === epoch && metadata?.poseSource === 'capture' && metadata?.scale !== 'relative'
    const mesh = result.scenes[m.scenes.room]!
    const cloud = m.scenes.points === undefined ? undefined : result.scenes[m.scenes.points]
    if (closed || !aligned) {
      for (const view of result.scenes) release(view)
      throw Error('Room no longer matches this walk')
    }
    return { m, mesh, cloud }
  }
  return {
    async compare(bytes: ArrayBuffer, epoch: number) {
      const { m, mesh, cloud } = await parseRoom(bytes, epoch)
      if (cloud && cloud !== mesh) release(cloud)
      release(second)
      second.clear()
      second.visible = false
      second.add(mesh)
      return m
    },
    forgetCombined() {
      if (!merged) return
      scene.remove(merged)
      release(merged)
      merged = undefined
    },
    async combine(
      bytes: ArrayBuffer,
      epoch: number,
      alignment: RoomFit,
      anchor: SyncAnchor | undefined,
      provenance: { revision: string; sources: unknown[] },
      current: () => boolean,
    ) {
      const { mesh, cloud } = await parseRoom(bytes, epoch)
      try {
        if (!cloud || !current()) throw Error('Missing surface samples')
        const combined = combinePoints(samples, cloud, alignment, anchor)
        combined.userData.comparison = { version: 1, ...provenance }
        if (merged) {
          scene.remove(merged)
          release(merged)
        }
        merged = combined
        merged.visible = false
        scene.add(merged)
        return merged.userData.added as number
      } finally {
        release(mesh)
        if (cloud && cloud !== mesh) release(cloud)
      }
    },
    async download() {
      if (merged?.visible) await exportCombined(merged, surface.visible ? surface : undefined)
    },
    async cloud(bytes: ArrayBuffer) {
      if (points.children.length) return
      const manager = new THREE.LoadingManager()
      manager.setURLModifier(() => {
        throw Error('External resource')
      })
      const result = await new GLTFLoader(manager).parseAsync(bytes, '')
      hideDepthLayer(result.scene)
      result.scene.updateMatrixWorld(true)
      result.scene.traverseVisible((obj) => {
        if (obj instanceof THREE.Points && !closed) {
          const geometry = obj.geometry.clone()
          geometry.applyMatrix4(obj.matrixWorld)
          const material = new THREE.PointsMaterial({
            size: 3.5,
            sizeAttenuation: false,
            vertexColors: !!geometry.attributes.color,
            toneMapped: false,
          })
          points.add(new THREE.Points(geometry, material))
        }
      })
      for (const view of result.scenes) release(view)
      if (!points.children.length) throw Error('No points')
    },
    cutaway(top?: number) {
      if (top !== undefined) overhead(top)
      renderer.clippingPlanes = top === undefined ? [] : [new THREE.Plane(new THREE.Vector3(0, -1, 0), top)]
      refresh()
    },
    async room(bytes: ArrayBuffer, epoch: number) {
      const { m, mesh, cloud } = await parseRoom(bytes, epoch)
      surface.visible = samples.visible = false
      surface.add(mesh)
      if (cloud) {
        cloud.traverse((obj) => {
          if (obj instanceof THREE.Points) {
            obj.material.size = 2.5
            obj.material.sizeAttenuation = false
            obj.material.toneMapped = false
          }
        })
        samples.add(cloud)
      }
      return m
    },
    async splat(bytes: ArrayBuffer, comparison = false) {
      const model = await loadSplat({ kind: 'file', fileName: 'walk.ply', fileBytes: bytes })
      if (closed) {
        disposeSplat(model)
        return
      }
      if (comparison) {
        if (alternate) {
          scene.remove(alternate.mesh)
          disposeSplat(alternate)
        }
        alternate = model
      } else {
        if (fit) {
          scene.remove(fit.mesh)
          disposeSplat(fit)
        }
        fit = model
      }
      attachSparkRenderer(renderer, scene)
      // Sorting can finish after an idle frame, especially when comparing two
      // models on a slow GPU. Present the new ordering even if the camera rests.
      const spark = scene.getObjectByName('spark-renderer') as THREE.Object3D & { onDirty?: () => void }
      spark.onDirty = refresh
      model.mesh.visible = false
      scene.add(model.mesh)
    },
    focus(
      f: Frame,
      solved: number[] | 'capture' | undefined,
      lens?: { fy?: number; height?: number },
      room?: 'mesh' | 'samples' | 'combined' | 'combined-points' | 'second' | 'alternate',
    ) {
      const cloud = !!solved
      points.visible = cloud
      surface.visible = room === 'mesh' || room === 'combined'
      samples.visible = room === 'samples'
      second.visible = room === 'second'
      if (merged) merged.visible = room === 'combined' || room === 'combined-points'
      if (alternate) alternate.mesh.visible = room === 'alternate'
      if (fit) fit.mesh.visible = !cloud && !room
      if (Array.isArray(solved))
        matrix4FromRowMajor(solved).decompose(camera.position, camera.quaternion, camera.scale)
      else {
        const { position: p, rotation: q } = f.pose
        camera.position.set(p.x, p.y, p.z)
        camera.quaternion.set(q.x, q.y, q.z, q.w).normalize()
      }
      camera.fov =
        lens?.height && lens.fy && lens.height > 0 && lens.fy > 0
          ? THREE.MathUtils.clamp((2 * Math.atan(lens.height / (2 * lens.fy)) * 180) / Math.PI, 25, 125)
          : (f.intrinsics.fovYDeg ?? 70)
      camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion)
      controls.target
        .copy(camera.position)
        .addScaledVector(camera.getWorldDirection(new THREE.Vector3()), cloud ? 2 : 1.5)
      controls.update()
      refresh()
    },
    dispose() {
      closed = true
      if (next !== undefined) cancelAnimationFrame(next)
      observer.disconnect()
      document.removeEventListener('visibilitychange', refresh)
      canvas.removeEventListener('webglcontextrestored', refresh)
      controls.removeEventListener('change', refresh)
      controls.dispose()
      release(points)
      release(surface)
      release(samples)
      release(second)
      if (merged) release(merged)
      if (alternate) disposeSplat(alternate)
      if (fit) disposeSplat(fit)
      const spark = scene.getObjectByName('spark-renderer') as
        (THREE.Object3D & { dispose?: () => void }) | undefined
      spark?.dispose?.()
      renderer.dispose()
    },
  }
}
