// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
import { analyzeAlignment } from '../visit-alignment.ts'
import {
  alignmentSummary,
  changeText,
  roomLabel,
  describeComparison,
  distanceText,
  isUploadTime,
  uploadNotice,
  usesUploadTimes,
  type Comparison,
  type Visit,
} from './spatialVisits.ts'

interface VisitReply {
  text: string
  sources: string[]
}

const words = (input: string) =>
  input
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
const readable = (visit: Visit) =>
  new Date(visit.observedAt).toLocaleString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC'

// These are room-level questions. A gap alone never establishes that the object moved.
export const visitPrompts = [
  {
    short: 'Largest gap',
    question: 'Which points are farthest apart between visits?',
  },
  { short: 'How sure?', question: 'How sure are you?' },
  { short: 'Next scan', question: 'How should I scan this room next time?' },
] as const

function followUp(text: string) {
  const shortcut = visitPrompts.find(
    (entry) => words(entry.question).join(' ') === text || words(entry.short).join(' ') === text,
  )
  if (shortcut) return shortcut.short
  if (
    /^(?:(?:what|which (?:object|point|landmark)) (?:changed|moved) (?:the )?most|(?:what(?: s| is| was) (?:the )?)?(?:largest|biggest) (?:gap|difference|change))$/.test(
      text,
    )
  )
    return 'Largest gap'
  if (
    /^(?:how (?:sure|confident|certain) are you(?: about (?:that|this))?|why (?:aren t you sure|can t you (?:tell|confirm (?:it|movement)))|how do you know|can i trust (?:this|that))$/.test(
      text,
    )
  )
    return 'How sure?'
  if (
    /^(?:how (?:do|can|should) i (?:re ?scan|scan (?:again|better)|improve (?:my|the) scans?)|what should i (?:scan|do) next)$/.test(
      text,
    )
  )
    return 'Next scan'
}

