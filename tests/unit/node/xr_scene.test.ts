/**
 * The WebXR scene (src/ar/xr-scene.ts), driven with stand-in XR objects in the shape the Plane Detection and Real World
 * Meshing drafts give them: an XRPlane with `planeSpace`, `polygon` (points in its local x, z), `orientation`,
 * `lastChangedTime` and `semanticLabel`; an XRMesh with `meshSpace`, `vertices`, `indices`, `lastChangedTime` and
 * `semanticLabel`; and a frame whose `detectedPlanes` and `detectedMeshes` are sets and whose `getPose(space, base)` says
 * where each space is.
 *
 * iwer 2.2.1, the emulator the mock specs use, fills `detectedPlanes` and `detectedMeshes` only from an installed
 * Synthetic Environment Module (`@iwer/sem`, not a dependency here; node_modules/iwer/lib/session/XRSession.js), so the
 * stand-ins below are how this file reaches the code. What a real Quest reports is for a device run.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/xr_scene.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_KEPT_MESH_VERTICES, WebXRScene, createWebXRScene, floorYOf } from '../../../src/ar/xr-scene.ts'
import type { Quat, Vec3 } from '../../../src/world/types.ts'

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 }
const S = Math.SQRT1_2
/** Local +Y turned to +Z: a wall standing at z < 0, facing into the room. */
const FACING_PLUS_Z: Quat = { x: S, y: 0, z: 0, w: S }
/** Local +Y turned to -Y: a ceiling facing down into the room. */
const FACING_DOWN: Quat = { x: 1, y: 0, z: 0, w: 0 }

class Space {
  readonly name: string
  constructor(name: string) {
    this.name = name
  }
}
interface Pose { position: Vec3; rotation: Quat }

interface FakePlane {
  planeSpace: Space
  polygon: Array<{ x: number; y: number; z: number; w: number }>
  orientation?: 'horizontal' | 'vertical'
  lastChangedTime: number
  semanticLabel?: string
}
interface FakeMesh {
  meshSpace: Space
  vertices: Float32Array
  indices: Uint32Array
  lastChangedTime: number
  semanticLabel?: string
}

const point = (x: number, z: number) => ({ x, y: 0, z, w: 1 })

/** A world of planes and meshes, with where each space is, and a clock. */
class World {
  planes: FakePlane[] = []
  meshes: FakeMesh[] = []
  poses = new Map<Space, Pose | null | 'throw'>()
  time = 1_000
  readonly ref = new Space('local-floor')
  /** Leaves `detectedMeshes` off the frame, as a runtime granted only plane-detection does. */
  noMeshes = false
  noApi = false

  plane(label: string | undefined, pose: Pose, polygon: Array<[number, number]>, orientation?: 'horizontal' | 'vertical'): FakePlane {
    const space = new Space(`plane-${this.planes.length}`)
    this.poses.set(space, pose)
    const plane: FakePlane = { planeSpace: space, polygon: polygon.map(([x, z]) => point(x, z)), lastChangedTime: 10, ...(label ? { semanticLabel: label } : {}), ...(orientation ? { orientation } : {}) }
    this.planes.push(plane)
    return plane
  }

  /** A box mesh: 8 corners in its own frame, 12 triangles. */
  box(label: string | undefined, pose: Pose, size: Vec3): FakeMesh {
    const space = new Space(`mesh-${this.meshes.length}`)
    this.poses.set(space, pose)
    const v: number[] = []
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) v.push((sx * size.x) / 2, (sy * size.y) / 2, (sz * size.z) / 2)
    const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
    const idx: number[] = []
    for (const [a, b, c, d] of quads) idx.push(a!, b!, c!, a!, c!, d!)
    const mesh: FakeMesh = { meshSpace: space, vertices: new Float32Array(v), indices: new Uint32Array(idx), lastChangedTime: 10, ...(label ? { semanticLabel: label } : {}) }
    this.meshes.push(mesh)
    return mesh
  }

  frame(): XRFrame {
    const world = this
    const frame: Record<string, unknown> = {
      getPose(space: Space, base: Space) {
        assert.equal(base, world.ref, 'poses are read in the reference space')
        const pose = world.poses.get(space)
        if (pose === 'throw') throw Object.assign(new Error('not locatable'), { name: 'InvalidStateError' })
        if (!pose) return null
        return { transform: { position: { ...pose.position, w: 1 }, orientation: { ...pose.rotation } } }
      },
    }
    if (!this.noApi) {
      frame.detectedPlanes = new Set(this.planes)
      if (!this.noMeshes) frame.detectedMeshes = new Set(this.meshes)
    }
    return frame as unknown as XRFrame
  }

  /** One read, a read interval after the last. */
  tick(scene: WebXRScene, epoch = 0, dtMs = 120): void {
    this.time += dtMs
    scene.onFrame(this.frame(), this.ref as unknown as XRSpace, this.time, epoch)
  }
}

