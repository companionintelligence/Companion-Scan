/**
 * Gaussian Splatting support via @sparkjsdev/spark.
 *
 * Renders .ply/.spz/.splat/.ksplat/.sog assets as SplatMesh objects inside
 * the existing Three.js scene — SparkRenderer hooks into the normal
 * renderer.render(scene, camera) call automatically, no render-loop changes
 * needed.
 *
 * Loading is by URL or local file. Splats reach the viewer three ways now:
 * the `splat-train` world job (Brush, `server/splat/splat_train.ts`), the
 * `person-4d-reconstruct` job's per-timestep sequence
 * (`src/viewer/splat4d-layer.ts`), and the manual URL/file panel for assets
 * exported from an external trainer (gsplat, Postshot, Polycam, etc).
 *
 * (This comment previously said there was no in-repo training pipeline and that
 * `splat-train` only recorded its inputs. That stopped being true when Brush
 * landed.)
 */
import * as THREE from 'three'
import type { SplatEdit, SplatEditSdf, SplatMesh } from '@sparkjsdev/spark'
import { apiCredentials, needsShellFetch } from '../shared/api-base.ts'

let sparkModule: typeof import('@sparkjsdev/spark') | undefined
const sparkCuts = new WeakMap<THREE.Scene, { edit: SplatEdit; plane: SplatEditSdf }>()
const pendingCuts = new WeakMap<THREE.Scene, number>()

/** Spark's shader ignores Three's clipping planes. A scene edit cuts every splat layer, including new 4D frames. */
export function setSplatCut(scene: THREE.Scene, height: number | null): void {
  const cut = sparkCuts.get(scene)
  if (height === null) {
    pendingCuts.delete(scene)
    cut?.edit.removeFromParent()
  } else if (cut) {
    cut.plane.position.y = height
    if (!cut.edit.parent) scene.add(cut.edit)
  } else {
    // Plan can open before Spark's first decode. Don't load its worker bundle just to draw an ordinary plan.
    pendingCuts.set(scene, height)
  }
}

/** Attach the compositor when the scene receives its first decoded splat. */
export function attachSparkRenderer(renderer: THREE.WebGLRenderer, scene: THREE.Scene, api = sparkModule): void {
  if (sparkCuts.has(scene)) return
  if (!api) throw new Error('Load a splat before attaching the Spark renderer')
  const spark = new api.SparkRenderer({ renderer })
  spark.name = 'spark-renderer'
  // Spark's compositor mesh draws the splats. Its own triangles are not scene geometry.
  spark.raycast = () => {}
  // Nor a surface: a view mode that gave it another material (SceneEditor.setMode) would draw that quad for every splat.
  spark.userData['overView'] = true
  scene.add(spark)
  const edit = new api.SplatEdit({ name: 'plan-splat-cut' })
  const plane = new api.SplatEditSdf({ type: api.SplatEditSdfType.PLANE, opacity: 0 })
  // The edit affects negative local Z. Rotate that half-space to positive world Y, above the plan.
  plane.rotation.x = Math.PI / 2
  edit.add(plane)
  sparkCuts.set(scene, { edit, plane })
  const pending = pendingCuts.get(scene)
  if (pending !== undefined) {
    pendingCuts.delete(scene)
    setSplatCut(scene, pending)
  }
}

export interface LoadedSplat {
  id: string
  label: string
  mesh: SplatMesh
  /**
   * Set only for a member of a 4D sequence — one timestep of a person capture.
   * Absent for an ordinary static splat, which is every other caller.
   */
  sequence?: { frameIndex: number; frameCount: number }
}

export type SplatSource =
  | { kind: 'url'; url: string }
  | { kind: 'file'; fileBytes: ArrayBuffer; fileName: string }

let nextSplatId = 0

/**
 * A splat of the Scan server's in a native shell. Spark asks for an address in a worker of its own, and the shell's
 * sign-in goes on the page's requests alone (`needsShellFetch`, src/shared/api-base.ts). So the page reads the file, and
 * Spark takes it as a stream, a piece at a time, as it reads an address. A refusal is worded as Spark words one, which
 * `isSplatAuthError` (./splat-budget.ts) reads.
 */
async function fetchSplat(url: string, address: string): Promise<{ stream: ReadableStream; streamLength: number }> {
  const response = await fetch(url, { credentials: apiCredentials(), redirect: 'error' })
  if (!response.ok) throw new Error(`Failed to fetch "${address}": ${response.status} ${response.statusText}`)
  const file = await response.blob()
  return { stream: file.stream(), streamLength: file.size }
}

/** Loads a splat and resolves once it's ready to render (or rejects on failure). */
export async function loadSplat(source: SplatSource): Promise<LoadedSplat> {
  // Ordinary geometry and measurement can start before Spark's worker bundle is needed.
  const { SplatMesh } = (sparkModule ??= await import('@sparkjsdev/spark'))
  // The list shows this: an address's query or fragment can hold a signature or a key, so neither is part of the name.
  const address = source.kind === 'url' ? source.url.split(/[?#]/)[0]! : ''
  const label = source.kind === 'url' ? (address.split('/').pop() || address) : source.fileName
  const mesh = new SplatMesh(source.kind === 'file'
    ? { fileBytes: source.fileBytes, fileName: source.fileName }
    : needsShellFetch(source.url)
      ? { ...await fetchSplat(source.url, address), fileName: label }
      : { url: source.url })
  mesh.name = `splat: ${label}`
  try {
    await mesh.initialized
  } catch (error) {
    mesh.dispose()
    throw error
  }
  return { id: `splat-${nextSplatId++}`, label, mesh }
}

/**
 * Spark treats an edit below a SplatMesh as local to that mesh. Its box SDF takes half-extents.
 * The detector and this mesh are both in the trained file's frame. Applying the scan's fit here
 * would transform the box twice. The inverse mask zeroes opacity outside the box at draw time.
 */
export function isolateSplatBox(loaded: LoadedSplat, box: THREE.Object3D, api = sparkModule): (() => void) | undefined {
  const mesh = loaded.mesh
  if (!api || !(mesh instanceof api.SplatMesh) || !mesh.editable || mesh.edits !== null) return
  const edit = new api.SplatEdit({ name: 'splat-object-preview' })
  const region = new api.SplatEditSdf({ type: api.SplatEditSdfType.BOX, invert: true, opacity: 0 })
  region.position.copy(box.position)
  region.quaternion.copy(box.quaternion)
  region.scale.copy(box.scale).multiplyScalar(0.5)
  edit.add(region)
  mesh.add(edit)
  return () => edit.removeFromParent()
}

export function disposeSplat(loaded: LoadedSplat): void {
  loaded.mesh.removeFromParent()
  loaded.mesh.dispose()
}

/**
 * A sidecar's 4x4 in ROW order (how splat-align and panoptic-lift write theirs) as a `THREE.Matrix4`, whose `set` takes
 * row order; `fromArray` takes column order, as `ScanManifest.localToWorld` is written, and would transpose it without a
 * word. The one place that reading is written down: the splat fit (./splat-layer.ts) and the panoptic marker group
 * (./panoptic-layer.ts) both use it. The caller checks the sixteen numbers first.
 */
export function matrix4FromRowMajor(m: readonly number[]): THREE.Matrix4 {
  return new THREE.Matrix4().set(
    m[0]!, m[1]!, m[2]!, m[3]!,
    m[4]!, m[5]!, m[6]!, m[7]!,
    m[8]!, m[9]!, m[10]!, m[11]!,
    m[12]!, m[13]!, m[14]!, m[15]!,
  )
}
