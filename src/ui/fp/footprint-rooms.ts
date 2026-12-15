/**
 * The design's canonical rooms (wave 29, docs/factory/29-footprint-redesign/0006): the Living room every screen that
 * draws one uses, 10 x 8 tiles (5 x 4 m), with the Kitchen, the Hall and the Bedroom that make Home's place plan, and
 * the scripted walk through the Living room the mockups draw at each stage. A01's drawing is the Living room
 * (./room-art.ts) and the mock pages draw the rest. A real walk's tiles come from src/capture/footprint-tiles.ts.
 *
 * The numbers are the design kit's (`footprint.js`), in tiles: x to the right, y down, from the room's top left.
 */
import { gapDirection, type GapDirection, type PlanXY, type TileState } from '../../capture/footprint-tiles.ts'
import type { FootprintRoom, FootprintThing, PlacedRoom } from './footprint.ts'

/** A room as the kit writes it: its final tiles as lists, its walk and its things. */
interface RoomData {
  id: string
  name: string
  cols: number
  rows: number
  /** Tiles never seen: corners and holes. */
  unseen: ReadonlyArray<PlanXY>
  /** Tiles seen a little. */
  little: ReadonlyArray<PlanXY>
  label: PlanXY
  path?: ReadonlyArray<PlanXY>
  walls: ReadonlyArray<readonly [number, number, number, number]>
  things: ReadonlyArray<FootprintThing>
}

const LIVING: RoomData = {
  id: 'living',
  name: 'Living room',
  cols: 10,
  rows: 8,
  // The four corners and the hole behind the desk.
  unseen: [[0, 0], [9, 0], [0, 7], [9, 7], [4, 3]],
  // By the window, behind the curtain.
  little: [[7, 0], [8, 0]],
  label: [3.1, 2.0],
  // The walk: starts by the hall door facing up, goes along the walls and ends right of the desk.
  path: [[6.2, 6.9], [8.3, 6.4], [8.6, 4.0], [8.3, 1.6], [5.8, 1.2], [3.0, 1.3], [1.5, 1.9],
    [1.3, 4.0], [1.6, 6.3], [3.8, 6.6], [4.4, 5.3], [6.4, 4.6]],
  // Floor plan walls (A21): the right wall above the door to the Hall is 3.4 m.
  walls: [[0, 0, 10, 0], [0, 0, 0, 8], [0, 8, 10, 8], [10, 0, 10, 6.8]],
  // The curtain was named from a photo and its spot wasn't found, so it is never a dot.
  things: [
    { id: 'tv', name: 'TV', ar: 'tv', x: 2.0, y: 0.55, size: 9 },
    { id: 'desk', name: 'Desk', ar: 'desk', x: 4.6, y: 4.35, size: 9 },
    { id: 'lamp', name: 'Lamp', ar: 'lamp', x: 9.4, y: 2.6, size: 8 },
    { id: 'rug', name: 'Rug', ar: 'rug', x: 2.5, y: 5.7, size: 9 },
    { id: 'cabinet', name: 'Cabinet', ar: 'cabinet', x: 5.0, y: 7.4, size: 9 },
    { id: 'sofa', name: 'Sofa', ar: 'sofa', x: 0.75, y: 3.7, size: 7 },
    { id: 'bookshelf', name: 'Bookshelf', ar: 'bookshelf', x: 6.7, y: 0.5, size: 6 },
    { id: 'armchair', name: 'Armchair', ar: 'armchair', x: 7.5, y: 5.3, size: 6 },
    { id: 'coffeetable', name: 'Coffee table', ar: 'coffee table', x: 2.6, y: 3.4, size: 5 },
    { id: 'sidetable', name: 'Side table', ar: 'side table', x: 8.4, y: 1.45, size: 5 },
    { id: 'wallhanging', name: 'Wall hanging', ar: 'wall hanging', x: 9.6, y: 4.9, size: 5 },
    { id: 'chair', name: 'Chair', ar: 'chair', x: 5.6, y: 5.1, size: 4 },
    { id: 'plant', name: 'Plant', ar: 'plant', x: 8.65, y: 6.6, size: 3 },
    { id: 'basket', name: 'Basket', ar: 'basket', x: 0.8, y: 6.6, size: 3 },
    { id: 'speaker', name: 'Speaker', ar: 'speaker', x: 3.35, y: 0.5, size: 2 },
    { id: 'clock', name: 'Clock', ar: 'clock', x: 5.1, y: 0.3, size: 1 },
    // The baby gym: the AI isn't sure what it is, so it is a dot with no name.
    { id: 'toy', name: 'Toy', ar: 'toy', x: 6.9, y: 2.3, size: 4, unsure: true },
  ],
}

