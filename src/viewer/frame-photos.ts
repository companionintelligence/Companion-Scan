/**
 * A scan's keyframe photos in the 3D view (wave 25, ticket 0003): each frame's frustum drawn from its own pinhole, its
 * photo on the frustum's far plane, and a click on a photo answered with the frame it shows.
 *
 * Before this module the editor drew a fixed 0.18 × 0.32 m square pyramid every ~n/48 frames and, apart from it, a
 * photo plane every ~n/12 frames 0.18 m out, so neither the shape nor the photo matched the camera. Here both come from
 * the frame's own pinhole (src/shared/frame-projection.ts, `frameImageCorners`): a frustum is the camera's field of
 * view cut at FRUSTUM_DEPTH_M, and its photo fills that cut exactly, so looking out from the frame's pose shows the
 * photo where the scan's geometry is.
 *
 * Everything is in the scan frame: the groups are children of the scan root, as the poses are (FrameObservation).
 *
 * Cost: every frustum is one segment list in a single LineSegments, and every frame's far plane one quad in a single
 * pick mesh, so a 500-frame session is two draw calls. Photos are drawn for at most PHOTO_PLANE_LIMIT frames, each
 * downscaled to PHOTO_TEXTURE_WIDTH pixels and only fetched the first time it is actually drawn (the layer starts
 * hidden), plus the selected frame at full size.
 */
import * as THREE from 'three'
import type { FrameObservation } from '../world/types.ts'
import { frameImageCorners, framePosed } from '../shared/frame-projection.ts'
import { showPicture } from '../shared/server-picture.ts'

/** How far in front of its camera a frustum is cut, and its photo drawn, metres. */
export const FRUSTUM_DEPTH_M = 0.25
/** At most this many photo planes per scan, spread evenly over the session. */
export const PHOTO_PLANE_LIMIT = 40
/** Width of a photo plane's texture, pixels: enough to recognise a room, small enough for a tablet's memory. */
export const PHOTO_TEXTURE_WIDTH = 256
/**
 * The Three.js layer the frustums' pick targets are on. A raycaster tests layer 0 unless told otherwise, so the editor's
 * other picks (Add object, both measure tools, object selection) never land on these invisible far planes; `pick` below
 * is the one raycast that looks at this layer. A camera draws layer 0 only, and the targets draw nothing anyway.
 */
export const FRAME_PICK_LAYER = 1

const FRUSTUM_COLOR = 0xffd54f
const SELECTED_COLOR = 0x4fc3f7

/** What a scan's frame layers are made of, and what they answer. */
export interface FrameLayers {
  frames: readonly FrameObservation[]
  /** The frustums (the 'cameraFrustums' layer), with the pick mesh inside so it follows that layer's switch. */
  frustums: THREE.Group
  /** The photo planes (the 'rgbFrames' layer). */
  photos: THREE.Group
  /** The frame whose photo or frustum the ray hits first, if the frustums are shown. */
  pick(raycaster: THREE.Raycaster): { frame: FrameObservation; distance: number } | null
  /** Outline one frame and show its photo at full size on its far plane; null clears. */
  select(frameId: string | null): void
  /** The selected frame's photo plane, for its opacity. */
  selectedPhoto(): THREE.Mesh | null
  dispose(): void
}

/** Frames that can be drawn: a whole pose and an image size. */
function drawable(frames: readonly FrameObservation[]): FrameObservation[] {
  return frames.filter((frame) => framePosed(frame) && frameImageCorners(frame, FRUSTUM_DEPTH_M) !== null)
}

function frameMatrix(frame: FrameObservation): THREE.Matrix4 {
  const { position, rotation } = frame.pose
  return new THREE.Matrix4().compose(
    new THREE.Vector3(position.x, position.y, position.z),
    new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w).normalize(),
    new THREE.Vector3(1, 1, 1),
  )
}

/** The frame's far-plane corners in the scan frame: top-left, top-right, bottom-right, bottom-left. */
function cornersInScan(frame: FrameObservation, depthM = FRUSTUM_DEPTH_M): THREE.Vector3[] {
  const matrix = frameMatrix(frame)
  return frameImageCorners(frame, depthM)!.map((c) => new THREE.Vector3(c.x, c.y, c.z).applyMatrix4(matrix))
}