function session(extra: Record<string, unknown> = {}): XRSession {
  return { enabledFeatures: ['local-floor', 'plane-detection', 'mesh-detection'], ...extra } as unknown as XRSession
}

const quiet = { log: () => {}, idPrefix: 't', notifyEveryMs: 0 }
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5))

/** A floor 4 × 5 m at y = 0 and a wall facing the room at z = -2.5. */
function room(world: World): { floor: FakePlane; wall: FakePlane } {
  const floor = world.plane('floor', { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY }, [[-2, -2.5], [2, -2.5], [2, 2.5], [-2, 2.5]], 'horizontal')
  const wall = world.plane('WALL_FACE', { position: { x: 0, y: 1.25, z: -2.5 }, rotation: FACING_PLUS_Z }, [[-2, -1.25], [2, -1.25], [2, 1.25], [-2, 1.25]], 'vertical')
  return { floor, wall }
}

// ─── Creation ───────────────────────────────────────────────────────────────

test('a scene is made only where the browser granted plane or mesh detection, or cannot say', () => {
  assert.equal(createWebXRScene(session({ enabledFeatures: ['local-floor', 'hit-test'] })), null)
  assert.ok(createWebXRScene(session({ enabledFeatures: ['plane-detection'] }), quiet))
  assert.ok(createWebXRScene(session({ enabledFeatures: ['mesh-detection'] }), quiet))
  assert.ok(createWebXRScene({} as XRSession, quiet), 'a browser with no enabledFeatures gets one, which a frame can turn off')
})

test('a runtime whose frames have neither set turns the scene off at the first frame', () => {
  const world = new World()
  world.noApi = true
  const scene = new WebXRScene(session(), quiet)
  assert.equal(scene.usable, true)
  world.tick(scene)
  assert.equal(scene.usable, false)
})

// ─── Planes ─────────────────────────────────────────────────────────────────

test('planes: stable ids, tags folded with the raw label kept, the polygon in its own x, z and the outline in the scan frame', () => {
  const world = new World()
  room(world)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene, 3)
  const first = scene.snapshot()
  assert.equal(first.version, 1)
  assert.equal(first.source, 'webxr')
  assert.deepEqual(first.planes.map((p) => p.id), ['plane-t-1', 'plane-t-2'])
  const [floor, wall] = first.planes
  assert.equal(floor!.semanticLabel, 'floor')
  assert.equal(wall!.semanticLabel, 'wall')
  assert.equal(wall!.rawSemanticLabel, 'WALL_FACE', 'the runtime\'s own string is kept')
  assert.equal(wall!.orientation, 'vertical')
  assert.deepEqual(wall!.polygon, [[-2, -1.25], [2, -1.25], [2, 1.25], [-2, 1.25]])
  assert.ok(near(wall!.areaM2, 10))
  // The wall's local (x, 0, z) is world (x, -z + 1.25, -2.5): its outline stands upright at z = -2.5.
  for (const [x, y, z] of wall!.outline) assert.ok(near(z, -2.5) && y >= -1e-9 && y <= 2.5 + 1e-9 && Math.abs(x) <= 2 + 1e-9)
  assert.ok(near(wall!.outline[0]![1], 2.5), 'local z -1.25 is world y 2.5')
  assert.equal(floor!.epoch, 3)
  assert.equal(first.floorY, 0)
  assert.deepEqual(scene.counts(), { planes: 2, meshes: 0, volumes: 0 })
  world.tick(scene, 3)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.id), ['plane-t-1', 'plane-t-2'], 'the same objects keep their ids')
  assert.notEqual(scene.snapshot(), scene.snapshot(), 'a fresh copy each time')
})

