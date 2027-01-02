import {moveRoom, roomSurfaces, type RoomDraft} from './room-draft.ts'
import type {FitSurface} from '../shared/surface-fit.ts'

type Snapshot = {
  room: RoomDraft
  surfaces: FitSurface[]
  offsets: number[]
  focus: number
}

function snapshot(room: RoomDraft, offsets:number[], focus:number): Snapshot {
  // Triangulate before pushing. A bad cap cannot change either history stack.
  return {room, offsets, focus, surfaces:roomSurfaces(room)}
}

/** Offsets shown in the inspector are totals relative to the measured shell.
 * Keeping joined corners in the snapshot avoids cumulative drift on undo.
 * One active draft, held in this page only, with at most 32 undo steps.
 */
export class DraftHistory {
  private readonly base: Snapshot
  private readonly past: Snapshot[] = []
  private readonly future: Snapshot[] = []
  private active: Snapshot
  constructor(room: RoomDraft) {
    this.base = this.active = snapshot(room, Array<number>(room.outline.length+2).fill(0), 0)
  }
  get current() { return this.active }
  get changed() { return this.active.offsets.filter(mm => mm !== 0).length }
  get canUndo() { return !!this.past.length }
  get canRedo() { return !!this.future.length }

  propose(index:number, total:number): Snapshot {
    const old = this.active.offsets[index]
    if (old === undefined || !Number.isInteger(index)) throw Error('Choose a room surface.')
    if (!Number.isInteger(total) || Math.abs(total) > 1000)
      throw Error('Keep each surface within 1000 mm of the original room.')
    if (old === total) return this.active
    const offsets = this.active.offsets.slice()
    offsets[index] = total
    if (offsets.every(v=>!v)) return {...this.base,focus:index}
    // A direct jump from -1 m to +1 m exceeds the per-step validator. Check
    // both halves using the same wall and the other surfaces as they stand.
    const viaOrigin = Math.abs(total-old)>1000
    const start = viaOrigin ? moveRoom(this.active.room,index,-old) : this.active.room
    const room = moveRoom(start,index,viaOrigin ? total : total-old)
    if (room.outline.some((p,i)=>p.distanceTo(this.base.room.outline[i]!)>2))
      throw Error('This would move a corner more than 2 m. Try a smaller offset.')
    return snapshot(room, offsets, index)
  }

  private commit(next:Snapshot) {
    if (next !== this.active) {
      this.past.push(this.active)
      if (this.past.length > 32) this.past.shift()
      this.active = next
      this.future.length = 0
    }
    return this.active
  }
  preview(index:number,total:number) { return this.commit(this.propose(index,total)) }
  reset() { return this.changed ? this.commit(this.base) : this.active }
  undo() {
    const previous = this.past.pop()
    if (previous) {
      this.future.push(this.active)
      this.active = previous
    }
    return this.active
  }
  redo() {
    const next = this.future.pop()
    if (next) {
      this.past.push(this.active)
      this.active = next
    }
    return this.active
  }
}