const KITCHEN: RoomData = {
  id: 'kitchen',
  name: 'Kitchen',
  cols: 7,
  rows: 6,
  unseen: [[6, 0], [6, 5]],
  little: [[2, 2], [3, 2]],
  label: [3.5, 1.7],
  walls: [[0, 0, 7, 0], [0, 0, 0, 6], [0, 6, 7, 6], [7, 0, 7, 6]],
  things: [
    { id: 'fridge', name: 'Fridge', x: 0.6, y: 0.7, size: 8 },
    { id: 'oven', name: 'Oven', x: 2.4, y: 0.45, size: 7 },
    { id: 'sink', name: 'Sink', x: 4.0, y: 0.45, size: 6 },
    { id: 'kettle', name: 'Kettle', x: 5.3, y: 0.5, size: 2 },
    { id: 'toaster', name: 'Toaster', x: 5.9, y: 1.4, size: 2 },
    { id: 'microwave', name: 'Microwave', x: 6.45, y: 2.3, size: 4 },
    { id: 'table', name: 'Table', x: 2.9, y: 3.4, size: 7 },
    { id: 'chair1', name: 'Chair', x: 1.6, y: 2.7, size: 3 },
    { id: 'chair2', name: 'Chair', x: 4.1, y: 3.4, size: 3 },
    { id: 'shelf', name: 'Shelf', x: 6.5, y: 4.0, size: 4 },
    { id: 'stool', name: 'Stool', x: 5.1, y: 4.9, size: 2 },
    { id: 'bin', name: 'Bin', x: 0.5, y: 5.2, size: 2 },
    { id: 'plant', name: 'Plant', x: 2.6, y: 5.5, size: 2 },
  ],
}

const HALL: RoomData = {
  id: 'hall',
  name: 'Hall',
  cols: 6,
  rows: 3,
  unseen: [],
  little: [[5, 0]],
  label: [3.0, 1.5],
  walls: [[0, 0, 6, 0], [0, 0, 0, 0.5], [0, 1.7, 0, 3], [0, 3, 6, 3], [6, 0, 6, 3]],
  things: [
    { id: 'coatrack', name: 'Coat rack', x: 0.6, y: 0.5, size: 4 },
    { id: 'shoerack', name: 'Shoe rack', x: 2.0, y: 2.5, size: 3 },
    { id: 'mirror', name: 'Mirror', x: 4.2, y: 0.4, size: 3 },
    { id: 'bench', name: 'Bench', x: 5.3, y: 2.4, size: 3 },
  ],
}

const BEDROOM: RoomData = {
  id: 'bedroom',
  name: 'Bedroom',
  cols: 8,
  rows: 7,
  unseen: [[7, 6], [0, 6]],
  little: [[4, 3], [5, 3]],
  label: [4.0, 4.6],
  walls: [[0, 0, 8, 0], [0, 0, 0, 7], [0, 7, 8, 7], [8, 0, 8, 7]],
  things: [
    { id: 'bed', name: 'Bed', x: 2.6, y: 2.4, size: 9 },
    { id: 'wardrobe', name: 'Wardrobe', x: 7.4, y: 1.0, size: 8 },
    { id: 'lamp', name: 'Lamp', x: 0.6, y: 0.6, size: 3 },
    { id: 'nightstand1', name: 'Nightstand', x: 0.6, y: 1.7, size: 3 },
    { id: 'nightstand2', name: 'Nightstand', x: 4.5, y: 0.6, size: 3 },
    { id: 'dresser', name: 'Dresser', x: 5.2, y: 6.4, size: 6 },
    { id: 'chair', name: 'Chair', x: 7.2, y: 5.3, size: 3 },
    { id: 'mirror', name: 'Mirror', x: 7.6, y: 3.3, size: 3 },
    { id: 'rug', name: 'Rug', x: 2.4, y: 5.4, size: 4 },
  ],
}