/** Apex-to-corner edges and the far rectangle of each frame, as one segment list. */
function frustumSegments(frames: readonly FrameObservation[]): Float32Array {
  const out = new Float32Array(frames.length * 8 * 2 * 3)
  let i = 0
  const push = (v: THREE.Vector3) => { out[i++] = v.x; out[i++] = v.y; out[i++] = v.z }
  for (const frame of frames) {
    const apex = new THREE.Vector3(frame.pose.position.x, frame.pose.position.y, frame.pose.position.z)
    const corners = cornersInScan(frame)
    for (let k = 0; k < 4; k++) {
      push(apex); push(corners[k]!)
      push(corners[k]!); push(corners[(k + 1) % 4]!)
    }
  }
  return out
}

/** A quad on the far plane, UVs so that an image texture (flipY, the default) reads upright. */
function photoQuad(corners: readonly THREE.Vector3[]): THREE.BufferGeometry {
  const [tl, tr, br, bl] = corners as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...tl.toArray(), ...tr.toArray(), ...br.toArray(), ...bl.toArray()], 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2))
  geometry.setIndex([0, 3, 2, 0, 2, 1])
  geometry.computeBoundingSphere()
  return geometry
}

/** Every frame's far plane as two triangles of one mesh; triangle `t` belongs to frame `floor(t / 2)`. */
function pickMesh(frames: readonly FrameObservation[]): THREE.Mesh {
  const positions: number[] = []
  const index: number[] = []
  frames.forEach((frame, f) => {
    for (const corner of cornersInScan(frame)) positions.push(corner.x, corner.y, corner.z)
    const o = f * 4
    index.push(o, o + 3, o + 2, o, o + 2, o + 1)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(index)
  geometry.computeBoundingSphere()
  // Drawn into nothing (no colour, no depth): it is there to be hit, and it stays out of the way of the photos.
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false, depthWrite: false, transparent: true, opacity: 0 })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'frame pick targets'
  mesh.layers.set(FRAME_PICK_LAYER)
  return mesh
}

/**
 * Loads one image, downscaled to `width` pixels across (0 keeps its size), as a texture. Its address is asked for now,
 * when it is loaded: an app reads the whole photo for it (src/shared/server-picture.ts).
 */
async function loadPhotoTexture(photoUrl: () => Promise<string | null>, width: number): Promise<THREE.Texture> {
  const url = await photoUrl()
  if (url === null) throw new Error('the photo could not be read')
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      let texture: THREE.Texture
      if (width > 0 && image.naturalWidth > width) {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = Math.max(1, Math.round(image.naturalHeight * (width / image.naturalWidth)))
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
        texture = new THREE.CanvasTexture(canvas)
      } else {
        texture = new THREE.Texture(image)
        texture.needsUpdate = true
      }
      texture.colorSpace = THREE.SRGBColorSpace
      resolve(texture)
    }
    image.onerror = () => reject(new Error(`photo ${url} could not be read`))
    showPicture(image, url)
  })
}

/** Evenly spread indices into a list of `count`, at most `limit` of them. */
function spread(count: number, limit: number): number[] {
  if (count <= limit) return [...Array(count).keys()]
  const step = count / limit
  return [...Array(limit).keys()].map((i) => Math.floor(i * step))
}

/** A frame's photo as the browser can load it, or null when it couldn't be read. `signal` stops a read nobody waits for. */
type PhotoUrl = (rgbUrl: string, signal: AbortSignal) => Promise<string | null>

/** What stops a photo plane's fetch, for when the plane goes first. */
const photoLoads = new WeakMap<THREE.Object3D, AbortController>()

/** A photo plane whose texture is fetched the first time it is drawn. */
function lazyPhotoPlane(frame: FrameObservation, photoUrl: PhotoUrl, width: number, opacity: number, depthM = FRUSTUM_DEPTH_M): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({ color: 0x223344, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false })
  const mesh = new THREE.Mesh(photoQuad(cornersInScan(frame, depthM)), material)
  mesh.name = `photo ${frame.frameId}`
  mesh.userData['frameId'] = frame.frameId
  const loading = new AbortController()
  photoLoads.set(mesh, loading)
  let requested = false
  mesh.onBeforeRender = () => {
    if (requested) return
    requested = true
    void loadPhotoTexture(() => photoUrl(frame.rgbUrl, loading.signal), width).then((texture) => {
      if (loading.signal.aborted) { texture.dispose(); return }
      material.map = texture
      material.color.set(0xffffff)
      material.needsUpdate = true
    }).catch((error) => { if (!loading.signal.aborted) console.warn(`[frame-photos] ${frame.frameId}`, error) })
  }
  return mesh
}