test('the orientation a runtime does not give is read from the normal, and the ceiling and floor heights come from the tags', () => {
  const world = new World()
  world.plane('floor', { position: { x: 0, y: 0.02, z: 0 }, rotation: IDENTITY }, [[-1, -1], [1, -1], [1, 1], [-1, 1]])
  world.plane('ceiling', { position: { x: 0, y: 2.6, z: 0 }, rotation: FACING_DOWN }, [[-1, -1], [1, -1], [1, 1], [-1, 1]])
  world.plane(undefined, { position: { x: 0, y: 1, z: -2 }, rotation: FACING_PLUS_Z }, [[-1, -1], [1, -1], [1, 1], [-1, 1]])
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  const snap = scene.snapshot()
  assert.deepEqual(snap.planes.map((p) => p.orientation), ['horizontal', 'horizontal', 'vertical'])
  assert.equal(snap.planes[2]!.semanticLabel, null, 'no label is no tag, not a guess')
  assert.ok(near(snap.floorY!, 0.02))
  assert.ok(near(snap.ceilingY!, 2.6))
})

test('the floor of an unlabelled room is its lowest plane facing up', () => {
  const world = new World()
  world.plane(undefined, { position: { x: 0, y: 0.75, z: -1 }, rotation: IDENTITY }, [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], 'horizontal')
  world.plane(undefined, { position: { x: 0, y: -0.01, z: 0 }, rotation: IDENTITY }, [[-2, -2], [2, -2], [2, 2], [-2, 2]], 'horizontal')
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  assert.ok(near(floorYOf(scene.snapshot().planes)!, -0.01))
})

test('a polygon is copied when lastChangedTime moves, and not otherwise; a closing vertex is dropped', () => {
  const world = new World()
  const plane = world.plane('table', { position: { x: 0, y: 0.7, z: -1 }, rotation: IDENTITY }, [[-0.5, -0.4], [0.5, -0.4], [0.5, 0.4], [-0.5, 0.4], [-0.5, -0.4]], 'horizontal')
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  assert.equal(scene.snapshot().planes[0]!.polygon.length, 4, 'the repeated first vertex is not kept')
  plane.polygon[1] = point(9, -0.4)
  world.tick(scene)
  assert.equal(scene.snapshot().planes[0]!.polygon[1]![0], 0.5, 'unchanged lastChangedTime: the copy stands')
  plane.lastChangedTime = 11
  world.tick(scene)
  assert.equal(scene.snapshot().planes[0]!.polygon[1]![0], 9)
  assert.equal(scene.snapshot().planes[0]!.lastChangedTime, 11)
})

test('reads are at most one a read interval; a pose change under 1 cm is jitter', () => {
  const world = new World()
  const { floor } = room(world)
  const scene = new WebXRScene(session(), { ...quiet, readEveryMs: 100 })
  world.tick(scene)
  world.poses.set(floor.planeSpace, { position: { x: 0, y: 0.5, z: 0 }, rotation: IDENTITY })
  world.tick(scene, 0, 40)
  assert.equal(scene.snapshot().planes[0]!.pose.position.y, 0, 'a frame 40 ms later is not read')
  world.tick(scene, 0, 80)
  assert.equal(scene.snapshot().planes[0]!.pose.position.y, 0.5)
  world.poses.set(floor.planeSpace, { position: { x: 0, y: 0.505, z: 0 }, rotation: IDENTITY })
  world.tick(scene)
  assert.equal(scene.snapshot().planes[0]!.pose.position.y, 0.5, '5 mm is jitter')
})

test('a plane the browser stops reporting is kept; the same object coming back is the same plane', () => {
  const world = new World()
  const { floor, wall } = room(world)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  world.planes = [floor]
  world.tick(scene)
  assert.equal(scene.snapshot().planes.length, 2, 'the scan keeps what was seen')
  world.planes = [floor, wall]
  world.tick(scene)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.id), ['plane-t-1', 'plane-t-2'])
})

