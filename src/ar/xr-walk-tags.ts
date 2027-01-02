import * as THREE from 'three'
import type { SceneGraphSummary, Vec3 } from '../world/types.ts'
import type { SceneMeshGeometry } from './provider.ts'
import { readWalkTags, uprightTagBox, type WalkTag } from './walk-tags.ts'

const LABELS = 12
type Geometry = (id: string) => SceneMeshGeometry | null
type Face = THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
type Wire = THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>
interface Tab {
  tag: WalkTag
  face: Face
  wire: Wire
  label: string
}

function position(v: Vec3) {
  return new THREE.Vector3(v.x, v.y, v.z)
}

/** Measured triangles write only depth. Passthrough remains visible. Each
 * eye clips the outline at its own depth, including partial occlusion. */
export function makeRoomMask(room: SceneGraphSummary, lookup: Geometry): THREE.BufferGeometry | null {
  const positions: number[] = []
  const indices: number[] = []
  for (const mesh of room.meshes) {
    const g = lookup(mesh.id)
    if (
      !g ||
      g.positions.length % 3 ||
      g.indices.length % 3 ||
      g.indices.length < 3 ||
      indices.length + g.indices.length > 450000 ||
      positions.length + g.positions.length > 450000 ||
      !g.positions.every(Number.isFinite) ||
      !g.indices.every((i) => i < g.positions.length / 3)
    )
      continue
    const base = positions.length / 3
    for (const p of g.positions) positions.push(p)
    for (const i of g.indices) indices.push(base + i)
  }
  // Structural planes are a fallback. A complete wall polygon over a detailed
  // mesh would seal its doorways. A guessed volume is never a depth mask.
  if (!indices.length)
    for (const p of room.planes.slice(0, 96)) {
      if (
        !p.outline ||
        p.outline.length < 3 ||
        p.outline.length > 256 ||
        p.outline.length !== p.polygon.length ||
        p.outline.some((v) => v.length !== 3 || !v.every(Number.isFinite)) ||
        p.polygon.some((v) => v.length !== 2 || !v.every(Number.isFinite))
      )
        continue
      const base = positions.length / 3
      const contour = p.polygon.map(([x, z]) => new THREE.Vector2(x, z))
      for (const tri of THREE.ShapeUtils.triangulateShape(contour, []))
        for (const i of tri) indices.push(base + i)
      for (const xyz of p.outline) positions.push(...xyz)
    }
  if (!indices.length) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  return geometry
}

/** One stable id per live object. Pinch and controller rays intersect the
 * actual label, not a generous cone through the object behind it. */
