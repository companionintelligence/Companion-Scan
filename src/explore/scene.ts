import { Walk, type Marker } from './walk'
import type { TourFrame } from './tour-plan.ts'
import type { Track } from '../shared/object-tracks.ts'
import { roomCutaway } from './cutaway'
import { hideDepthLayer } from '../viewer/layer-rows'
import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { outline, type Space, type Anchor } from './model'

export type Shading = 'original' | 'clay' | 'wire'
export type Style = 'fusion' | 'room' | 'points' | 'bounds'
export type Section = 'open' | 'full' | 'ceiling'
const vector = (xyz: number[]) => new T.Vector3().fromArray(xyz)

function free(scene: T.Object3D) {
  scene.traverse((o) => {
    if (!(o instanceof T.Mesh || o instanceof T.Points || o instanceof T.Line)) return
    o.geometry.dispose()
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      m.map?.dispose()
      m.dispose()
    }
  })
}
function wire(a: Anchor, selected = true) {
  const material = new T.LineBasicMaterial({
    color: selected ? 0x75ffd2 : a.role === 'surface' ? 0x8ca8bd : 0xffcb78,
    depthTest: !selected,
    transparent: selected,
  })
  if (a.role === 'surface' && a.corners && a.corners.length >= 2) {
    const geometry = new T.BufferGeometry().setFromPoints(a.corners.map(vector))
    const outline = a.corners.length === 2 ? new T.Line(geometry, material) : new T.LineLoop(geometry, material)
    outline.renderOrder = selected ? 10 : 0
    return outline
  }
  const [x = 0.12, y = 0.12, z = 0.12] = a.size
  const geometry = new T.BoxGeometry(Math.max(0.04, x), Math.max(0.04, y), Math.max(0.04, z))
  const edge = new T.EdgesGeometry(geometry)
  geometry.dispose()
  const result = new T.LineSegments(edge, material)
  result.position.fromArray(a.center)
  if (a.rotation.length === 4) result.quaternion.fromArray(a.rotation)
  result.renderOrder = selected ? 10 : 0
  return result
}

// Estimate the nearest vertical boundary for every sample once. The open view
// then cuts away only the walls facing the viewer, even after an orbit. Keep
// the complete cloud in memory so the user can always turn the cutaway off.
function pointLayer(o: T.Points, r: Space) {
  const edges = outline(r)
  const winding =
    edges.reduce((sum, [x, z], i) => {
      const [u, v] = edges[(i + 1) % edges.length]
      return sum + x * v - z * u
    }, 0) > 0
      ? 1
      : -1
  const pos = o.geometry.getAttribute('position')
  const wall = new Float32Array(pos.count * 2)
  for (let j = 0; j < pos.count; j++) {
    const x = pos.getX(j),
      z = pos.getZ(j)
    let best = 0.18 ** 2
    let inside = edges.length < 3
    for (let i = 0; i < edges.length; i++) {
      const [a, b] = edges[i],
        [u, v] = edges[(i + 1) % edges.length]
      if (b > z !== v > z && x < a + ((z - b) * (u - a)) / (v - b)) inside = !inside
      const dx = u - a,
        dz = v - b,
        d = dx * dx + dz * dz
      if (!d) continue
      const t = T.MathUtils.clamp(((x - a) * dx + (z - b) * dz) / d, 0, 1)
      const dist = (x - a - t * dx) ** 2 + (z - b - t * dz) ** 2
      if (dist >= best) continue
      best = dist
      wall[2 * j] = (winding * dz) / Math.sqrt(d)
      wall[2 * j + 1] = (-winding * dx) / Math.sqrt(d)
    }
    // A unit normal cannot have x > 1. Mark outliers beyond the wall tolerance.
    if (!inside && best >= 0.18 ** 2) wall[2 * j] = 3
  }
  o.geometry.setAttribute('outside', new T.BufferAttribute(wall, 2))
  const material = new T.ShaderMaterial({
    vertexColors: true,
    uniforms: {
      diameter: { value: 5 },
      section: { value: 0 },
      base: { value: r.plan.floorZ },
      roof: { value: r.plan.floorZ + r.height },
      facing: { value: new T.Vector2() },
    },
    vertexShader: `
    attribute vec2 outside;
    uniform vec2 facing;
    uniform float diameter, base, roof;
    uniform int section;
    varying vec3 tint;
    void main(){
      tint=color.rgb;
      bool omit=section==0 && (outside.x>2. || position.y>roof-.16 || position.y<base-.12 || (position.y>base+.12 && dot(outside,facing)>.04));
      if(section==2)omit=abs(position.y-roof)>.16;
      gl_Position=omit ? vec4(2.,2.,2.,1.) : projectionMatrix*modelViewMatrix*vec4(position,1.);
      gl_PointSize=diameter;
    }`,
    fragmentShader: `
    varying vec3 tint;
    void main(){
      vec2 p=gl_PointCoord-vec2(.5);
      if(dot(p,p)>.25)discard;
      gl_FragColor=vec4(tint,1.);
      #include <colorspace_fragment>
    }`,
  })
  const previous = o.material
  if (!Array.isArray(previous)) previous.dispose()
  o.material = material
  return material
}

