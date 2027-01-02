import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { SplatFileType, SplatMesh, SparkRenderer } from '@sparkjsdev/spark'
import { previewFov, type TrainedRoom } from './trained-report.ts'
import { trainedScenery } from './trained-scenery.ts'

/** A private, camera-relative 3DGS preview. No placement or metric scale is inferred. */
export async function trainedStage(
  host: HTMLElement,
  room: TrainedRoom,
  current: () => boolean,
  fail: () => void,
) {
  // Keep extended precision within the training budget. Larger legacy
  // models use the original compact encoding to bound mobile GPU memory.
  const extended = room.quality.count <= 300_000
  const mesh = new SplatMesh({
    fileBytes: room.bytes, fileType: SplatFileType.PLY, fileName: 'room.ply',
    raycastable: false, editable: false, lod: false, extSplats: extended,
  })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(room.camera.fovY, 1, 0.003, 100)
  let closed = false
  let session: XRSession | null = null
  let renderer: THREE.WebGLRenderer | undefined
  let controls: OrbitControls | undefined
  let spark: SparkRenderer | undefined
  let scenery: ReturnType<typeof trainedScenery> | undefined
  let resize: ResizeObserver | undefined
  let frame = 0
  let started = false
  let timeout = 0
  let visible!: () => void
  const ready = new Promise<void>(resolve => { visible = resolve })
  function dispose() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    visible()
    cancelAnimationFrame(frame)
    resize?.disconnect()
    renderer?.setAnimationLoop(null)
    void session?.end().catch(() => {})
    controls?.dispose()
    renderer?.domElement.remove()
    scene.clear()
    scenery?.dispose()
    mesh.dispose()
    const release = () => {
      spark?.dispose()
      renderer?.dispose()
    }
    if (spark) {
      // Spark 2.1 queues updates after XR frames. Stop those and any follow-up
      // sort. A running sort still owns its worker and can write a GL texture.
      spark.autoUpdate = false
      clearTimeout(spark.updateTimeoutId)
      clearTimeout(spark.sortTimeoutId)
      spark.sortDirty = false
      if (spark.sorting) {
        // Completion sets dirty after clearing sorting. Re-arm the notification
        // even if an earlier frame was dirty when the canvas was detached.
        spark.dirty = false
        spark.onDirty = () => queueMicrotask(release)
        return
      }
    }
    release()
  }
  try {
    await Promise.race([mesh.initialized, new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject(new Error('Decoding timed out')), 45_000)
    })])
    clearTimeout(timeout)
    if (!current() || mesh.numSplats !== room.quality.count) throw new Error('Decode interrupted')

    // Express all gaussians in the training camera's frame. A median positive
    // depth is less sensitive to isolated floaters than the bounding box.
    const worldFromPreview = new THREE.Matrix4().fromArray(room.camera.transform.flat()).transpose()
    if (room.scenery) {
      scenery = trainedScenery(room.scenery, worldFromPreview)
      scene.add(scenery.mesh)
    }
    const view = worldFromPreview.invert()
    const depths: number[] = []
    const sample = new THREE.Vector3()
    const skip = Math.ceil(mesh.numSplats / 4096)
    mesh.forEachSplat((i, center, _scales, _q, alpha) => {
      if (i % skip || alpha < 0.02) return
      const z = -sample.copy(center).applyMatrix4(view).z
      if (Number.isFinite(z) && z > 0.0001) depths.push(z)
    })
    if (!depths.length) throw new Error('Empty camera view')
    depths.sort((a, b) => a - b)
    const scale = 2 / depths[Math.floor(depths.length / 2)]
    mesh.applyMatrix4(view.premultiply(new THREE.Matrix4().makeScale(scale, scale, scale)))
    renderer = new THREE.WebGLRenderer({ antialias: false })
    const gl = renderer
    const canvas = gl.domElement
    canvas.setAttribute('aria-label', 'Trained room. Drag to orbit or pinch to zoom.')
    function draw() {
      if (closed || session || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (closed || session) return
        try {
          gl.render(scene, camera)
          // Decoding can finish well before the first sorted splats reach
          // the canvas. Present one further frame on deferred compositors.
          // The optional scenery triangle alone must never signal readiness.
          if (!started && spark?.activeSplats && gl.info.render.triangles > (scenery ? 1 : 0)) {
            started = true
            clearTimeout(timeout)
            draw()
            visible()
          }
        } catch {
          fail()
        }
      })
    }
    gl.debug.onShaderError = () => queueMicrotask(fail)
    canvas.addEventListener('webglcontextlost', fail, { once: true })
    // Brush sorts on camera Z and adds 0.3 pixel² to the projected
    // covariance without opacity compensation. Spark's blurAmount also
    // reduces opacity, which darkens thin splats. Use preBlurAmount only.
    spark = new SparkRenderer({
      renderer: gl, onDirty: draw, enableLod: false, maxPixelRadius: 384,
      accumExtSplats: extended, sortRadial: false, maxStdDev: 3.33,
      preBlurAmount: 0.3, blurAmount: 0,
    })
    // Variance scales quadratically with focal length in render pixels.
    // Older reports lack a source height. Use native filtering in that case.
    const projection = camera.projectionMatrix.elements[5]
    const source = room.camera.height && room.camera.height * projection
    function filter(height: number, focal: number) {
      if (!spark || !source) return
      spark.preBlurAmount = THREE.MathUtils.clamp(0.3 * (height * focal / source) ** 2, 0.3, 6)
    }
    scene.add(mesh, spark)
    controls = new OrbitControls(camera, canvas)
    const orbit = controls
    orbit.minDistance = 0.1
    orbit.maxDistance = 12
    orbit.addEventListener('change', draw)
    const reset = () => {
      if (closed || session) return
      camera.position.set(0, 0, 0)
      orbit.target.set(0, 0, -2)
      orbit.update()
      draw()
    }
    const layout = () => {
      if (closed || session || !host.clientWidth || !host.clientHeight) return
      const { clientWidth: w, clientHeight: h } = host
      gl.setPixelRatio(Math.min(window.devicePixelRatio, 1.5, Math.sqrt(2_000_000 / (w * h))))
      gl.setSize(w, h, false)
      camera.aspect = w / h
      camera.fov = previewFov(room.camera, camera.aspect)
      camera.updateProjectionMatrix()
      filter(canvas.height, camera.projectionMatrix.elements[5])
      draw()
    }
    resize = new ResizeObserver(layout)
    resize.observe(host)
    timeout = window.setTimeout(fail, 30_000)
    host.replaceChildren(canvas)
    layout()
    reset()

    // Only immersive VR. Start at the reported camera, in estimated preview units.
    async function enter() {
      if (closed || session || !navigator.xr || !current()) return
      const vr = await navigator.xr.requestSession('immersive-vr')
      if (closed || !current()) return vr.end()
      session = vr
      const restore = () => {
        if (closed || session !== vr) return
        session = null
        gl.setAnimationLoop(null)
        gl.xr.enabled = false
        orbit.enabled = true
        layout()
      }
      vr.addEventListener('end', () => queueMicrotask(restore), { once: true })
      orbit.enabled = false
      gl.xr.enabled = true
      gl.xr.setReferenceSpaceType('local')
      try {
        const eyes = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
        await gl.xr.setSession(vr)
        if (!closed && session === vr) gl.setAnimationLoop(() => {
          const eye = gl.xr.getCamera().cameras[0]
          if (eye?.viewport) filter(eye.viewport.w, eye.projectionMatrix.elements[5])
          gl.render(scene, eyes)
        })
      } catch (error) {
        await vr.end().catch(() => {})
        restore()
        throw error
      }
    }
    return { dispose, reset, enter, ready }
  } catch (e) {
    dispose()
    throw e
  }
}
