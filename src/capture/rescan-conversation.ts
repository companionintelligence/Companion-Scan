import { RescanGuide, type GuideSample, type GuideView } from './rescan-guide.ts'
import { MAX_CAPTURE_POSE_AGE_MS } from '../shared/keyframe-epoch.ts'

export type RescanIntent =
  | { action: 'pin'; name?: string; point?: 'center' | 'selection' | 'either' }
  | { action: 'status' | 'skip'; name?: string; pointed?: boolean }
  | { action: 'stop' | 'next' | 'help' | 'retry' }

export type RescanResponse = {
  answer: string
  guidePrompt?: 'retry' | 'help'
  /** Single-use local capability. Never serialize a walk key or expose one in an action ID. */
  applyGuide?: () => boolean
  actions?: Array<{ id: string; label: string }>
}

export type Pointing = {
  selectedKey?: string
  centeredKey?: string
  /** The explicit pick outranks aim. A single Find match in selectedKey does not. */
  picked?: { key: string; identity?: string }
}

function progress(view: GuideView) {
  const proof = view.evidence
  if (proof === 'depth') return 'Depth matches the marked spot. ' + view.detail
  if (proof === 'object') return view.title + '. The tag is confirmed. Its dimensions are still unverified.'
  if (proof === 'angles') return 'Two views cover the spot. Depth is still unverified. ' + view.detail
  if (proof === 'image') return 'Photo only. ' + view.detail + '. ' + view.title
  if (proof === 'map') return 'Mapped only. I can’t verify a photo of that spot.'
  return [view.title, view.detail].map(text => /[.!?]$/.test(text) ? text : text + '.').join(' ')
}

function help(view: GuideView) {
  if (view.done) return progress(view) + ' Say “rescan it” for a fresh check or “next spot” to continue.'
  if (view.progress?.repeatedBlock)
    return 'Something blocked two views of that spot. Pan to a bare edge. Say “skip this spot” to look for another one without confirming this one.'
  if (view.target?.mode === 'check')
    return progress(view) + ' I need a new, clear sighting of the same tag with a position.'
  if (view.patch && view.evidence === 'image')
    return progress(view) + ' One photo shows the spot. A second angle helps cover it, but only matching depth verifies it.'
  if (view.patch)
    return progress(view) + ' Center the marker and pause for a new photo. Depth must match that exact spot.'
  return progress(view)
}

const noGuide = 'There’s no active rescan. Aim at a tag and say “Rescan this one”, or point at a wall and say “Rescan this wall”.'
const stale = 'I need a current tracked view. Hold still, then ask again.'
const pick = 'Center one tag in the camera and say “rescan this one”, or select a tag and say “rescan selected”.'

/** Prepare the action synchronously. Only the still-current turn can install it.
 * Resolve against the original frame again on commit, without sampling a second aim. */
