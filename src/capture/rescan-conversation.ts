import { RescanGuide, type GuideSample, type GuideView } from './rescan-guide.ts'
import { MAX_CAPTURE_POSE_AGE_MS } from '../shared/keyframe-epoch.ts'

export type RescanIntent =
  | { action: 'pin'; name?: string; point?: 'center' | 'selection' | 'either' }
  | { action: 'status' | 'skip'; name?: string; pointed?: boolean }
  | { action: 'stop' | 'next' }

export type RescanResponse = {
  answer: string
  /** Single-use local capability. Never serialize a walk key or expose one in an action ID. */
  applyGuide?: () => boolean
  actions?: Array<{ id: string; label: string }>
}

export type Pointing = { selectedKey?: string; centeredKey?: string }

function progress(view: GuideView) {
  const proof = view.evidence
  if (proof === 'depth') return 'Depth matches the marked spot. ' + view.detail
  if (proof === 'object') return view.title + '. The tag is confirmed. Its dimensions are still unverified.'
  if (proof === 'angles') return 'Two views cover the spot. Depth is still unverified. ' + view.detail
  if (proof === 'image') return 'Photo only. ' + view.detail + '. ' + view.title
  if (proof === 'map') return 'Mapped only. I can’t verify a photo of that spot.'
  return [view.title, view.detail].map(text => /[.!?]$/.test(text) ? text : text + '.').join(' ')
}

const noGuide = 'There’s no active rescan. Point at a tag or wall and ask me to rescan it.'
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
  if (intent.action !== 'pin') {
    const view = active?.update(sample)
    if (!active || !view) return { answer: noGuide }
    if ((intent.action === 'skip' || intent.action === 'status') && intent.name && intent.name !== active.subject()) {
      return { answer: 'That isn’t the current target. Point at it and ask me to rescan it first.' }
    }
    const pointingAt = pointing.centeredKey ?? pointing.selectedKey
    if ('pointed' in intent && intent.pointed && pointingAt && view.target?.mode === 'check' && !view.target.keys.includes(pointingAt)) {
      return { answer: 'That isn’t the pinned tag. Say “Did you get it?” for the pinned one, or “Rescan this one” to switch.' }
    }
    if (intent.action === 'status') {
      if (view.target?.mode === 'find') return { answer: 'Find only shows matching tags. ' + pick }
      return { answer: progress(view) }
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
  const key = point === 'center' ? pointing.centeredKey : point === 'either'
    ? pointing.centeredKey ?? pointing.selectedKey : pointing.selectedKey
  const tag = tags.find(t => t.key === key) ?? (!point && name && tags.length === 1 ? tags[0] : undefined)
  if (!tag) {
    if (name && !tags.length) return { answer: 'I can’t match that target in this walk. ' + pick }
    return { answer: (name && tags.length > 1 ? 'I found ' + tags.length + ' matching tags. ' : '') + pick,
      ...(name && tags.length > 1 && { actions: [{ id: 'find:' + name, label: 'Show matches' }] }) }
  }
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