test('a plane that cannot be located is left out until it can; one whose pose throws does not stop the others', (t) => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.join(' ')) })
  const world = new World()
  const { floor, wall } = room(world)
  world.poses.set(wall.planeSpace, null)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.semanticLabel), ['floor'])
  assert.equal(scene.counts().planes, 1)
  world.poses.set(wall.planeSpace, { position: { x: 0, y: 1.25, z: -2.5 }, rotation: FACING_PLUS_Z })
  world.poses.set(floor.planeSpace, 'throw')
  world.tick(scene)
  world.tick(scene)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.semanticLabel), ['floor', 'wall'], 'the floor keeps its last pose, the wall arrives')
  assert.equal(warnings.filter((w) => w.includes('plane could not be read')).length, 1, 'said once')
})

// ─── Meshes and volumes ─────────────────────────────────────────────────────

test('meshes: bounds and counts; geometry in the scan frame on request; a labelled object mesh is also a volume with the same id', () => {
  const world = new World()
  world.box('couch', { position: { x: 1, y: 0.4, z: -2 }, rotation: IDENTITY }, { x: 2, y: 0.8, z: 0.9 })
  world.box('global mesh', { position: { x: 0, y: 1.25, z: 0 }, rotation: IDENTITY }, { x: 4, y: 2.5, z: 5 })
  world.box('wall', { position: { x: 0, y: 1.25, z: -2.5 }, rotation: IDENTITY }, { x: 4, y: 2.5, z: 0.1 })
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene, 2)
  const snap = scene.snapshot()
  assert.deepEqual(snap.meshes.map((m) => [m.id, m.semanticLabel, m.rawSemanticLabel]), [
    ['mesh-t-1', 'sofa', 'couch'],
    ['mesh-t-2', null, 'global mesh'],
    ['mesh-t-3', 'wall', 'wall'],
  ])
  // Float32 vertices, so to float precision.
  const { min, max } = snap.meshes[0]!.boundsLocal
  assert.ok(near(min.x, -1) && near(min.y, -0.4) && near(min.z, -0.45) && near(max.x, 1) && near(max.y, 0.4) && near(max.z, 0.45), JSON.stringify({ min, max }))
  assert.equal(snap.meshes[0]!.vertexCount, 8)
  assert.equal(snap.meshes[0]!.triangleCount, 12)
  assert.equal(snap.volumes.length, 1, 'the room mesh and structure are not volumes')
  const couch = snap.volumes[0]!
  assert.equal(couch.id, 'mesh-t-1', 'a volume and its mesh share the scene object\'s id')
  assert.equal(couch.semanticLabel, 'sofa')
  assert.ok(near(couch.center.x, 1) && near(couch.center.y, 0.4) && near(couch.center.z, -2))
  assert.ok(near(couch.size.x, 2) && near(couch.size.y, 0.8) && near(couch.size.z, 0.9))
  assert.equal(couch.epoch, 2)
  assert.deepEqual(scene.counts(), { planes: 0, meshes: 3, volumes: 1 })
  const geometry = scene.meshGeometry('mesh-t-1')
  assert.ok(geometry)
  assert.equal(geometry.indices.length, 36)
  // The first corner (-1, -0.4, -0.45) in the mesh's frame is (0, 0, -2.45) in the scan frame.
  assert.ok(near(geometry.positions[0]!, 0) && near(geometry.positions[1]!, 0) && near(geometry.positions[2]!, -2.45))
  assert.equal(scene.meshGeometry('mesh-t-1'), geometry, 'made once for a pose')
  assert.equal(scene.meshGeometry('nothing'), null)
})

test('a mesh whose own frame has +Z up still gives an upright volume of the right size', () => {
  const world = new World()
  // Local +Z turned to world +Y (a turn of -90° about X): the box is 2 × 0.9 across and 0.8 high in the world.
  const zUp: Quat = { x: -S, y: 0, z: 0, w: S }
  world.box('table', { position: { x: 0, y: 0.4, z: -1 }, rotation: zUp }, { x: 2, y: 0.9, z: 0.8 })
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  const volume = scene.snapshot().volumes[0]!
  assert.ok(near(volume.size.x, 2) && near(volume.size.y, 0.8) && near(volume.size.z, 0.9), JSON.stringify(volume.size))
  // Upright: the rotation is a turn about +Y only.
  assert.ok(near(volume.rotation.x, 0) && near(volume.rotation.z, 0), JSON.stringify(volume.rotation))
})