export type CanonicalRoomId = 'living' | 'kitchen' | 'hall' | 'bedroom'

const ROOMS: Readonly<Record<CanonicalRoomId, RoomData>> = { living: LIVING, kitchen: KITCHEN, hall: HALL, bedroom: BEDROOM }

/** Home's plan at one scale, in tiles: each room's top left corner. Walls are the 0.3 tile gaps between rooms. */
const PLACE: Readonly<Record<CanonicalRoomId, PlanXY>> = {
  living: [0, 0],
  kitchen: [10.3, 0],
  hall: [10.3, 6.3],
  // Where the Bedroom lands once lined up (A26 Done).
  bedroom: [2.0, 8.3],
}
/** The Bedroom while it is dragged into place (A26): x, y and degrees. */
const BEDROOM_DRAG = [3.6, 9.2, 8] as const

const has = (list: ReadonlyArray<PlanXY>, c: number, r: number): boolean => list.some(([x, y]) => x === c && y === r)

function finalState(room: RoomData, c: number, r: number): TileState {
  if (has(room.unseen, c, r)) return 'unseen'
  if (has(room.little, c, r)) return 'little'
  return 'seen'
}

/** Catmull-Rom through the walk's waypoints, `per` samples between each two. */
function smooth(points: ReadonlyArray<PlanXY>, per = 14): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]!
    const p1 = points[i]!
    const p2 = points[i + 1]!
    const p3 = points[Math.min(points.length - 1, i + 2)]!
    for (let s = 0; s < per; s++) {
      const t = s / per
      const t2 = t * t
      const t3 = t2 * t
      const at = (k: 0 | 1): number =>
        0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)
      out.push([at(0), at(1)])
    }
  }
  const last = points[points.length - 1]!
  out.push([last[0], last[1]])
  return out
}

interface Walk {
  pts: Array<[number, number]>
  end: [number, number]
  heading: [number, number]
  walked: number
}

/** The walk so far at `progress` (0 to 1 of its length): the path, where you are and the way you face. */
function walkPrefix(path: ReadonlyArray<PlanXY>, progress: number): Walk {
  const pts = smooth(path)
  const lens = [0]
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]))
  const total = lens[lens.length - 1]!
  const target = Math.max(0, Math.min(1, progress)) * total
  const prefix: Array<[number, number]> = [pts[0]!]
  let j = 1
  while (j < pts.length && lens[j]! <= target) {
    prefix.push(pts[j]!)
    j++
  }
  let end = prefix[prefix.length - 1]!
  if (j < pts.length && target > lens[j - 1]!) {
    const f = (target - lens[j - 1]!) / (lens[j]! - lens[j - 1]!)
    end = [pts[j - 1]![0] + (pts[j]![0] - pts[j - 1]![0]) * f, pts[j - 1]![1] + (pts[j]![1] - pts[j - 1]![1]) * f]
    prefix.push(end)
  }
  // The heading is the path's direction over the last half tile; at the very start the phone faces up.
  let heading: [number, number] = [0, -1]
  if (target > 0.2) {
    let back = prefix[0]!
    for (let k = prefix.length - 2; k >= 0; k--) {
      back = prefix[k]!
      if (Math.hypot(end[0] - back[0], end[1] - back[1]) > 0.5) break
    }
    const dx = end[0] - back[0]
    const dy = end[1] - back[1]
    const dl = Math.hypot(dx, dy) || 1
    heading = [dx / dl, dy / dl]
  }
  return { pts: prefix, end, heading, walked: target }
}