/** Only the two authorized records can supply a name, date, position or distance. */
export function answerVisitQuestion(
  result: Comparison,
  prompt: string,
  alignment = analyzeAlignment(result.before, result.after),
): VisitReply {
  const { before, after, changes } = result
  const text = words(prompt).join(' ')
  const name = words(roomLabel(before)).join(' ')
  const roomQuestion = name
    ? (' ' + text + ' ')
        .replace(' my ' + name + ' ', ' the room ')
        .replace(' the ' + name + ' ', ' the room ')
        .trim()
    : text
  const uploads = usesUploadTimes(result)
  const all = changes.map((c) => c.objectId)
  const intent = followUp(text)
  if (intent) {
    const withOrder = (message: string, sources = all) => ({
      text: message + (uploads ? ' ' + uploadNotice : ''),
      sources,
    })
    const allowed = new Map(changes.map((c) => [c.objectId, c]))
    const ranked = alignment.points
      .filter((p) => allowed.has(p.objectId) && p.distanceM !== null)
      .sort((a, b) => b.distanceM! - a.distanceM!)
    if (intent === 'Next scan') {
      const setup =
        alignment.mode === 'shared'
          ? 'Use the same room coordinates again.'
          : 'Match at least four fixed points spread around the room, away from the object you want to check.'
      return withOrder(
        setup +
          ' Mark the same spot on each object, such as the tip of a handle. Record the measurement accuracy and when you took the scan.',
      )
    }
    const top = ranked[0]
    if (!top)
      return withOrder(
        alignment.mode === 'shared'
          ? 'I need a confirmed position for the same point in both records before I can compare distances.'
          : alignmentSummary(alignment),
      )
    if (intent === 'Largest gap') {
      const leaders = ranked.filter((p) => p.distanceM === top.distanceM)
      const names = leaders
        .slice(0, 3)
        .map((p) => allowed.get(p.objectId)!.label)
        .join(', ')
      const count = leaders.length > 3 ? ' and ' + (leaders.length - 3) + ' more' : ''
      const gap = 'The largest recorded gap is ' + distanceText(top.distanceM!) + '. '
      const reason =
        alignment.mode === 'automatic'
          ? 'I estimated the alignment. Check the points against fixed landmarks before inferring movement.'
          : leaders.every((p) => p.status === 'moved')
            ? 'That clears the movement threshold and the combined measurement error.'
            : leaders.some((p) => p.uncertaintyM === null)
              ? 'The measurement accuracy is unknown, so the gap alone can’t confirm movement.'
              : 'A gap alone doesn’t establish movement. Check the error bounds for each point.'
      return withOrder(
        names + count + ' · ' + gap + reason,
        leaders.map((p) => p.objectId),
      )
    }
    const missing = ranked.some((p) => p.uncertaintyM === null)
    if (alignment.mode === 'automatic')
      return withOrder(
        alignmentSummary(alignment) +
          ' ' +
          (missing ? 'Some accuracy bounds are missing. ' : '') +
          'I would treat differences as clues until you check the fixed points.',
      )
    const limits = 'I need at least 15 cm and a gap larger than both error margins combined.'
    const size = top.distanceM! < 0.15 ? 'Every comparable gap is below 15 cm. ' : ''
    const evidence = missing
      ? 'Without an accuracy estimate for each point, I can’t rule out measurement error. '
      : ''
    return withOrder(size && missing ? size + evidence.trim() : size + evidence + limits)
  }
  const room = () => ({
    text: describeComparison(result, alignment),
    sources: all,
  })
  if (
    !text ||
    /^(?:what (?:has )?(?:changed|moved)|what s (?:changed|moved|different)|compare (?:the |both )?(?:two )?(?:visits|scans|rooms))(?: (?:here|in (?:this|the) room|between (?:the |these |my )?(?:two )?(?:room )?(?:scans|visits|uploads)))?$/.test(
      roomQuestion,
    )
  )
    return room()
  if (/^(?:what (?:is |was )?(?:missing|removed|gone)|what did (?:you|i) (?:miss|remove))/.test(text)) {
    if (uploads) {
      const single = changes.filter((c) => c.status === 'only_before' || c.status === 'only_after')
      return {
        text:
          uploadNotice +
          ' ' +
          (single.length
            ? single
                .slice(0, 3)
                .map((c) => changeText(c, true))
                .join(' ')
            : 'I cannot establish a removal.'),
        sources: single.map((c) => c.objectId),
      }
    }
    const missing = changes.filter((c) => c.status === 'only_before')
    return {
      text: missing.length
        ? 'Confirmed only on the earlier visit — ' +
          missing
            .slice(0, 5)
            .map((c) => c.label)
            .join(', ') +
          (missing.length > 5 ? ' and ' + (missing.length - 5) + ' more' : '') +
          '. A missed sighting does not prove removal.'
        : 'No reviewed object was recorded only on the earlier visit. There may be gaps in coverage.',
      sources: missing.map((c) => c.objectId),
    }
  }
  const labels = new Map<string, string[]>()
  for (const visit of [before, after])
    for (const item of visit.objects) {
      const list = labels.get(item.objectId) ?? []
      list.push(words(item.label).join(' '))
      labels.set(item.objectId, list)
    }
  const exact = changes.filter((c) =>
    labels.get(c.objectId)?.some((name) => name && (' ' + text + ' ').includes(' ' + name + ' ')),
  )
  const useful = words(text).filter(
    (word) =>
      word.length > 1 &&
      !/^(?:what|when|where|has|was|last|the|my|our|this|did|see|seen|you|show|at|earlier|later|in|is|on|to|do|me|can|find|move|moved|removed|missing|gone|it|how|far|from|first|second|room|scan|visits?)$/.test(
        word,
      ),
  )
  const matching = (terms: string[]) =>
    changes.filter((c) =>
      labels
        .get(c.objectId)
        ?.some((name) => terms.length > 0 && terms.every((word) => name.split(' ').includes(word))),
    )
  // A literal label takes precedence over a colloquial name for another item.
  let selected = exact.length ? exact : matching(useful)
  if (!selected.length && useful.includes('fridge'))
    selected = matching(useful.map((word) => (word === 'fridge' ? 'refrigerator' : word)))
  if (!selected.length)
    return {
      text: 'I can compare these two visits or check a recorded object. Try “What changed?” or use an object name from the list.',
      sources: [],
    }
  if (selected.length > 1)
    return {
      text: 'Several records match. Check their evidence below before identifying an object.',
      sources: selected.map((c) => c.objectId),
    }
  const change = selected[0]
  const sources = [change.objectId]
  const describeItem = () => {
    const context =
      change.status === 'unverified' && alignment.mode !== 'shared' ? ' ' + alignmentSummary(alignment) : ''
    return changeText(change, uploads, alignment) + context
  }
  if (uploads) {
    // File order cannot decide the most recent sighting or which position came first.
    const dates = [before, after]
      .map((visit, index) => {
        const item = visit.objects.find((o) => o.objectId === change.objectId)
        if (!item) return ''
        const record = index === 0 ? 'Record A' : 'Record B'
        if (!item.confirmed) return record + ' has an unconfirmed match.'
        return record + (isUploadTime(visit) ? ' was uploaded on ' : ' is dated ') + readable(visit) + '.'
      })
      .filter(Boolean)
    return { text: describeItem() + ' ' + dates.join(' ') + ' ' + uploadNotice, sources }
  }
  const last = change.status === 'only_before' ? before : after
  const sighting = last.objects.find((o) => o.objectId === change.objectId)!
  if (!sighting.confirmed)
    return {
      text:
        'I can’t verify the identity of ' +
        sighting.label +
        ' in the latest matching record. Check the sighting before relying on it.',
      sources,
    }
  const lastSeen =
    'The last recorded sighting of ' +
    sighting.label +
    ' in these visits was in ' +
    last.roomName +
    ' on ' +
    readable(last) +
    '.'
  const index =
    change.status === 'only_before'
      ? ' The later visit does not confirm it. That cannot establish removal.'
      : change.status === 'only_after'
        ? ' It may have been missed earlier.'
        : ''
  if (/\b(?:where|when|last|time|date|find|saw|seen)\b/.test(text)) {
    const location =
      /\b(?:where|find)\b/.test(text) && last.aligned && sighting.positionM && sighting.accuracyM !== null
        ? ' Its recorded room coordinates were ' +
          sighting.positionM.map((n) => n.toFixed(2)).join(', ') +
          ' metres, with ' +
          sighting.accuracyM.toFixed(2) +
          ' m uncertainty.'
        : ''
    return { text: lastSeen + index + location + ' Its current position is unknown.', sources }
  }
  if (/\b(?:missing|gone|removed|lost|remove|disappear|disappeared|still|now)\b/.test(text))
    return { text: lastSeen + index + ' I cannot tell whether it is still there.', sources }
  if (/\b(?:moved|move|changed|shifted|far|compare|happened|distance|change)\b/.test(text)) {
    return { text: describeItem() + ' I compared ' + readable(before) + ' and ' + readable(after) + '.', sources }
  }
  return { text: 'I can check when this object was last seen and whether its position changed.', sources }
}