export function prepareRescan(intent: RescanIntent, pointing: Pointing, read: () => GuideSample | null,
  current: () => RescanGuide | undefined, change: (next?: RescanGuide) => void): RescanResponse {
  const sample = read()
  const active = current()
  const step = active?.step
  if (!sample) return { answer: noGuide }
  const { scope, walkKey } = sample
  const valid = (s: GuideSample) => s.tracking && typeof s.poseAgeMs === 'number' &&
    s.poseAgeMs >= 0 && s.poseAgeMs <= MAX_CAPTURE_POSE_AGE_MS
  function prepare(answer: string, commit: (fresh: GuideSample) => boolean): RescanResponse {
    let used = false
    return { answer, applyGuide() {
      if (used) return false
      used = true
      const fresh = read()
      return current() === active && active?.step === step && !!fresh && fresh.scope === scope &&
        fresh.walkKey === walkKey && (intent.action === 'stop' || valid(fresh)) && commit(fresh)
    } }
  }
  if (intent.action === 'stop') return active
    ? prepare('Guide closed. Your scan is still running.', () => { change(); return true })
    : { answer: noGuide }
  if (intent.action !== 'pin' && !active) return { answer: noGuide }
  if (!valid(sample)) return { answer: stale }
  const pointingAt = pointing.picked?.key ?? pointing.centeredKey ?? pointing.selectedKey
  if (intent.action !== 'pin') {
    const view = active?.update(sample)
    if (!active || !view) return { answer: noGuide }
    // “It” still means the pin when aim drifts. After an explicit switch,
    // don't read out or retry even a confirmed result for the old instance.
    if (pointing.picked && view.target?.mode === 'check' && !view.target.keys.includes(pointing.picked.key))
      return { answer: 'A different tag is pinned. Say “Rescan this one” to check your selection, or clear the selection to keep checking the pinned tag.' }
    if ((intent.action === 'skip' || intent.action === 'status') && intent.name && intent.name !== active.subject()) {
      return { answer: 'That isn’t the current target. Point at it and ask me to rescan it first.' }
    }
    if ('pointed' in intent && intent.pointed && view.target?.mode === 'check' && (!pointingAt || !view.target.keys.includes(pointingAt))) {
      return { answer: 'That isn’t the pinned tag. Say “Did you get it?” for the pinned one, or “Rescan this one” to switch.' }
    }
    const marked = active.markedSpot()
    if ('pointed' in intent && intent.pointed && marked) {
      const aim = sample.requested === undefined ? undefined : sample.patches?.aim?.(marked.label, sample.requested)
      // Reject a second spot on the very same plane. The tolerance allows
      // small hand motion when referring to the mark, never supplying depth.
      if (!aim || aim.planeId !== marked.planeId || aim.run !== marked.run || aim.epoch !== marked.epoch ||
          !(Math.hypot(aim.point.x-marked.point.x, aim.point.y-marked.point.y, aim.point.z-marked.point.z) <= .1))
        return { answer: 'That isn’t the marked spot. Say “Did you get it?” to check the original, or “Rescan this ' + marked.label + '” to switch.' }
    }
    if (intent.action === 'status' || intent.action === 'help' || intent.action === 'retry') {
      if (view.target?.mode === 'find') return { answer: 'Find only shows matching tags. ' + pick }
      const retryable = view.target?.mode === 'check' || (marked && view.progress && view.progress.state !== 'changed')
      if (intent.action === 'help') return { answer: help(view), guidePrompt: retryable ? 'retry' : undefined }
      if (intent.action === 'retry') {
        if (!retryable) return { answer: progress(view) + ' Choose a target to start again.' }
        return prepare('Checking the same ' + active.subject() + ' again. I’ll wait for a new view.', fresh => {
          const nextGuide = active.retry(fresh)
          if (!nextGuide || active.markedSpot() !== marked) return false
          change(nextGuide)
          return true
        })
      }
      return { answer: progress(view), guidePrompt: retryable ? view.done ? 'retry' : 'help' : undefined }
    }
    const skip = intent.action === 'skip'
    if (skip ? !view.canSkip : !view.done && !view.nextTip) {
      return { answer: progress(view) + (view.canSkip ? ' Say “skip this spot” to move on without confirming it.' : '') }
    }
    return prepare(skip ? 'Skipped without confirming.' : 'Ready for the next spot.', fresh => {
      const check = active.update(fresh)
      if (!check || (skip ? !check.canSkip : !check.done && !check.nextTip)) return false
      active.next(skip)
      change(active)
      return true
    })
  }
  if (sample.trackingOnly || sample.cameraTimedOut) return { answer: 'I need camera photos for a rescan. Check camera access first.' }
  const { name, point } = intent
  if (name === 'wall' || name === 'ceiling' || name === 'floor') {
    const patch = sample.requested === undefined ? undefined : sample.patches?.aim?.(name, sample.requested)
    if (!patch) return { answer: 'Center a clear part of the mapped ' + name + ' and ask again. I need a tracked camera and room photos.' }
    const pinned = RescanGuide.pin(sample, patch)
    return prepare('I marked that ' + name + ' spot. Keep it in view from another angle.', fresh => {
      const check = fresh.patches?.check(patch)
      if (!check || check.changed || fresh.trackingOnly || fresh.cameraTimedOut) return false
      change(pinned)
      return true
    })
  }
  const tags = sample.tags.filter(t => !name || name === t.kind)
  const key = point === 'center' ? pointing.centeredKey : point === 'either' ? pointingAt : pointing.selectedKey
  const tag = tags.find(t => t.key === key) ?? (!point && name && tags.length === 1 ? tags[0] : undefined)
  if (!tag) {
    if (name && !tags.length) return { answer: 'I can’t match that target in this walk. ' + pick }
    return { answer: (name && tags.length > 1 ? 'I found ' + tags.length + ' matching tags. ' : '') + pick,
      ...(name && tags.length > 1 && { actions: [{ id: 'find:' + name, label: 'Show matches' }] }) }
  }
  if (point !== 'center' && pointing.picked?.key === tag.key && tag.identity !== pointing.picked.identity)
    return { answer: 'That tag changed. Select it again.' }
  if (tag.manual) return { answer: 'This tag was named by hand. I can show its location, but I can’t confirm its label automatically.',
    actions: [{ id:'find:' + tag.kind, label:'Show matches' }] }
  const pinned = RescanGuide.pin(sample, tag)
  const { key: tagKey, kind, identity } = tag
  return prepare('I pinned one ' + tag.kind + '. Show it from another angle, then ask “Did you get it?”', fresh => {
    if (fresh.trackingOnly || fresh.cameraTimedOut ||
        !fresh.tags.some(t => t.key === tagKey && t.kind === kind && t.identity === identity && !t.manual)) return false
    change(pinned)
    return true
  })
}
