/**
 * The 1:1 map plane (G26, WP-13): basemap tiles drawn as textured quads on the Place floor, at true scale about the Place's
 * georeference origin, under the scans of the editor's 3D view and of the headset editor. With no basemap it is a metric grid
 * along true north and east and a north arrow at the origin. The desktop editor has a metre grid of its own: there it is only
 * the arrow.
 *
 * Everything this decides is src/viewer/map-plane-model.ts's, which is tested without a page (wp-geo-map-plane.test.ts):
 * which frame the plane is in, each tile's exact corners and its picture's corners on them, which tiles a view shows and
 * when to choose them again, how many are asked for at once, which textures stay (never more than `MAP_PLANE_MAX_TILES`)
 * and which older tiles fill in while new ones load. This file only makes the meshes and the textures, asks for the images,
 * and gives back the GPU memory of every tile it drops.
 *
 * The plane is never in the way of the editor's tools: its meshes and lines have no `raycast`, so a pick, a measurement or a
 * new object goes through it to what is under the pointer, as it would through the ground.
 */
import * as THREE from 'three'
// A failed tile of the Scan server's own route is asked for once more after the 2D maps' delay, which says why.
import { TILE_RETRY_MS } from '../geo/basemap-layer.ts'
import { TILE_REFERRER_POLICY } from '../geo/tile-source.ts'
import { MAP_PLANE_MAX_TILES, type TileId } from './map-plane-math.ts'
import {
  gridStepM,
  MAP_PLANE_DEFAULT_OPACITY,
  MAP_PLANE_DROP_M,
  MAP_PLANE_RADIUS_M,
  metricGridLines,
  northArrow,
  planeOpacity,
  SelectionClock,
  selectPlaneTiles,
  staleToKeep,
  tileKey,
  tileOfKey,
  TileLru,
  TileQueue,
  tileQuad,
  type MapPlaneSetup,
  type ViewPose,
} from './map-plane-model.ts'

/** How the plane asks for tiles: the basemap that passed its check (`PlaneBasemap`, map-plane-model.ts). */
export interface MapPlaneTileSource {
  /** A tile's address as it is to be asked for now: with the URL token the page holds now, when its tiles carry one. */
  url(tile: TileId): string
  /** Draws a tile that is no picture (a vector basemap), in place of loading `url`. */
  draw?(tile: TileId): Promise<TexImageSource>
  /** The images' CORS mode (`TileAccess.crossOrigin`, src/geo/tile-access.ts). */
  crossOrigin: 'anonymous' | 'use-credentials'
  /** The deepest zoom there are tiles for. */
  maxZoom: number
  /** Whether a failed tile is asked for once more: the Scan server's own tile route, which may refuse a burst for a moment. */
  retry: boolean
  /** What each tile's picture is multiplied by: a grey darkens a bright street map to suit a dark view. White when not given. */
  tint?: number
  /** A tile drew. */
  loaded(): void
  /** A tile did not load, after its one retry where it has one. */
  failed(): void
}

/** A view of the plane: a camera in the coordinates of the plane's parent, and the picture's shape. */
export interface MapPlaneView {
  camera: THREE.Camera
  fovYDeg: number
  aspect: number
  heightPx: number
  farM?: number
}

/** One image request, and how to stop it. */
export interface TileImageLoad {
  image: Promise<TexImageSource>
  cancel(): void
}

export type TileImageLoader = (url: string, crossOrigin: 'anonymous' | 'use-credentials') => TileImageLoad

/**
 * Loads a tile as an image, as the 2D maps' tile layer does: in CORS mode with the basemap's credentials, and with the Referer
 * policy the tile hosts ask for (`TILE_REFERRER_POLICY`). Cancelling takes the address away, which stops the request.
 */
export function loadTileImage(url: string, crossOrigin: 'anonymous' | 'use-credentials'): TileImageLoad {
  const image = new Image()
  image.crossOrigin = crossOrigin
  image.referrerPolicy = TILE_REFERRER_POLICY
  image.decoding = 'async'
  const loaded = new Promise<TexImageSource>((resolve, reject) => {
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The tile did not load.'))
  })
  image.src = url
  return {
    image: loaded,
    cancel: () => {
      image.onload = null
      image.onerror = null
      image.removeAttribute('src')
    },
  }
}

interface PlaneTile {
  tile: TileId
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  texture: THREE.Texture
}

/** Picks go through the plane: it is the ground's picture, not a thing in the Place. */
function unpickable<T extends THREE.Object3D>(object: T): T {
  object.raycast = () => undefined
  return object
}

const GRID_COLOR = 0x8b9bb0
const ARROW_COLOR = 0xffd166

