/** A local grammar. No generated text, ids or matrices from the model enter an edit. */
export type SpatialEdit =
  | { op: 'move'; axis: 'x' | 'y' | 'z'; delta: number }
  | { op: 'resize'; factor: number }
  | { op: 'delete' }
  | { op: 'merge'; survivor: string }
export type Intent = { subject: string; edit: SpatialEdit; detail: string }

export function spatialCommand(text: string): Intent | null {
  const move = /^move (.+?) (?:by )?([+-]?\d+(?:\.\d+)?)\s*(cm|m) (?:along )?(?:the )?([xyz]|up|down)(?: axis)?$/i.exec(text)
  if (move) {
    const direction = move[4]!.toLowerCase()
    const axis = direction === 'x' || direction === 'z' ? direction : 'y'
    const delta = Number(move[2]) * (move[3]!.toLowerCase() === 'cm' ? .01 : 1) * (direction === 'down' ? -1 : 1)
    if (Math.abs(delta) < .001 || Math.abs(delta) > 20 || (['up','down'].includes(direction) && /^[+-]/.test(move[2]!))) return null
    return { subject: move[1]!, edit: {op:'move', axis, delta},
      detail: 'Shift ' + Number((delta * 100).toFixed(3)) + ' cm along the ' + axis.toUpperCase() + ' axis of the Place.' }
  }
  const size = /^resize (.+?) to (\d+(?:\.\d+)?)\s*%$/i.exec(text)
  if (size) {
    const percent = Number(size[2])
    if (percent < 10 || percent > 400 || percent === 100) return null
    return { subject:size[1]!, edit:{op:'resize',factor:percent/100},
      detail:'Scale the box to ' + percent + '% of its current size around its center.' }
  }
  const del = /^(?:delete|remove) (.+)$/i.exec(text)
  if (del) return {subject:del[1]!,edit:{op:'delete'},detail:'Remove this tag from this scan. The original scan stays available.'}
  const merge = /^merge (.+?) into (.+)$/i.exec(text)
  if (merge) return {subject:merge[1]!,edit:{op:'merge',survivor:merge[2]!},
    detail:'Keep the second tag. Record the first as its duplicate and hide it. Both original observations stay in the scan.'}
  return null
}