test('mesh geometry is kept up to the vertex budget; a mesh past it keeps its bounds and gives none', (t) => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.join(' ')) })
  assert.equal(MAX_KEPT_MESH_VERTICES, 200_000)
  const world = new World()
  world.box('bed', { position: { x: 0, y: 0.3, z: -1 }, rotation: IDENTITY }, { x: 2, y: 0.6, z: 1.6 })
  world.box('table', { position: { x: 1, y: 0.4, z: -1 }, rotation: IDENTITY }, { x: 1, y: 0.8, z: 1 })
  const scene = new WebXRScene(session(), { ...quiet, maxKeptVertices: 12 })
  world.tick(scene)
  assert.ok(scene.meshGeometry('mesh-t-1'))
  assert.equal(scene.meshGeometry('mesh-t-2'), null)
  assert.deepEqual(scene.counts(), { planes: 0, meshes: 2, volumes: 2 }, 'its bounds still make it a mesh and a volume')
  assert.ok(warnings.some((w) => w.includes('past the 12-vertex budget')))
})

test('a mesh whose indices run past its vertices keeps its bounds only', (t) => {
  t.mock.method(console, 'warn', () => {})
  const world = new World()
  const mesh = world.box('lamp', { position: { x: 0, y: 0.8, z: -1 }, rotation: IDENTITY }, { x: 0.4, y: 1.6, z: 0.4 })
  mesh.indices = new Uint32Array([0, 1, 99])
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  assert.equal(scene.meshGeometry('mesh-t-1'), null)
  assert.equal(scene.snapshot().meshes[0]!.triangleCount, 0)
  assert.equal(scene.snapshot().volumes.length, 1)
})

test('a runtime granted plane-detection only: planes without meshes', () => {
  const world = new World()
  room(world)
  world.box('couch', { position: { x: 0, y: 0.4, z: -1 }, rotation: IDENTITY }, { x: 2, y: 0.8, z: 0.9 })
  world.noMeshes = true
  const scene = new WebXRScene(session({ enabledFeatures: ['plane-detection'] }), quiet)
  world.tick(scene)
  assert.deepEqual(scene.counts(), { planes: 2, meshes: 0, volumes: 0 })
  assert.equal(scene.usable, true)
})

// ─── Listeners ──────────────────────────────────────────────────────────────

test('listeners hear of a change once, out of the frame, and nothing of a frame that changed nothing', async () => {
  const world = new World()
  const { floor } = room(world)
  const scene = new WebXRScene(session(), quiet)
  let heard = 0
  const off = scene.onChange(() => { heard++ })
  world.tick(scene)
  assert.equal(heard, 0, 'not inside the XR frame')
  await settle()
  assert.equal(heard, 1)
  world.tick(scene)
  await settle()
  assert.equal(heard, 1, 'an unchanged frame is not news')
  floor.lastChangedTime = 99
  world.tick(scene)
  await settle()
  assert.equal(heard, 2)
  off()
  floor.lastChangedTime = 100
  world.tick(scene)
  await settle()
  assert.equal(heard, 2, 'unsubscribed')
})

test('a listener that throws does not stop the others', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const world = new World()
  room(world)
  const scene = new WebXRScene(session(), quiet)
  let heard = 0
  scene.onChange(() => { throw new Error('boom') })
  scene.onChange(() => { heard++ })
  world.tick(scene)
  await settle()
  assert.equal(heard, 1)
})

// ─── Room setup ─────────────────────────────────────────────────────────────

