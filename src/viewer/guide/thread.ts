import type { Dialogue, DialogueState } from './guideChannel.ts'
import type { Turn } from './guideDialogue.ts'

export type Failure = 'read' | 'save' | null
export const failed = {
  read: 'Could not sync. Refresh the conversation to try again.',
  save: 'Save not confirmed. Check the latest conversation before resending.',
}
export function received(state: DialogueState, turn: Turn, version: number) {
  return (
    state.version > version &&
    state.turns.some(
      (t) =>
        t.id === turn.id &&
        t.record === turn.record &&
        t.guide === turn.guide &&
        t.question === turn.question &&
        t.answer === turn.answer &&
        t.objectId === turn.objectId,
    )
  )
}

// This never queues a mutation. A read can confirm a receipt, but it cannot repeat a write.
export function thread(
  dialogue: Dialogue | undefined,
  current: () => boolean,
  changed: (confirmed?: Turn) => void,
) {
  let state: DialogueState = { version: 0, turns: [] }
  let epoch = 0
  let ready = !dialogue,
    writing = false,
    reading = false
  let failure: Failure = null
  let lost: { turn: Turn; version: number } | undefined
  const blocked = () => !ready || writing || !!failure
  const status = () =>
    failure
      ? failed[failure]
      : !ready
        ? 'Opening conversation…'
        : writing
          ? 'Saving…'
          : !dialogue
            ? 'Only in this tab'
            : state.turns.length
              ? 'Saved in Memory'
              : 'Connected to Memory'
  async function read(manual = false) {
    if (!dialogue || !current() || writing || reading) return
    const ticket = epoch
    reading = true
    try {
      const next = await dialogue.request({ action: 'read' })
      if (!current() || ticket !== epoch) return
      if (next.version < state.version) throw new Error('Stale receipt')
      state = next
      ready = true
      const confirmed = lost && received(next, lost.turn, lost.version) ? lost.turn : undefined
      if (manual || confirmed) lost = undefined
      if (manual || confirmed || failure === 'read') failure = null
      changed(confirmed)
    } catch {
      if (current() && ticket === epoch) {
        failure ??= 'read'
        changed()
      }
    } finally {
      reading = false
    }
  }
  async function append(turn: Turn) {
    if (!current() || blocked()) return false
    const version = state.version
    epoch++
    writing = true
    changed()
    let confirmed = false
    try {
      const next = dialogue
        ? await dialogue.request({ action: 'append', turn, version })
        : { version: version + 1, turns: [...state.turns, turn].slice(-24) }
      if (!current() || !received(next, turn, version)) throw new Error('Missing receipt')
      state = next
      confirmed = true
      return true
    } catch {
      failure = 'save'
      lost = { turn, version }
      return false
    } finally {
      writing = false
      if (current()) {
        changed(confirmed ? turn : undefined)
        if (!confirmed) void read()
      }
    }
  }
  return { read, append, blocked, status, state: () => state, writing: () => writing, failure: () => failure }
}
