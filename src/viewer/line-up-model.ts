/**
 * Line up by hand (A26 and A26b, docs/factory/29-footprint-redesign/0013): the arithmetic and the words of the line-up
 * page. A drag on the plan, a two-finger turn, Turn and Nudge each make a new placement for the scan, which the editor's
 * transform session (./stitch-tools.ts) takes as an unsaved move: only turns about the vertical and shifts across the
 * floor, so the scan's size and height stay as the editor's own rules keep them. The server's match answer becomes the
 * sheet's words.
 *
 * Up on the plan is the place's -z and right is +x, as a room's Plan. A positive yaw carries +z toward +x
 * (./transform-tools.ts `yawMatrix`), which is a counter-clockwise turn on the plan, so "15° left" is +15.
 *
 * DOM-free and THREE-free, so tests/unit/node/footprint_line_up.test.ts reads it as the page does.
 */
import { FOOTPRINT_TILE_M } from '../capture/footprint-tiles.ts'
import { invertAffine } from '../world/anchor-placement.ts'
import { transformPoint } from '../world/geo.ts'
import { describeNeighbourFit, describeNeighbourMove, type NeighbourMatchAnswer } from '../world/neighbour-match.ts'
import { LINE_UP_COPY } from '../ui/fp/view-copy.ts'
import type { RoomTiles } from './room-view-model.ts'
import { multiply, rotateAbout, translateBy, wrapDegrees, yawOf, type Matrix16 } from './transform-tools.ts'

/** Turn's buttons turn the room this far (A26). */
export const LINE_UP_TURN_DEG = 15
/** Nudge's buttons move it this far (A26). */
export const LINE_UP_NUDGE_M = 0.1

export type NudgeWay = 'left' | 'right' | 'up' | 'down'

/** A Nudge button's step in the place: up on the plan is -z. */
export function nudgeStep(way: NudgeWay): { x: number, z: number } {
  if (way === 'left') return { x: -LINE_UP_NUDGE_M, z: 0 }
  if (way === 'right') return { x: LINE_UP_NUDGE_M, z: 0 }
  if (way === 'up') return { x: 0, z: -LINE_UP_NUDGE_M }
  return { x: 0, z: LINE_UP_NUDGE_M }
}

/** A Turn button's yaw: left is counter-clockwise on the plan. */
export function turnStep(way: 'left' | 'right'): number {
  return way === 'left' ? LINE_UP_TURN_DEG : -LINE_UP_TURN_DEG
}

/** A drag on the plan, in px, as a shift in the place: `tilePx` is the size the plan draws a tile at. */
export function planShift(dxPx: number, dyPx: number, tilePx: number): { x: number, z: number } {
  if (!(tilePx > 0)) return { x: 0, z: 0 }
  return { x: (dxPx / tilePx) * FOOTPRINT_TILE_M, z: (dyPx / tilePx) * FOOTPRINT_TILE_M }
}

/** Two fingers turned by `radians` on the screen, clockwise positive (the screen's y runs down): the yaw, in degrees. */
export function planTurn(radians: number): number {
  return -(radians * 180) / Math.PI
}

/** The angle of the line from one finger to the other, in radians, on the screen. */
export function fingerAngle(a: { x: number, y: number }, b: { x: number, y: number }): number {
  return Math.atan2(b.y - a.y, b.x - a.x)
}

/** The smallest turn from one finger angle to the next, so a turn through ±180° doesn't jump a whole turn. */
export function angleStep(from: number, to: number): number {
  let step = to - from
  while (step > Math.PI) step -= 2 * Math.PI
  while (step < -Math.PI) step += 2 * Math.PI
  return step
}

/**
 * `matrix` turned by `yawDeg` about the place point `about`, then shifted across the floor by `shift`: the editor's turn
 * and shift (./transform-tools.ts), so the size and the height stay.
 */