function disposeMesh(mesh: THREE.Mesh | THREE.LineSegments): void {
  photoLoads.get(mesh)?.abort()
  mesh.geometry.dispose()
  const material = mesh.material as THREE.Material & { map?: THREE.Texture | null }
  material.map?.dispose()
  material.dispose()
}

/**
 * The frame layers of one scan. `photoUrl` turns a frame's `rgbUrl` into one the browser can load; it is asked when a
 * photo is first drawn. Returns null when no frame has a whole pose and an image size.
 */
export function buildFrameLayers(
  scanName: string,
  allFrames: readonly FrameObservation[],
  photoUrl: PhotoUrl,
): FrameLayers | null {
  const frames = drawable(allFrames)
  if (frames.length === 0) return null

  const frustums = new THREE.Group()
  frustums.name = `${scanName} frustums`
  const lineGeometry = new THREE.BufferGeometry()
  lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(frustumSegments(frames), 3))
  const lines = new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({ color: FRUSTUM_COLOR, transparent: true, opacity: 0.7 }))
  lines.name = `${scanName} frustum lines`
  frustums.add(lines)
  const targets = pickMesh(frames)
  frustums.add(targets)

  const photos = new THREE.Group()
  photos.name = `${scanName} photos`
  for (const i of spread(frames.length, PHOTO_PLANE_LIMIT)) {
    const frame = frames[i]!
    photos.add(lazyPhotoPlane(frame, photoUrl, PHOTO_TEXTURE_WIDTH, 0.9))
  }

  // The selected frame: a bright outline, and its photo at full size, drawn whatever the photos layer says.
  let outline: THREE.LineSegments | null = null
  let selected: THREE.Mesh | null = null
  const clearSelection = () => {
    for (const mesh of [outline, selected]) {
      if (!mesh) continue
      mesh.parent?.remove(mesh)
      disposeMesh(mesh)
    }
    outline = null
    selected = null
  }

  const raycastable = (object: THREE.Object3D): boolean => {
    for (let node: THREE.Object3D | null = object; node; node = node.parent) if (!node.visible) return false
    return true
  }

  return {
    frames,
    frustums,
    photos,
    pick(raycaster) {
      if (!raycastable(targets)) return null
      const mask = raycaster.layers.mask
      raycaster.layers.set(FRAME_PICK_LAYER)
      const hit = raycaster.intersectObject(targets, false)[0]
      raycaster.layers.mask = mask
      if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null
      const frame = frames[Math.floor(hit.faceIndex / 2)]
      return frame ? { frame, distance: hit.distance } : null
    },
    select(frameId) {
      clearSelection()
      const frame = frameId ? frames.find((candidate) => candidate.frameId === frameId) : undefined
      if (!frame) return
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(frustumSegments([frame]), 3))
      outline = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: SELECTED_COLOR, depthTest: false }))
      outline.name = `${scanName} selected frustum`
      outline.renderOrder = 10
      frustums.add(outline)
      // Just in front of the plain photo plane, so the two never fight for the same pixels.
      selected = lazyPhotoPlane(frame, photoUrl, 0, 1, FRUSTUM_DEPTH_M * 0.995)
      selected.name = `${scanName} selected photo`
      selected.renderOrder = 5
      frustums.add(selected)
    },
    selectedPhoto: () => selected,
    dispose() {
      clearSelection()
      disposeMesh(lines)
      disposeMesh(targets)
      for (const child of [...photos.children]) disposeMesh(child as THREE.Mesh)
    },
  }
}

/**
 * Where the 3D camera stands to look out of a frame: its position and orientation in the world (the scan root's
 * placement applied) and a point `lookM` ahead along its view, for the orbit controls' target.
 */
export function frameViewpoint(frame: FrameObservation, scanRoot: THREE.Object3D, lookM = 1.5): {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  target: THREE.Vector3
} {
  scanRoot.updateMatrixWorld(true)
  const world = new THREE.Matrix4().multiplyMatrices(scanRoot.matrixWorld, frameMatrix(frame))
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  world.decompose(position, quaternion, new THREE.Vector3())
  const target = new THREE.Vector3(0, 0, -lookM).applyMatrix4(world)
  return { position, quaternion, target }
}