export class Scene {
  private renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
  private camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 500)
  private controls = new OrbitControls(this.camera, this.renderer.domElement)
  private scene = new T.Scene()
  readonly walk: Walk
  private original = new Map<T.Mesh | T.Points, T.Material | T.Material[]>()
  private depthSurface = new T.MeshStandardMaterial({ color: 0x227477, side: T.DoubleSide, flatShading: true })
  private depthPoints = new T.PointsMaterial({ color: 0xffc469, size: 1, sizeAttenuation: false })
  private clay = new T.MeshStandardMaterial({ color: 0xcbd6d7, side: T.DoubleSide, flatShading: true })
  private wireframe = new T.MeshBasicMaterial({ color: 0x87cfc4, wireframe: true })
  private sun = new T.DirectionalLight(0xfff6ea, 1.6)
  // Timeline isolation hides the model and its optional samples together,
  // preserving each layer's visibility when the room returns.
  private room = new T.Group()
  private trail = new T.Group()
  private active?: Track
  private marks = new T.Group()
  private shaders: T.ShaderMaterial[] = []
  private width = 1
  private height = 1
  private disposed = false
  private span = 1
  private measured = new T.Box3()
  private cloud = new T.Box3()
  private center = new T.Vector3()
  private extent = new T.Vector3()
  private observer = new ResizeObserver(() => this.resize())
  private dots = 5
  private flyover = false
  private clip = new T.Plane()
  private clipped = false
  private wallCuts: NonNullable<ReturnType<typeof roomCutaway>>[] = []
  private roof?: T.Plane
  private samples?: T.Group
  private photoSurface?: T.Group
  private pickAt = new T.Vector2()
  private floor = 0
  private view: T.Object3D | null = null
  constructor(
    private container: HTMLElement,
    private space: Space,
    private pick: (a: Anchor) => void,
    marker: (p?: Marker) => void,
  ) {
    const canvas = this.renderer.domElement
    this.walk = new Walk(space, canvas, (p) => {
      this.controls.enabled = !p
      marker(p)
      this.draw()
    })
    this.sun.position.set(3, 5, -2)
    this.sun.visible = false
    this.scene.add(this.sun, this.room, this.trail)
    canvas.setAttribute('aria-label', 'Drag to orbit, scroll to zoom, or select an object')
    this.container.append(canvas)
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.floor = space.plan.floorZ
    const box = this.measured
    for (const [x, z] of outline(space)) {
      box.expandByPoint(new T.Vector3(x, this.floor, z))
      box.expandByPoint(new T.Vector3(x, this.floor + space.height, z))
    }
    box.getSize(this.extent)
    box.getCenter(this.center)
    this.scene.add(new T.HemisphereLight(0xffffff, 0xc4dee4, 1.9), this.marks)
    this.controls.minZoom = 0.4
    this.controls.maxZoom = 16
    this.controls.maxPolarAngle = Math.PI * 0.499
    this.controls.addEventListener('change', this.draw)
    canvas.addEventListener('pointerdown', (e) => this.pickAt.set(e.clientX, e.clientY))
    canvas.addEventListener('click', (e) => this.hit(e))
    this.observer.observe(container)
    this.reset()
  }
  private hit(e: MouseEvent) {
    if (Math.hypot(e.clientX - this.pickAt.x, e.clientY - this.pickAt.y) > 4) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ray = new T.Raycaster()
    ray.setFromCamera(
      new T.Vector2(
        (2 * (e.clientX - rect.left)) / rect.width - 1,
        1 - (2 * (e.clientY - rect.top)) / rect.height,
      ),
      this.walk.pose ? this.walk.camera : this.camera,
    )
    let best = Infinity,
      match: Anchor | undefined
    for (const a of this.space.anchors.filter((a) => a.role === 'object')) {
      const inv = new T.Quaternion().fromArray(a.rotation).invert()
      const local = new T.Ray(
        ray.ray.origin.clone().sub(vector(a.center)).applyQuaternion(inv),
        ray.ray.direction.clone().applyQuaternion(inv),
      )
      const dim = vector(a.size.length === 3 ? a.size : [0.15, 0.15, 0.15])
        .multiplyScalar(0.5)
        .max(new T.Vector3(0.09, 0.09, 0.09))
      const p = local.intersectBox(new T.Box3(dim.clone().negate(), dim), new T.Vector3())
      if (!p) continue
      const dist = p.distanceTo(local.origin)
      if (dist < best) {
        best = dist
        match = a
      }
    }
    if (match) this.pick(match)
  }
  pose() {
    return {
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
      zoom: this.camera.zoom,
      top: this.flyover,
      walk: this.walk.pose,
    }
  }
  restore(pose: ReturnType<Scene['pose']>) {
    this.camera.position.copy(pose.position)
    this.controls.target.copy(pose.target)
    this.camera.zoom = pose.zoom
    this.flyover = pose.top
    if (pose.walk) this.walk.set(pose.walk)
    this.controls.update()
    this.resize()
  }
  async load(style: Style, before = false, direct = false, detail = false, roomFile?: ArrayBuffer) {
    const file =
      style === 'room' && direct && !before
        ? 'direct.glb'
        : style === 'bounds'
          ? 'room.glb'
          : (before ? 'before-' : detail ? 'detail-' : '') +
            (style === 'points' ? 'points.glb' : 'surface.glb')
    // Lab bundles are self-contained. A broken file may not request external images.
    const manager = new T.LoadingManager()
    manager.setURLModifier((url) => {
      if (url.startsWith('blob:') || url.startsWith('data:')) return url
      throw Error('Expected an embedded asset')
    })
    let bytes = roomFile
    if (!bytes) {
      const res = await fetch(this.space.path + file, { redirect: 'error' })
      if (!res.ok) throw Error('Missing layer')
      bytes = await res.arrayBuffer()
    }
    if (this.disposed) return
    const gltf = await new GLTFLoader(manager).parseAsync(bytes, '')
    const layer = this.space.bundle?.scenes[style]
    const model = layer === undefined ? gltf.scene : gltf.scenes[layer]
    if (this.disposed) {
      free(model)
      return
    }
    if (!roomFile || style !== 'points') hideDepthLayer(model)
    if (style === 'bounds' && this.space.bundle?.measuredOnly) {
      for (const a of this.space.anchors) model.add(wire(a, false))
    }
    this.view = model
    if (style === 'fusion' && this.space.bundle?.depthPhotos) {
      this.photoSurface = gltf.scenes[this.space.bundle.depthPhotos.scene]
      this.photoSurface.visible = false
      this.room.add(this.photoSurface)
    }
    model.traverse((o) => {
      if (roomFile) {
        if ((o instanceof T.Mesh && style === 'points') || (o instanceof T.Points && style !== 'points'))
          o.visible = false
      }
      if (style === 'room' && this.space.bundle?.reconstructed && o instanceof T.Mesh && o.visible) {
        const cut = roomCutaway(o.geometry, outline(this.space))
        if (cut) this.wallCuts.push(cut)
      }
      if (style === 'points' && o.visible && o instanceof T.Points) {
        this.shaders.push(pointLayer(o, this.space))
        this.cloud.expandByObject(o)
      }
      if (style === 'bounds' && o instanceof T.Mesh && o.userData.tag === 'CEILING') o.visible = false
    })
    if (roomFile && (!outline(this.space).length || !this.space.height)) {
      const box = new T.Box3().setFromObject(model)
      if (!box.isEmpty() && box.min.toArray().concat(box.max.toArray()).every(Number.isFinite)) {
        this.measured.copy(box)
        box.getCenter(this.center)
        box.getSize(this.extent)
      }
    }
    const points = this.space.bundle?.scenes.points
    if (style === 'fusion' && points !== undefined && points !== layer) {
      // Preserve the same sparse returns at depth discontinuities where no
      // triangle can be justified. Never change the source cloud itself.
      this.samples = gltf.scenes[points]
      this.samples.traverse(o => {
        if (o instanceof T.Points && o.material instanceof T.PointsMaterial) {
          o.material.size = 2
          o.material.sizeAttenuation = false
        } else if (o instanceof T.Mesh || o instanceof T.Line) o.visible = false
      })
      this.room.add(this.samples)
    }
    this.room.add(model)
    this.resize()
  }
  showSamples(visible: boolean) {
    if (!this.samples) return
    this.samples.visible = visible
    this.draw()
  }
  shade(style: Shading, evidence = false, photos = false) {
    if (this.photoSurface && this.view) {
      // Always use the original indexed surface to inspect geometry.
      this.photoSurface.visible = photos && !evidence && style === 'original'
      this.view.visible = !this.photoSurface.visible
    }
    this.sun.visible = evidence || style === 'clay'
    this.samples?.traverse((points) => {
      if (!(points instanceof T.Points)) return
      if (!this.original.has(points)) this.original.set(points, points.material)
      points.material = evidence ? this.depthPoints : this.original.get(points)!
    })
    this.view?.traverse((mesh) => {
      if (!(mesh instanceof T.Mesh)) return
      if (!this.original.has(mesh)) this.original.set(mesh, mesh.material)
      mesh.material =
        evidence ? this.depthSurface :
        style === 'original' ? this.original.get(mesh)! : style === 'clay' ? this.clay : this.wireframe
    })
    this.draw()
  }
  // Only the marker transform changes during playback. Never synthesize a
  // position between observations or a path between separately tracked IDs.
  track(track?: Track, index = 0, isolate = false) {
    if (!this.view) return
    this.room.visible = !isolate
    this.marks.visible = !track
    if (track !== this.active) {
      free(this.trail)
      this.trail.clear()
      this.active = track
      if (track) {
        const box = wire({
          id: track.id,
          role: 'object',
          tag: track.label,
          center: [0, 0, 0],
          size: [1, 1, 1],
          rotation: [],
          nodeName: '',
          boundary: '',
        })
        this.trail.add(box)
        if (track.observations.length > 1) {
          const points = track.observations.map((o) => vector(o.center))
          const path = new T.Line(
            new T.BufferGeometry().setFromPoints(points),
            new T.LineBasicMaterial({ color: 0xffbd61, transparent: true, depthTest: false }),
          )
          path.renderOrder = 9
          this.trail.add(path)
        }
      }
    }
    if (track) {
      const marker = this.trail.children[0],
        o = track.observations[index]
      marker.position.fromArray(o.center)
      marker.scale.fromArray(o.size)
      marker.quaternion.fromArray(o.rotation).normalize()
    }
    this.draw()
  }
  select(a?: Anchor) {
    free(this.marks)
    this.marks.clear()
    if (a && this.view) {
      this.marks.add(wire(a))
      this.reset(false, a)
    } else this.reset()
  }
  reset(top = false, anchor?: Anchor) {
    this.flyover = top
    const target = anchor ? vector(anchor.center) : this.center
    this.controls.target.copy(target)
    // A curated starting view is shared by both revisions. Keep full orbit controls.
    const a = this.space.viewAzimuth
    const az = typeof a === 'number' && Number.isFinite(a) ? T.MathUtils.degToRad(a) : Math.atan2(0.46, 0.85)
    const offset = new T.Vector3(Math.sin(az), this.extent.y > 6 ? 0.65 : 1.1, Math.cos(az)).normalize()
    this.camera.position.copy(target).addScaledVector(top ? new T.Vector3(0, 1, 0.0001) : offset, 80)
    this.camera.zoom = 1
    this.controls.update()
    this.resize()
    if (anchor) {
      this.camera.zoom = Math.min(
        5,
        Math.max(
          1,
          (this.span * Math.min(1, this.width / this.height)) / (Math.hypot(...anchor.size) * 1.7 + 1.5),
        ),
      )
      this.camera.updateProjectionMatrix()
    }
    this.draw()
  }
  section(section: Section) {
    const bounds = section === 'full' && !this.cloud.isEmpty() ? this.cloud : this.measured
    bounds.getCenter(this.center)
    bounds.getSize(this.extent)
    for (const shader of this.shaders)
      shader.uniforms.section.value = ['open', 'full', 'ceiling'].indexOf(section)
    if (this.view)
      this.view.traverse((o) => {
        if (o.userData.tag === 'CEILING') o.visible = section === 'full'
      })
    this.draw()
  }
  cut(value: boolean, openRoof = false) {
    this.roof =
      openRoof && this.space.height > 0
        ? new T.Plane(new T.Vector3(0, -1, 0), this.floor + this.space.height - 0.08)
        : undefined
    this.clipped = value
    this.draw()
  }
  size(dots: number) {
    this.dots = dots
    this.draw()
  }
  zoom(factor: number) {
    this.camera.zoom = T.MathUtils.clamp(this.camera.zoom * factor, 0.4, 16)
    this.camera.updateProjectionMatrix()
    this.draw()
  }
  private resize() {
    if (this.disposed) return
    this.width = Math.max(1, this.container.clientWidth)
    this.height = Math.max(1, this.container.clientHeight)
    const ratio = this.width / this.height
    const { x, y, z } = this.extent
    const hyp = Math.hypot(x, z)
    this.span =
      1.06 *
      (this.flyover
        ? Math.max(z, x / ratio)
        : Math.max(hyp / ratio, hyp * (y > 6 ? 0.55 : 0.72) + y * (y > 6 ? 0.85 : 0.67)))
    this.span = Math.max(this.span, 1)
    this.camera.left = (-this.span * ratio) / 2
    this.camera.right = -this.camera.left
    this.camera.top = this.span / 2
    this.camera.bottom = -this.camera.top
    this.camera.updateProjectionMatrix()
    this.walk.camera.aspect = ratio
    this.walk.camera.updateProjectionMatrix()
    this.renderer.setSize(this.width, this.height, false)
    this.draw()
  }
  private draw = () => {
    if (this.disposed) return
    const d = this.camera.position.clone().sub(this.controls.target).normalize()
    const clipped = this.clipped && !this.walk.pose
    for (const cut of this.wallCuts) cut(clipped, d)
    if (!this.active && !this.wallCuts.length && clipped && d.x * d.x + d.z * d.z > 0.001) {
      const n = this.clip.normal.set(-d.x, 0, -d.z).normalize()
      this.clip.constant =
        -n.dot(this.controls.target) + 0.23 * (Math.abs(n.x) * this.extent.x + Math.abs(n.z) * this.extent.z)
      this.renderer.clippingPlanes = [this.clip]
    } else this.renderer.clippingPlanes = []
    if (this.roof && !this.walk.pose) this.renderer.clippingPlanes.push(this.roof)
    for (const shader of this.shaders) {
      shader.uniforms.facing.value.set(d.x, d.z)
      shader.uniforms.diameter.value =
        this.dots * this.renderer.getPixelRatio() * Math.min(2, Math.sqrt(this.camera.zoom))
    }
    this.renderer.render(this.scene, this.walk.pose ? this.walk.camera : this.camera)
  }
  // The preview reads only the current Three.js scene. Restore the exact
  // editor pose, selection and pixel ratio on close, including after cancel.
  tourCamera() {
    const original = this.pose()
    const marksVisible = this.marks.visible
    const pixelRatio = this.renderer.getPixelRatio()
    const ratio = 16 / 9
    const { x, y, z } = this.extent
    const span = Math.max(1, 1.03 * (Math.hypot(x, z) * .65 + y * .77))
    const focus = (a?: Anchor) => {
      const center = this.center.clone()
      return a ? center.lerp(vector(a.center), a.role === 'surface' ? .53 : .85) : center
    }
    const zoom = (a?: Anchor) => a ? T.MathUtils.clamp(span / (1.7 * Math.hypot(...a.size.slice(0, 3)) + 1.5), 1, a.role === 'surface' ? 1.5 : 3) : 1
    const canvas = this.renderer.domElement
    this.marks.visible = false
    this.renderer.setPixelRatio(1)
    return {
      frame: ({ from, to, progress, blend }: TourFrame, first: Anchor | undefined, count: number, mark?: Anchor) => {
        if (this.disposed) throw Error('Room closed.')
        if (canvas.width !== 1280 || canvas.height !== 720) this.renderer.setSize(1280, 720, false)
        // Place the camera inside the room-facing half of the orbit when
        // lingering on the first wall, so the cutaway doesn't hide it.
        const start = first?.role === 'surface'
          ? Math.atan2(this.center.x - first.center[0], this.center.z - first.center[2]) - 2 * Math.PI * .85 / (count + 1)
          : T.MathUtils.degToRad(this.space.viewAzimuth ?? 30)
        const angle = progress * Math.PI * 2 + start
        const target = this.controls.target.copy(focus(from)).lerp(focus(to), blend)
        const c = this.camera
        c.position.set(Math.sin(angle), .84, Math.cos(angle)).normalize().multiplyScalar(80).add(target)
        c.left = -span * ratio / 2
        c.right = -c.left
        c.top = span / 2
        c.bottom = -c.top
        c.zoom = T.MathUtils.lerp(zoom(from), zoom(to), blend)
        c.lookAt(target)
        c.updateProjectionMatrix()
        this.draw()
        return { canvas, point: mark && vector(mark.center).project(c) }
      },
      close: () => {
        if (this.disposed) return
        this.renderer.setPixelRatio(pixelRatio)
        this.marks.visible = marksVisible
        this.restore(original)
      },
    }
  }
  dispose() {
    this.disposed = true
    this.observer.disconnect()
    this.controls.dispose()
    for (const [mesh, material] of this.original) mesh.material = material
    this.original.clear()
    this.sun.dispose()
    this.clay.dispose()
    this.wireframe.dispose()
    this.depthPoints.dispose()
    this.depthSurface.dispose()
    free(this.scene)
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
}