export function movedBy(matrix: readonly number[], move: { yawDeg?: number, about?: { x: number, z: number }, shift?: { x: number, z: number } }): Matrix16 {
  let out: Matrix16 = [...matrix]
  if (move.yawDeg && move.about) out = rotateAbout(out, { x: move.about.x, y: 0, z: move.about.z }, move.yawDeg)
  if (move.shift) out = translateBy(out, { x: move.shift.x, y: 0, z: move.shift.z })
  return out
}

/** The middle of a room's tiles, in the place's x and z. */
export function tilesMiddle(tiles: Pick<RoomTiles, 'cols' | 'rows' | 'originX' | 'originZ'>): { x: number, z: number } {
  return { x: tiles.originX + (tiles.cols * FOOTPRINT_TILE_M) / 2, z: tiles.originZ + (tiles.rows * FOOTPRINT_TILE_M) / 2 }
}

/**
 * The dragged room on the plan: its tiles as they were read when the page opened, carried by the move from `start` to
 * `now`. The middle goes where the move takes it, and `rot` is the plan's turn (clockwise degrees: the yaw's negative).
 */
export function movedTiles(tiles: RoomTiles, start: readonly number[], now: readonly number[]): { tiles: RoomTiles, rot: number } {
  const inverse = invertAffine([...start])
  const delta = inverse ? multiply(now, inverse) : null
  const middle = tilesMiddle(tiles)
  if (!delta) return { tiles, rot: 0 }
  const moved = transformPoint(delta, { x: middle.x, y: tiles.floorY, z: middle.z })
  const yaw = wrapDegrees(yawOf(delta))
  return {
    tiles: { ...tiles, originX: moved.x - (tiles.cols * FOOTPRINT_TILE_M) / 2, originZ: moved.z - (tiles.rows * FOOTPRINT_TILE_M) / 2 },
    rot: Math.abs(yaw) < 0.05 ? 0 : -yaw,
  }
}

/** A plan's extent in tiles, with `margin` tiles round it so a room dragged to the edge stays on the plan. */
export function planBounds(rooms: ReadonlyArray<{ x: number, y: number, room: { cols: number, rows: number } }>, margin: number): { minX: number, minY: number, maxX: number, maxY: number } | null {
  if (rooms.length === 0) return null
  return {
    minX: Math.min(...rooms.map((p) => p.x)) - margin,
    minY: Math.min(...rooms.map((p) => p.y)) - margin,
    maxX: Math.max(...rooms.map((p) => p.x + p.room.cols)) + margin,
    maxY: Math.max(...rooms.map((p) => p.y + p.room.rows)) + margin,
  }
}

/** The match sheet's two lines (A26b): the move, then the fit without "(RMS)". */
export function matchLines(answer: Pick<NeighbourMatchAnswer, 'move' | 'fit'>): { move: string | null, fit: string | null } {
  return {
    move: answer.move ? describeNeighbourMove(answer.move) : null,
    fit: answer.fit ? describeNeighbourFit(answer.fit).replace(' (RMS)', '') : null,
  }
}

/**
 * No match: the server's sentence with the scan's file name made the room's name, "(RMS)" left out and the server's own
 * advice to drag it nearer left out, then the page's next step.
 */
export function noMatchText(message: string, scanName: string, roomName: string): string {
  const said = message
    .split(`"${scanName}"`).join(roomName)
    .replace(' (RMS)', '')
    .replace(/\s*Drag (it|the scan) nearer the place it belongs, then match again\./, '')
    .trim()
  return said ? `${said} ${LINE_UP_COPY.noMatchNext}` : LINE_UP_COPY.noMatchNext
}

/** Whether a refused request is the server's one match at a time (503 `match-busy`). */
export function matchIsBusy(status: number, body: string): boolean {
  if (status !== 503) return false
  try {
    return (JSON.parse(body) as { code?: unknown }).code === 'match-busy'
  } catch {
    return false
  }
}