export class MapPlane {
  /** Add this to the scene: everything the plane draws hangs under it, `MAP_PLANE_DROP_M` under the floor. */
  readonly group = new THREE.Group()
  private readonly tilesGroup = new THREE.Group()
  private readonly gridGroup = new THREE.Group()
  private setup: MapPlaneSetup | null = null
  private source: MapPlaneTileSource | null = null
  private readonly cache = new TileLru<PlaneTile>(MAP_PLANE_MAX_TILES)
  private readonly queue = new TileQueue()
  private readonly loads = new Map<string, TileImageLoad>()
  private readonly retried = new Set<string>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private selection: TileId[] = []
  private readonly clock = new SelectionClock()
  private opacity = MAP_PLANE_DEFAULT_OPACITY
  private gridStep = 0
  /** Bumped whenever the tiles held stop being the plane's (a new Place or basemap), so a late image is dropped. */
  private generation = 0
  private readonly loadImage: TileImageLoader
  private readonly anisotropy: number
  private readonly gridLines: boolean
  private readonly position = new THREE.Vector3()
  private readonly quaternion = new THREE.Quaternion()
  /** The basemap's credit on the floor ahead of the viewer, in a headset session (`setCredit`). */
  private readonly creditPivot = new THREE.Group()
  private credit: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null
  private creditText: string | null = null

  /** `gridLines`: false where the view has a metre grid of its own, so with no basemap only the north arrow is drawn. */
  constructor(options: { anisotropy?: number; loadImage?: TileImageLoader; gridLines?: boolean } = {}) {
    this.gridLines = options.gridLines ?? true
    this.loadImage = options.loadImage ?? loadTileImage
    this.anisotropy = Math.max(1, options.anisotropy ?? 1)
    this.group.name = 'Map plane'
    // A view mode draws the scans' surfaces its own way, never the map (SceneEditor.setMode).
    this.group.userData['overView'] = true
    this.group.position.y = -MAP_PLANE_DROP_M
    this.group.visible = false
    this.tilesGroup.name = 'Map tiles'
    this.gridGroup.name = 'Map grid'
    this.creditPivot.name = 'Map credit'
    this.group.add(this.tilesGroup, this.gridGroup, this.creditPivot)
  }