export class XrWalkTags {
  private tabs = new Map<string, Tab>()
  private readonly root = new THREE.Group()
  private readonly plane = new THREE.PlaneGeometry(1, 1)
  private readonly outline = new THREE.EdgesGeometry(new THREE.BoxGeometry())
  private readonly depth = new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide,
    colorWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 2,
  })
  private mask?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  private room: SceneGraphSummary | null = null
  private raycaster = new THREE.Raycaster()
  private selected: string | null = null
  private lastRead = -Infinity
  private eye = new THREE.Vector3()
  private doc: Document
  constructor(scene: THREE.Scene, doc: Document) {
    this.doc = doc
    this.root.name = 'Walk tags'
    scene.add(this.root)
  }
  private create(tag: WalkTag): Tab {
    const canvas = this.doc.createElement('canvas')
    canvas.width = 384
    canvas.height = 88
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const face = new THREE.Mesh(
      this.plane,
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
    )
    face.renderOrder = 20
    const wire = new THREE.LineSegments(
      this.outline,
      new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }),
    )
    wire.renderOrder = 18
    this.root.add(face, wire)
    return { tag, face, wire, label: '' }
  }
  private drop(t: Tab) {
    this.root.remove(t.face, t.wire)
    t.face.material.map?.dispose()
    t.face.material.dispose()
    t.wire.material.dispose()
    this.tabs.delete(t.tag.key)
    if (this.selected === t.tag.key) this.selected = null
  }
  private paint(t: Tab, hover: boolean) {
    const selected = this.selected === t.tag.key
    const name = (t.tag.highlighted ? '◎ ' : '') + t.tag.name + (t.tag.unsure ? ' ?' : '')
    const label = JSON.stringify([name, hover, selected, t.tag.unsure, t.tag.pinned])
    if (t.label === label) return
    t.label = label
    const color = t.tag.highlighted || t.tag.unsure ? '#ffca79' : '#9bf4dc'
    t.wire.material.color.set(selected ? '#ffffff' : color)
    t.wire.material.opacity = selected ? 1 : hover ? 0.84 : 0.42
    const map = t.face.material.map!
    const ctx = (map.image as HTMLCanvasElement).getContext?.('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 384, 88)
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') ctx.roundRect(4, 4, 376, 80, 27)
    else ctx.rect(4, 4, 376, 80)
    ctx.fillStyle = selected || hover ? color : '#082029'
    ctx.fill()
    ctx.lineWidth = selected || t.tag.highlighted ? 7 : 3
    ctx.strokeStyle = hover ? 'white' : color
    ctx.stroke()
    ctx.fillStyle = selected || hover ? '#082029' : color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '600 37px system-ui'
    ctx.fillText(name, 192, 44, 338)
    map.needsUpdate = true
  }
  update(eye: Vec3 | null, time: number, snapshot: () => SceneGraphSummary | null, lookup: Geometry): void {
    this.root.visible = !!eye
    if (!eye) {
      this.selected = null
      // A guide can end or tracking can reset while the tabs are hidden.
      // Re-read them before the very first visible frame after recovery.
      this.lastRead = -Infinity
      return
    }
    this.eye.copy(eye)
    if (time - this.lastRead >= 160) {
      this.lastRead = time
      const candidates = readWalkTags(this.doc)
        .map((tag) => ({ tag, d: position(tag.point).distanceTo(this.eye) }))
        .filter((v) => v.d >= 0.15 && v.d <= 10)
      const rank = (t: WalkTag) => (t.key === this.selected ? 0 : t.highlighted ? 1 : t.pinned ? 2 : t.unsure ? 4 : 3)
      candidates.sort((a, b) => rank(a.tag) - rank(b.tag) || a.d - b.d)
      const keep = new Set<string>()
      const room = candidates.length ? snapshot() : null
      if (this.room !== room) {
        if (this.mask) {
          this.root.remove(this.mask)
          this.mask.geometry.dispose()
          this.mask = undefined
        }
        this.room = room
        const geometry = room && makeRoomMask(room, lookup)
        if (geometry) {
          this.mask = new THREE.Mesh(geometry, this.depth)
          this.mask.renderOrder = -10
          this.root.add(this.mask)
        }
      }
      for (const { tag } of candidates.slice(0, LABELS)) {
        keep.add(tag.key)
        const t = this.tabs.get(tag.key) ?? this.create(tag)
        if (this.selected === tag.key && (tag.identity !== t.tag.identity || tag.name !== t.tag.name))
          this.selected = null
        this.tabs.set(tag.key, t)
        t.tag = tag
        const box = uprightTagBox(tag.box, room?.floorY)
        t.wire.visible = !!box && !tag.unsure
        if (box) {
          t.wire.position.copy(box.center)
          t.wire.quaternion.copy(box.rotation)
          t.wire.scale.copy(box.size)
        }
        t.face.position.copy(box?.center ?? tag.point)
        t.face.position.y += (box?.size.y ?? 0) / 2 + 0.11
      }
      for (const t of this.tabs.values()) if (!keep.has(t.tag.key)) this.drop(t)
    }
    for (const { face } of this.tabs.values()) {
      const width = THREE.MathUtils.clamp(this.eye.distanceTo(face.position) * 0.18, 0.16, 0.58)
      face.scale.set(width, (width * 88) / 384, 1)
      face.lookAt(this.eye)
      face.updateMatrixWorld()
    }
    this.root.visible = this.tabs.size > 0
  }
  hit(origin: THREE.Vector3, direction: THREE.Vector3, _lookup: Geometry) {
    if (!this.root.visible) return null
    this.raycaster.set(origin, direction)
    let nearest: { tab: Tab; distance: number } | null = null
    for (const tab of this.tabs.values()) {
      const h = this.raycaster.intersectObject(tab.face, false)[0]
      if (h && (!nearest || h.distance < nearest.distance)) nearest = { tab, distance: h.distance }
    }
    if (nearest && this.mask) {
      // Use the same triangles (or fallback polygons) as the depth pass. A
      // coarse wall plane may cover an open doorway in the room mesh.
      const block = this.raycaster.intersectObject(this.mask, false)[0]
      if (block && block.distance + 0.025 < nearest.distance) return null
    }
    return nearest
  }
  highlight(keys: Set<string>) {
    for (const t of this.tabs.values()) this.paint(t, keys.has(t.tag.key))
  }
  select(tag: WalkTag): string {
    // Tabs refresh at a lower rate than controller events. A deleted tag's
    // bucket can already hold an entirely different object on finger-up.
    if (!this.root.visible || !readWalkTags(this.doc).some(t =>
      t.key === tag.key && t.identity === tag.identity && t.name === tag.name)) {
      this.selected = null
      return 'Tag changed. Select it again.'
    }
    this.selected = tag.key === this.selected ? null : tag.key
    if (!this.selected) return 'Selection cleared'
    const distance = this.eye.distanceTo(position(tag.point)).toFixed(1)
    return tag.name + (tag.unsure ? ' ?' : '') + ' · ' + distance + ' m · Pinch again to clear'
  }
  selectedKey() { return this.selected ?? undefined }
  state() {
    return [...this.tabs.values()].map(({ face, tag }) => ({
      key: tag.key,
      highlighted: !!tag.highlighted,
      position: { x: face.position.x, y: face.position.y, z: face.position.z },
      selected: this.selected === tag.key,
    }))
  }
  highlightedCount(keys: readonly string[]) {
    if (!this.root.visible) return 0
    let n = 0
    // The guide can switch before the next 160 ms tag refresh.
    for (const key of keys) if (this.tabs.get(key)?.tag.highlighted) n++
    return n
  }
  dispose() {
    for (const t of this.tabs.values()) this.drop(t)
    this.mask?.geometry.dispose()
    this.depth.dispose()
    this.plane.dispose()
    this.outline.dispose()
    this.root.removeFromParent()
  }
}