test('room setup: offered when the runtime has it, never started by a frame, asked once, and what it replaced goes', async () => {
  const world = new World()
  const { floor, wall } = room(world)
  let asked = 0
  let finish: () => void = () => {}
  const s = session({ initiateRoomCapture: () => { asked++; return new Promise<void>((resolve) => { finish = resolve }) } })
  const scene = new WebXRScene(s, { ...quiet, roomSetupRefusalWindowMs: 5 })
  for (let i = 0; i < 5; i++) world.tick(scene)
  assert.equal(asked, 0, 'frames never start it')
  assert.equal(scene.roomSetupAvailable, true)
  assert.deepEqual(scene.snapshot().roomSetup, { offered: true, started: false })
  assert.equal(await scene.startRoomSetup(), true, 'not refused within the window: started')
  assert.equal(asked, 1)
  assert.equal(scene.roomSetupAvailable, false, 'once per session')
  assert.equal(await scene.startRoomSetup(), false)
  assert.equal(asked, 1)
  assert.deepEqual(scene.snapshot().roomSetup, { offered: true, started: true })
  // The person redoes the room: the browser lists a new floor, and no longer the old floor or the wall.
  finish()
  await settle()
  world.planes = []
  const newFloor = world.plane('floor', { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY }, [[-3, -3], [3, -3], [3, 3], [-3, 3]], 'horizontal')
  world.tick(scene)
  const ids = scene.snapshot().planes.map((p) => p.id)
  assert.deepEqual(ids, ['plane-t-3'], 'the planes it replaced are gone')
  void floor
  void wall
  void newFloor
})

test('a refused room setup answers false, and a runtime without one offers none', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const refusing = new WebXRScene(session({ initiateRoomCapture: () => Promise.reject(Object.assign(new Error('no'), { name: 'NotSupportedError' })) }), { ...quiet, roomSetupRefusalWindowMs: 50 })
  assert.equal(await refusing.startRoomSetup(), false)
  const throwing = new WebXRScene(session({ initiateRoomCapture: () => { throw new Error('sync') } }), quiet)
  assert.equal(await throwing.startRoomSetup(), false)
  const none = new WebXRScene(session(), quiet)
  assert.equal(none.roomSetupAvailable, false)
  assert.equal(await none.startRoomSetup(), false)
  assert.deepEqual(none.snapshot().roomSetup, { offered: false, started: false })
})

// ─── Points, the end ────────────────────────────────────────────────────────

test('points for the point cloud: over the planes and meshes, once per change, again after a frame shift, never past the cap', () => {
  const world = new World()
  const { floor } = room(world)
  world.box('couch', { position: { x: 1, y: 0.4, z: -2 }, rotation: IDENTITY }, { x: 2, y: 0.8, z: 0.9 })
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  const first = scene.samplePoints(10_000)
  assert.ok(first.length > 100, `${first.length} points`)
  const onFloor = first.filter((p) => near(p.y, 0))
  assert.ok(onFloor.length > 50 && onFloor.every((p) => Math.abs(p.x) <= 2 && Math.abs(p.z) <= 2.5), 'the floor\'s points are on it')
  assert.ok(first.some((p) => near(p.z, -2.5)), 'the wall gives points too')
  assert.ok(first.some((p) => near(p.y, 0.8) && p.x > 0), 'and the couch mesh')
  assert.deepEqual(scene.samplePoints(10_000), [], 'nothing changed, nothing more')
  floor.lastChangedTime = 50
  world.tick(scene)
  assert.ok(scene.samplePoints(10_000).length > 0, 'the floor changed')
  scene.resample()
  const limited = scene.samplePoints(20)
  assert.equal(limited.length, 20)
  const rest = scene.samplePoints(10_000)
  assert.equal(limited.length + rest.length, first.length, 'what the cap held back comes next')
})

test('after the session ends nothing is read and room setup is gone, and what was seen stays', () => {
  const world = new World()
  const { floor } = room(world)
  const scene = new WebXRScene(session({ initiateRoomCapture: async () => undefined }), quiet)
  world.tick(scene)
  scene.end()
  world.poses.set(floor.planeSpace, { position: { x: 0, y: 3, z: 0 }, rotation: IDENTITY })
  world.tick(scene)
  assert.equal(scene.snapshot().planes[0]!.pose.position.y, 0)
  assert.equal(scene.counts().planes, 2)
  assert.equal(scene.roomSetupAvailable, false)
  assert.equal(scene.usable, true, 'still the scan\'s room')
  scene.dispose()
  assert.equal(scene.usable, false)
})