  /**
   * The basemap's credit drawn on the floor a little ahead of the viewer, or null for none. A headset session shows no page, so
   * the credit the page shows beside the map (map-plane-panel.ts) is drawn here while tiles are, as the tile licences ask.
   */
  setCredit(text: string | null): void {
    if (text === this.creditText) return
    this.creditText = text
    if (this.credit) {
      this.credit.removeFromParent()
      this.credit.geometry.dispose()
      this.credit.material.map?.dispose()
      this.credit.material.dispose()
      this.credit = null
    }
    if (!text || typeof document === 'undefined') return
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 96
    const context = canvas.getContext('2d')
    if (context) {
      context.fillStyle = 'rgba(4, 22, 32, 0.8)'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = '#eff0f0'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      const fontOf = (px: number): string => `600 ${px}px "Avenir Next", "Helvetica Neue", Arial, sans-serif`
      let size = 44
      context.font = fontOf(size)
      // A long credit is set smaller rather than cut: every name in it is owed.
      while (context.measureText(text).width > canvas.width - 40 && size > 16) {
        size -= 2
        context.font = fontOf(size)
      }
      context.fillText(text, canvas.width / 2, canvas.height / 2)
    }
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const mesh = unpickable(new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.15),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
    ))
    // Flat on the floor, its top away from the viewer, a centimetre above the floor so a scan's own floor does not hide it.
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = MAP_PLANE_DROP_M + 0.01
    this.credit = mesh
    this.creditPivot.add(mesh)
  }

  /** Keeps the credit 1.2 m ahead of the viewer on the floor, facing them. */
  private placeCredit(): void {
    if (!this.credit) return
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quaternion)
    const length = Math.hypot(forward.x, forward.z)
    if (!(length > 1e-6)) return
    this.creditPivot.position.set(this.position.x + (forward.x / length) * 1.2, 0, this.position.z + (forward.z / length) * 1.2)
    this.creditPivot.rotation.set(0, Math.atan2(-forward.x, -forward.z), 0)
  }

  /** Whether any tile is on screen: the basemap's credit must be shown whenever one is. */
  get drawingTiles(): boolean {
    return this.group.visible && this.source !== null && this.tilesGroup.children.some((child) => child.visible)
  }

  /** The tiles the last view asked for, nearest first. */
  get selected(): readonly TileId[] {
    return this.selection
  }

  /** A new Place, or none: the tiles of the last one go, and the grid is drawn again in the new frame. */
  setSetup(setup: MapPlaneSetup | null): void {
    this.setup = setup
    this.dropTiles()
    this.gridStep = 0
    this.clearGrid()
  }

  /** The basemap that passed its check, or null for none: the grid is drawn instead. */
  setSource(source: MapPlaneTileSource | null): void {
    if (source === this.source) return
    this.source = source
    this.dropTiles()
    this.gridGroup.visible = source === null
  }

  setVisible(on: boolean): void {
    if (this.group.visible === on) return
    this.group.visible = on
    // Nothing is asked for while the plane is hidden; shown again, it chooses for the view it is shown in.
    if (on) this.clock.invalidate()
    else this.cancelLoads()
  }

  get visible(): boolean {
    return this.group.visible
  }

  setOpacity(value: number): void {
    this.opacity = planeOpacity(value)
    for (const key of this.cache.keys()) this.paint(this.cache.peek(key)!, false)
    this.paintStale()
    for (const child of this.gridGroup.children) {
      const material = (child as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>).material
      material.opacity = this.opacity * (child.name === 'Map north arrow' ? 1 : 0.45)
    }
  }

  /** Draws the plane for a view: the grid's step for the camera's height, and the tiles it shows, chosen when the view settles. */
  update(view: MapPlaneView, now: number): void {
    if (!this.group.visible || !this.setup) return
    view.camera.updateMatrixWorld()
    view.camera.matrixWorld.decompose(this.position, this.quaternion, new THREE.Vector3())
    this.placeCredit()
    if (this.source === null) {
      const step = gridStepM(this.position.y + MAP_PLANE_DROP_M)
      if (step !== this.gridStep) this.drawGrid(step)
      return
    }
    const pose: ViewPose = {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      rotation: { x: this.quaternion.x, y: this.quaternion.y, z: this.quaternion.z, w: this.quaternion.w },
      fovYDeg: view.fovYDeg,
      aspect: view.aspect,
      heightPx: view.heightPx,
    }
    if (this.clock.due(now, pose)) this.choose(pose, view.farM)
    this.pump()
  }

  private choose(pose: ViewPose, farM: number | undefined): void {
    const setup = this.setup
    const source = this.source
    if (!setup || !source) return
    const chosen = selectPlaneTiles(setup, { camera: pose, viewportHeightPx: pose.heightPx, farM }, { maxZoom: source.maxZoom })
    this.selection = chosen.tiles
    for (const key of this.queue.want(chosen.tiles, (k) => this.cache.has(k))) {
      this.loads.get(key)?.cancel()
      this.loads.delete(key)
    }
    // The tiles in view are the most recently used, so the store lets older ones go first.
    for (const tile of chosen.tiles) this.cache.get(tileKey(tile))
    this.paintStale()
  }

  /** Asks for the next tiles, as many as may be in flight. */
  private pump(): void {
    for (let tile = this.queue.next(); tile; tile = this.queue.next()) this.request(tile)
  }

  private request(tile: TileId): void {
    const source = this.source
    if (!source) return
    const key = tileKey(tile)
    const generation = this.generation
    const load: TileImageLoad = source.draw ? { image: source.draw(tile), cancel: () => undefined } : this.loadImage(source.url(tile), source.crossOrigin)
    this.loads.set(key, load)
    load.image.then(
      (image) => {
        if (generation !== this.generation) return
        this.loads.delete(key)
        // Dropped by a later view while it loaded: no texture is made of it.
        if (!this.queue.done(key)) return
        this.retried.delete(key)
        this.addTile(tile, image)
        source.loaded()
        this.pump()
      },
      () => {
        if (generation !== this.generation) return
        this.loads.delete(key)
        if (!this.queue.done(key)) return
        if (source.retry && !this.retried.has(key)) {
          this.retried.add(key)
          const timer = setTimeout(() => {
            this.timers.delete(timer)
            if (generation !== this.generation || this.cache.has(key) || !this.selection.some((t) => tileKey(t) === key)) return
            this.queue.again(tile)
            this.pump()
          }, TILE_RETRY_MS)
          this.timers.add(timer)
        } else {
          source.failed()
        }
        this.pump()
      },
    )
  }

  private addTile(tile: TileId, image: TexImageSource): void {
    const setup = this.setup
    if (!setup) return
    const quad = tileQuad(tile, setup.frame)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(quad.positions, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([...quad.uvs], 2))
    geometry.setIndex([...quad.index])
    geometry.computeBoundingSphere()
    const texture = new THREE.Texture(image)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = this.anisotropy
    texture.needsUpdate = true
    const material = new THREE.MeshBasicMaterial({ map: texture, color: this.source?.tint ?? 0xffffff, toneMapped: false })
    const mesh = unpickable(new THREE.Mesh(geometry, material))
    mesh.name = `Map tile ${quad.key}`
    // First of all, opaque or see-through: a splat drawn after it blends over the ground, as it should.
    mesh.renderOrder = -1
    const entry: PlaneTile = { tile, mesh, texture }
    this.paint(entry, false)
    this.tilesGroup.add(mesh)
    const keep = new Set(this.selection.map(tileKey))
    for (const [, gone] of this.cache.set(quad.key, entry, keep)) this.disposeTile(gone)
    this.paintStale()
  }

  /** Sets a tile's opacity, and pushes an older tile behind the newer ones it fills in for. */
  private paint(entry: PlaneTile, stale: boolean): void {
    const material = entry.mesh.material
    material.opacity = this.opacity
    const transparent = this.opacity < 1
    // Whether a material is see-through is in its shader (three.js defines OPAQUE for one that is not), so a change rebuilds it.
    if (material.transparent !== transparent) {
      material.transparent = transparent
      material.needsUpdate = true
    }
    material.polygonOffset = stale
    material.polygonOffsetFactor = stale ? 1 : 0
    material.polygonOffsetUnits = stale ? 4 : 0
  }

  /** Shows the tiles the view names, and the older tiles that fill in for those not loaded yet; hides the rest. */
  private paintStale(): void {
    const named = new Set(this.selection.map(tileKey))
    const cached = this.cache.keys().map(tileOfKey).filter((tile): tile is TileId => tile !== null)
    const stale = new Set(staleToKeep(this.selection, (key) => this.cache.has(key), cached))
    for (const key of this.cache.keys()) {
      const entry = this.cache.peek(key)!
      entry.mesh.visible = named.has(key) || stale.has(key)
      this.paint(entry, stale.has(key))
    }
  }

  private disposeTile(entry: PlaneTile): void {
    entry.mesh.removeFromParent()
    entry.mesh.geometry.dispose()
    entry.mesh.material.dispose()
    entry.texture.dispose()
  }

  private cancelLoads(): void {
    for (const key of this.queue.clear()) this.loads.get(key)?.cancel()
    for (const load of this.loads.values()) load.cancel()
    this.loads.clear()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.retried.clear()
  }

  /** Lets every tile go, with its GPU memory. */
  private dropTiles(): void {
    this.generation++
    this.cancelLoads()
    for (const [, entry] of this.cache.clear()) this.disposeTile(entry)
    this.selection = []
    this.clock.invalidate()
  }

  private clearGrid(): void {
    for (const child of [...this.gridGroup.children]) {
      const line = child as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
      line.removeFromParent()
      line.geometry.dispose()
      line.material.dispose()
    }
  }

  /** The grid in round metres along true north and east, `stepM` apart, and the north arrow at the origin. */
  private drawGrid(stepM: number): void {
    const setup = this.setup
    if (!setup) return
    this.clearGrid()
    this.gridStep = stepM
    if (this.gridLines) {
      const lines: number[] = []
      for (const [a, b] of metricGridLines(setup.frame, MAP_PLANE_RADIUS_M, stepM)) lines.push(a.x, 0, a.z, b.x, 0, b.z)
      const grid = new THREE.BufferGeometry()
      grid.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3))
      const gridLines = unpickable(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({ color: GRID_COLOR, transparent: true, opacity: this.opacity * 0.45 })))
      gridLines.name = 'Map metric grid'
      gridLines.renderOrder = -1
      this.gridGroup.add(gridLines)
    }
    const arrow = northArrow(setup.frame, Math.max(2, stepM * 2))
    const arrowGeometry = new THREE.BufferGeometry()
    arrowGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      arrow.tail.x, 0, arrow.tail.z, arrow.tip.x, 0, arrow.tip.z,
      arrow.tip.x, 0, arrow.tip.z, arrow.left.x, 0, arrow.left.z,
      arrow.tip.x, 0, arrow.tip.z, arrow.right.x, 0, arrow.right.z,
    ], 3))
    const arrowLines = unpickable(new THREE.LineSegments(arrowGeometry, new THREE.LineBasicMaterial({ color: ARROW_COLOR, transparent: true, opacity: this.opacity })))
    arrowLines.name = 'Map north arrow'
    arrowLines.renderOrder = -1
    this.gridGroup.add(arrowLines)
  }

  /** Takes the plane out of the scene and gives back everything it holds. */
  dispose(): void {
    this.dropTiles()
    this.clearGrid()
    this.setCredit(null)
    this.group.removeFromParent()
  }
}