/** The tiles as the walk has filled them at `progress` (the kit's stand-in for a real walk's tiles). */
function tilesAt(room: RoomData, progress: number, walk: Walk | null): Array<TileState | null> {
  const { cols, rows } = room
  const st: Array<TileState | null> = new Array(cols * rows).fill(null)
  if (progress >= 1 || !walk) {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) st[r * cols + c] = finalState(room, c, r)
    return st
  }
  const grow = Math.min(1, walk.walked / 1.5)
  const R = 2.1 * grow
  const RL = R + 0.75 * grow
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = c + 0.5
      const cy = r + 0.5
      let d = Infinity
      for (const q of walk.pts) d = Math.min(d, Math.hypot(cx - q[0], cy - q[1]))
      let cov: TileState | null = d <= R ? 'seen' : d <= RL ? 'little' : null
      const fin = finalState(room, c, r)
      if (fin === 'unseen') cov = null
      if (fin === 'little' && cov === 'seen') cov = 'little'
      st[r * cols + c] = cov
    }
  }
  // Open edges: floor not seen next to seen floor. The tiles around you too.
  const yc = Math.floor(walk.end[0])
  const yr = Math.floor(walk.end[1])
  const front: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (st[r * cols + c]) continue
      let near = Math.abs(c - yc) <= 1 && Math.abs(r - yr) <= 1
      for (let dr = -1; dr <= 1 && !near; dr++) {
        for (let dc = -1; dc <= 1 && !near; dc++) {
          const nc = c + dc
          const nr = r + dr
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
          const s = st[nr * cols + nc]
          if (s === 'seen' || s === 'little') near = true
        }
      }
      if (near) front.push(r * cols + c)
    }
  }
  for (const i of front) st[i] = 'unseen'
  return st
}

/**
 * A canonical room as the walk has drawn it at `progress` (1, the default, is the finished room), with the gap the
 * coach would name. Rooms other than the Living room have no walk and are always finished.
 */
export function canonicalRoom(id: CanonicalRoomId = 'living', progress = 1): FootprintRoom & { gap: GapDirection | null } {
  const data = ROOMS[id]
  const walk = data.path ? walkPrefix(data.path, progress) : null
  const tiles = tilesAt(data, progress, walk)
  const room: FootprintRoom = {
    id: data.id,
    name: data.name,
    cols: data.cols,
    rows: data.rows,
    tiles,
    path: walk ? walk.pts : [],
    you: walk ? { x: walk.end[0], y: walk.end[1], heading: walk.heading } : null,
    things: data.things,
    walls: data.walls,
    label: data.label,
  }
  // The kit's gap: floor not yet reached counts, the room's own corners and hole don't.
  const gap = walk && progress < 1
    ? gapDirection(room, (state, c, r) => state !== 'seen' && state !== 'little' && !has(data.unseen, c, r)).dir
    : null
  return { ...room, gap }
}

/** Home's rooms on its place plan: the Living room, the Kitchen and the Hall, with the Bedroom placed or dragged. */
export function canonicalPlace(options: { rooms?: readonly CanonicalRoomId[], bedroom?: 'placed' | 'dragging' } = {}): PlacedRoom[] {
  const list: PlacedRoom[] = (options.rooms ?? ['living', 'kitchen', 'hall']).map((id) => ({
    room: canonicalRoom(id),
    x: PLACE[id][0],
    y: PLACE[id][1],
  }))
  if (options.bedroom === 'placed') list.push({ room: canonicalRoom('bedroom'), x: PLACE.bedroom[0], y: PLACE.bedroom[1] })
  if (options.bedroom === 'dragging') {
    list.push({ room: canonicalRoom('bedroom'), x: BEDROOM_DRAG[0], y: BEDROOM_DRAG[1], rot: BEDROOM_DRAG[2], drag: true })
  }
  return list
}