test('a replacement XRPlane removes only its absent structural duplicate in the same epoch', () => {
  const world = new World()
  const { floor } = room(world)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  world.planes = []
  world.tick(scene)
  assert.equal(scene.counts().planes, 2, 'temporary loss retains both surfaces')
  const replacement = world.plane('floor', { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY },
    [[2, -2.5], [-2, -2.5], [-2, 2.5], [2, 2.5]])
  world.tick(scene)
  assert.deepEqual(scene.snapshot().planes.map(p => p.semanticLabel).sort(), ['floor', 'wall'])
  world.planes = [floor]
  world.tick(scene)
  assert.equal(scene.counts().planes, 2, 'a retired object can return in place of its successor')
  world.planes = []
  world.poses.set(replacement.planeSpace, { position: { x: 4, y: 0, z: 0 }, rotation: IDENTITY })
  world.planes.push(replacement)
  world.tick(scene)
  assert.equal(scene.counts().planes, 3, 'a neighbouring floor of identical size survives')
  assert.equal(scene.snapshot().planes.reduce((sum, p) => sum + (p.semanticLabel === 'floor' ? p.areaM2 : 0), 0), 40)
})

test('a frame shift immediately retires stale geometry and overflow, even with reused objects and no pose', () => {
  const world = new World()
  const { floor } = room(world)
  const mesh = world.box('chair', { position: { x: 1, y: 1, z: 0 }, rotation: IDENTITY }, { x: 1, y: 1, z: 1 })
  const scene = new WebXRScene(session(), { ...quiet, maxKeptVertices: 8 })
  world.tick(scene, 2)
  const oldId = scene.snapshot().meshes[0]!.id
  assert.equal(scene.samplePoints(1).length, 1)
  scene.resample(3)
  assert.deepEqual(scene.counts(), { planes: 0, meshes: 0, volumes: 0 })
  assert.equal(scene.meshGeometry(oldId), null)
  assert.deepEqual(scene.samplePoints(100), [])
  world.planes = [floor]
  world.poses.set(floor.planeSpace, null)
  world.poses.set(mesh.meshSpace, null)
  world.tick(scene, 3, 1)
  assert.equal(scene.counts().planes + scene.counts().meshes, 0)
  for (const space of [floor.planeSpace, mesh.meshSpace]) {
    world.poses.set(space, { position: { x: 10, y: 0, z: 0 }, rotation: IDENTITY })
  }
  world.tick(scene, 3)
  const snapshot = scene.snapshot()
  assert.deepEqual(snapshot.planes.map(p => p.epoch), [3])
  assert.deepEqual(snapshot.meshes.map(m => m.epoch), [3])
  assert.ok(scene.meshGeometry(snapshot.meshes[0]!.id), 'mesh budget is recovered')
  assert.ok(scene.samplePoints(100).every(p => p.x >= 8))
})

test('a new frame epoch is read immediately and never includes absent planes from the preceding epoch', () => {
  const world = new World()
  room(world)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene, 7)
  world.planes = []
  room(world)
  world.tick(scene, 8, 1)
  assert.deepEqual(scene.snapshot().planes.map(p => p.epoch), [8, 8])
})

test('a replacement floor may overlap the old identity for a frame before it disappears', () => {
  const world = new World()
  const { floor } = room(world)
  const scene = new WebXRScene(session(), quiet)
  world.tick(scene)
  world.plane('floor', { position: { x: 0, y: 0.003, z: 0 }, rotation: IDENTITY },
    [[-2, -2.5], [2, -2.5], [2, 2.5], [-2, 2.5]])
  world.tick(scene)
  assert.equal(scene.counts().planes, 2, 'the panel counts one floor and one wall during the overlap')
  assert.deepEqual(scene.snapshot().planes.map(p => p.semanticLabel).sort(), ['floor', 'wall'])
  world.planes = world.planes.filter(plane => plane !== floor)
  world.tick(scene)
  assert.deepEqual(scene.snapshot().planes.map(p => p.semanticLabel).sort(), ['floor', 'wall'])
})
