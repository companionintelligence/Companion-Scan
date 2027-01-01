import { apiCredentials, apiUrl, appHasNoServer } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { BLOCKED_VIEW_HINT, GUIDE_QUESTION, briefKind, lookupKind, requestedKind } from '../shared/scene-tasks.ts'
import { MAX_CAPTURE_POSE_AGE_MS } from '../shared/keyframe-epoch.ts'
import { wantsPreviousLive } from '../shared/previous-live.ts'
import { squeezeText } from '../shared/tag-limits.ts'
import { requestedShots } from './scene-shot.ts'
import type { SceneReply, SceneTurn } from './scene-companion.ts'
import { sightingCards } from './scene-evidence.ts'
import { readWhoAmI } from '../ui/account-chip.ts'
import type { RescanIntent, RescanResponse } from '../capture/rescan-conversation.ts'
import type { WalkSelection } from '../ar/walk-focus.ts'

type Planes = { floors: number; walls: number; ceilings: number }
const bounded = (n: number) => Number.isFinite(n) ? Math.min(100_000, Math.max(0, Math.trunc(n))) : 0

/** Project at send time. A walk's labels, IDs, photos and positions stay on the device. */
export function summarizeWalk<T extends { label: string }>(
  detections: Iterable<T>, unsure: (row: T) => boolean, tracking: boolean, photos: number, planes?: Planes,
) {
  const rows = new Map<string, {kind: string; count: number; uncertain: number}>()
  let truncated = false
  for (const detection of detections) {
    const kind = briefKind(detection.label)
    const row = rows.get(kind) ?? { kind, count: 0, uncertain: 0 }
    if (row.count >= 100_000) { truncated = true; continue }
    row.count++
    if (unsure(detection)) row.uncertain++
    rows.set(kind, row)
  }
  const observations = [...rows.values()].sort((a, b) =>
    Number(a.kind === 'object') - Number(b.kind === 'object') || b.count - a.count).slice(0, 32)
  return { observations, truncated: truncated || rows.size > observations.length, tracking, photos: bounded(photos),
    planes: tracking && planes ? { floors: bounded(planes.floors), walls: bounded(planes.walls), ceilings: bounded(planes.ceilings) } : null }
}

/** A raw mask packet is a single untracked photo. Only an explicit empty
 * review list releases a proposal to Ask. A released label remains tentative. */
export function summarizeMaskFrame(instances: readonly unknown[]) {
  const eligible = instances.filter((row): row is { label: string } =>
    !!row && typeof row === 'object' && 'label' in row && typeof row.label === 'string' && !!row.label.trim() &&
    'review' in row && Array.isArray(row.review) && row.review.length === 0)
  return summarizeWalk(eligible, () => true, false, 1)
}

export class SceneRequestError extends Error {}
export class SceneModelUnavailable extends SceneRequestError {}
export { GUIDE_QUESTION }
export const PLAN_QUESTION = 'How should I plan a room scan before I start taking photos?'
export const REVIEW_QUESTION = 'Which tags need a closer look?'
export const FINISH_QUESTION = 'Am I ready to save?'
const actions = { things: 'Show things', more: 'Scan options', guide: 'Guide rescan', plan: 'Show floor plan', photos: 'Review photos' }

/** Current epoch only. Ages are relative to the question, never device clock times. */
export type CaptureDiagnostic = {
  epoch: number
  poseAgeMs: number | null
  acceptedPhotos: number
  lastAcceptedAgeMs: number | null
  target: 'floor' | 'wall' | 'ceiling' | 'object' | null
  state: 'pending' | 'angles' | 'support' | 'changed' | 'unknown'
  repeatedBlock?: true
}

// Never serialize callbacks, raw targets, private labels or extra telemetry.
function captureAtSend({ epoch, poseAgeMs, acceptedPhotos, lastAcceptedAgeMs, target, state, repeatedBlock }: CaptureDiagnostic) {
  const age = (ms: number | null) => ms === null || !Number.isFinite(ms) || ms < 0 || ms > 86_400_000 ? null : Math.round(ms)
  if (!Number.isSafeInteger(epoch) || epoch < 0 || !Number.isSafeInteger(acceptedPhotos) || acceptedPhotos < 0 ||
      ![null, 'floor', 'wall', 'ceiling', 'object'].includes(target) ||
      !['pending', 'angles', 'support', 'changed', 'unknown'].includes(state)) return undefined
  return { epoch, acceptedPhotos: bounded(acceptedPhotos), poseAgeMs: age(poseAgeMs),
    ...(repeatedBlock === true && state === 'pending' && target && acceptedPhotos >= 2 ? { repeatedBlock: true } : {}),
    lastAcceptedAgeMs: acceptedPhotos ? age(lastAcceptedAgeMs) : null, target, state }
}

export type WalkTarget = {
  live: ReturnType<typeof summarizeWalk>
  rescan?: (intent: RescanIntent) => RescanResponse
  guiding?: boolean
  capture?: CaptureDiagnostic
  /** Fresh at the time of the question. Held is a user declaration, never a guess. */
  spatial?: { lookingAt?: string; selected?: string; held?: string }
  focus?: WalkSelection
  walkLabels?: () => string[]
  unplaced?: number
  beforeSave?: () => { verdict: string; pathOnly: boolean; preview: boolean; webMapPoints?: number; cameraTimedOut?: boolean; pending: number; resets: number }
}

export type PreviousLive = Pick<WalkTarget['live'], 'observations' | 'truncated'>

/** Keep just the categories and counts. Never retain target callbacks, focus,
 * coverage, private labels, or an open-ended object supplied by a caller. */
export function observationSummary({ observations, truncated }: PreviousLive): PreviousLive {
  return {
    observations: observations.slice(0, 32).map(({ kind, count, uncertain }) => ({
      kind: briefKind(kind), count: bounded(count), uncertain: bounded(Math.min(count, uncertain)),
    })),
    truncated: truncated || observations.length > 32,
  }
}

// Send only a closed-vocabulary category that survives the current walk projection.
// Do not send a coordinate, private name, hand pose, or stale/anonymous match.
function focusAtSend({ live, spatial }: WalkTarget) {
  const result: NonNullable<WalkTarget['spatial']> = {}
  if (spatial && live.tracking) for (const field of ['lookingAt', 'selected', 'held'] as const) {
    const label = spatial[field]
    if (!label) continue
    const kind = briefKind(label)
    if (kind !== 'object' && live.observations.some(row => row.kind === kind)) result[field] = kind
  }
  return result
}

/** Only this projection can leave the device. Never quietly turn a question
 * about one selected tag into a question about an entire category. */
function selectedAtSend(target: WalkTarget): WalkSelection | undefined {
  if (!target.focus) return
  const { kind, token, ordinal } = target.focus
  const count = target.live.observations.find(row => row.kind === kind)?.count ?? 0
  if (!kind || target.capture?.state === 'changed' || kind !== focusAtSend(target).selected ||
      typeof token !== 'string' || !/^[a-f0-9]{16,64}$/.test(token) ||
      !Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > count)
    throw new SceneRequestError('That tag is no longer available to Ask. Select it again or clear the selection.')
  return { kind, token, ordinal }
}

const NO_FOCUS_SUPPORT = 'This server could not confirm the selected tag. Clear the selection to ask about the whole walk.'

/** A confident name can still have no measured location. Count each sighting
 * once in the review queue. The extra placement detail stays local to Ask. */
export function walkReview<T extends { label: string; placement?: string }>(
  detections: Iterable<T>, unsure: (row: T) => boolean, tracking: boolean, photos: number, planes?: Planes,
) {
  let unplaced = 0
  const live = summarizeWalk(detections, row => {
    if (row.placement !== 'fallback') return unsure(row)
    unplaced++
    return true
  }, tracking, photos, planes)
  return { live, unplaced }
}
type Target = WalkTarget | { slug: string; scanIds: string[] | null; token: string }
const removeRequestEnding = (text: string) => text.replace(/[.!?]+$/, '').replace(/,? please$/, '').trim()

// This is a snapshot, never a count of distinct objects. Only a deliberate tap
// on a still-present name starts a highlight. Keep custom text out of answers.
function reviewWalk({ live, unplaced = 0 }: WalkTarget): SceneReply {
  const rows = live.observations.filter(row => row.uncertain > 0)
    .sort((a, b) => b.uncertain - a.uncertain)
  const list = rows.slice(0, 4).map(row => {
    const name = row.kind === 'object' ? 'Other tags' : row.kind
    return name + ' · ' + row.uncertain + ' of ' + row.count
  })
  const summary = list.length ? 'Check these sightings from another angle\n' + list.join('\n')
    : live.observations.length ? 'No tags are flagged in this list. Check for repeated sightings in Things.'
    : 'There are no tags to review yet. Use the guide to check coverage.'
  const location = unplaced ? (unplaced === 1 ? '1 sighting has' : unplaced + ' sightings have') +
    ' no measured position. Try a side view or use Place it after saving.' : ''
  const detail = !live.tracking ? 'Recover tracking before trying to find a tag.'
    : rows.length > list.length || live.truncated ? 'The list is partial. Open Things to review more.' : ''
  const matches = live.tracking ? rows.filter(row => row.kind !== 'object').slice(0, 2) : []
  return {
    shots: live.tracking ? requestedShots(rows.slice(0, 4)) : [],
    local: true, source: 'On this device', answer: [summary, location, detail].filter(Boolean).join('\n\n'),
    actions: [
      ...matches.map(({ kind }) => ({ id: 'find:' + kind, label: 'Find ' + kind })),
      ...(live.observations.length ? [{ id: 'things', label: actions.things }] : []),
      { id: 'guide', label: actions.guide },
    ],
  }
}

/** Keep direct camera commands, including any private names, out of chat history. */
function walkCommand(target: WalkTarget, question: string): SceneReply | null {
  const { live, walkLabels } = target
  const request = squeezeText(question).toLowerCase().replace(/^(?:(?:please|(?:can|could|would) you)[,.:]?\s+)+/, '')
  const command = removeRequestEnding(request)
  const result = { local: true, source: 'On this device' }
  // Always permit closing the guide, even if tracking or the tag changed.
  if (target.rescan && /^(?:stop guiding(?: me)?|(?:stop|dismiss|cancel|close) (?:the )?(?:guide|rescan))$/.test(command))
    return { ...result, ...target.rescan({ action: 'stop' }) }
  const selection = selectedAtSend(target)
  if (selection && /^(?:show(?: me)?|find|highlight|locate|where is|where[’']s) (?:it|(?:this|that|(?:the )?selected) (?:one|tag|object))$/.test(command))
    return { ...result, answer: 'Showing the selected ' + selection.kind + ' tag ' + selection.ordinal + '.', cameraAction: 'show-selected' }
  // Interpret follow-ups on the device, even when the Hub is offline. Never put
  // private tag names, the pointed patch or a command callback in chat history.
  if (target.rescan) {
    const rescanHere = target.rescan
    const local = (intent: RescanIntent) => {
      const reply = rescanHere(intent)
      if (selection && intent.action === 'pin' && intent.point !== 'center' && reply.actions)
        return { ...result, ...reply, actions: reply.actions.map(a => a.id === 'find:' + selection.kind
          ? { id: 'show-selected', label: 'Show selected tag' } : a) }
      return { ...result, ...reply }
    }
    // A sighting, projected box or photo is never a pair of measured edges.
    // Leave calculations with explicit quantities to the units-aware solver.
    const quantity = /\d\s*(?:(?:mm|cm|m|inches|inch|ft|feet|foot|(?:milli|centi)?met(?:er|re)s?)\b|in\b(?! (?:the|this|that|my)\b)|['"′″])/.test(command)
    if (!quantity && /^(?:how wide (?:is|was) |what(?:'s|’s| is) the width of )/.test(command)) {
      return { ...result, answer: 'I can’t verify the width from a tag or photo. Show both outside edges, then measure between them. If several tags match, use Things → More → Rescan this one.',
        actions: [{ id:'things', label:actions.things }] }
    }
    if (!quantity && /^(?:can|will|would|does) .+ fit (?:in|through|past|into)\b/.test(command)) {
      return { ...result, answer: 'I can’t confirm a fit. Measure the widest part in the intended orientation and the narrowest clear opening. A width comparison alone can’t verify the path.' }
    }
    // "It" belongs to the guide across turns, even when a different tag
    // moves into the centre. Only an explicit new selection can replace it.
    if (/^(?:re[- ]?scan (?:it|the same (?:spot|one|tag|object))(?: again)?|try the same (?:spot|one) again|retry (?:the )?rescan)$/.test(command) ||
        (target.guiding && /^(?:try (?:it |that )?again|check (?:it |that )?again|one more time)$/.test(command)))
      return local({ action: 'retry' })
    if (command === 'rescan help' || (target.guiding &&
        /^(?:why|why not|why (?:isn['’]t it|is it not) (?:confirmed|verified|working)|where (?:do|should) i (?:point|aim|look)(?: (?:the )?camera| now)?|what (?:am i|are we) missing|what do you still need|how (?:do|can) i (?:fix this|try again|help))$/.test(command)))
      return local({ action: 'help' })
    if (target.guiding && (command === removeRequestEnding(GUIDE_QUESTION.toLowerCase()) ||
        /^(?:what should i (?:re)?scan next|what next|what should i do next|what do i (?:need to )?rescan)$/.test(command)))
      return local({ action: 'next' })
    const skip = /^skip(?: (?:this|that|the))?(?: (.+))?$/.exec(command)
    if (skip) {
      const name = /^(spot|target|one)$/.test(skip[1] ?? '') ? undefined : skip[1]
      return local({ action: 'skip', name, pointed: !!name && /^skip (?:this|that) /.test(command) })
    }
    if (/^(?:next (?:spot|target)|show me the next spot)$/.test(command)) return local({ action: 'next' })
    if (/^(?:did (?:you|we) (?:get|capture|verify) (?:it|that|this one)|is (?:it|that) (?:done|verified|enough)|did that work|how about now|what about now|rescan status|what (?:else )?do you need)(?: yet| now)?$/.test(command))
      return local({ action: 'status', pointed: command !== 'did that work' && /\b(?:this|that)\b/.test(command) })
    const status = /^(?:did (?:you|we) (?:get|capture|verify) (?:the |that |this |my )?(.+?)|is (?:the |that |this |my )?(.+?) (?:verified|confirmed))(?: yet| now)?$/.exec(command)
    if (status) return local({ action: 'status', name: status[1] ?? status[2], pointed: /\b(?:this|that)\b/.test(command) })
    const rescan = /^(?:help me |guide me (?:to |through )?)?(?:re[- ]?scan|check again|take another look at)(?:[,.:]\s*|\s+)(?:please[,.:]?\s+)?(.+)$/.exec(command)
    if (rescan && rescan[1] !== 'next') {
      const what = rescan[1]!
      if (/^(?:the )?selected(?: one| tag| object)?$/.test(what)) return local({ action: 'pin', point: 'selection' })
      if (/^(?:what i(?:’m|'m| am) (?:looking|pointing) at|(?:the one in )?(?:the )?cent(?:er|re))$/.test(what))
        return local({ action: 'pin', point: 'center' })
      if (what === 'it') return local({ action: 'retry' })
      if (/^(?:this|that)(?: one| tag| object)?$/.test(what)) return local({ action: 'pin', point: selection ? 'selection' : 'either' })
      const noun = what.replace(/^(?:this|that|the|my|a) /, '')
      const names = new Map((walkLabels?.() ?? []).map(label => [squeezeText(label).toLowerCase(), label]))
      const kind = names.get(what) ?? names.get(noun) ?? lookupKind(requestedKind(noun) ?? noun, name => names.get(name))
      return local({ action: 'pin', name: kind ?? noun, point: /^(?:this|that) /.test(what) ? 'either' : undefined })
    }
  }
  // Don't restart the guide or discard a pinned obstruction on a voice follow-up.
  if (target.capture?.repeatedBlock && (command === 'what should i scan next' ||
      command === removeRequestEnding(GUIDE_QUESTION.toLowerCase()))) {
    const report = captureAtSend(target.capture)
    if (report?.repeatedBlock) return { ...result,
      answer: !live.tracking || report.poseAgeMs === null || report.poseAgeMs > MAX_CAPTURE_POSE_AGE_MS
        ? 'Wait for tracking to recover before you continue.' : BLOCKED_VIEW_HINT }
  }
  const field = /^(?:what am i (?:looking|pointing) at|what(?:'s| is) in (?:the )?(?:centre|center) of (?:my )?view)$/.test(command) ? 'lookingAt'
    : /^(?:what am i holding|what(?:'s| is) in my hands?)$/.test(command) ? 'held'
    : /^(?:what (?:did|have) i select(?:ed)?|what(?:'s| is) selected)$/.test(command) ? 'selected' : undefined
  if (field) {
    if (!live.tracking) return { ...result, answer: 'Tracking paused. Wait for it to return, then ask again.' }
    const kind = focusAtSend(target)[field]
    if (!kind) return { ...result, answer: field === 'held' ? 'I have no confirmed item in your hand.'
      : field === 'selected' ? 'I have no matching selected tag.' : 'I can’t match the center of the view to a placed tag.' }
    const evidence = live.observations.find(row => row.kind === kind)!
    const subject = field === 'held' ? 'You marked this as held' : field === 'selected' ? 'Selected tag' : 'Tag near the center of your view'
    const label = walkLabels?.().find(name => name.toLowerCase() === kind)
    const exact = selection && field === 'selected'
    return { ...result, answer: subject + ' · ' + kind + (exact ? ' ' + selection.ordinal : '') + '.' +
      (evidence.uncertain ? ' Check the label before relying on it.' : ''),
      evidence: [evidence.count + (evidence.count === 1 ? ' sighting' : ' sightings') + ' · ' + evidence.uncertain + ' uncertain'],
      actions: exact ? [{ id: 'show-selected', label: 'Show selected tag' }]
        : label ? [{ id: 'find:' + kind, label: 'Find ' + kind }] : [{ id: 'things', label: actions.things }] }
  }
  if (target.beforeSave && /^(?:(?:am i ready to|can i|should i) (?:finish|save)(?: (?:this|the) scan| now)?|check before saving)$/.test(command)) {
    const check = target.beforeSave()
    const lines = [check.pathOnly ? 'Only the headset path is available. This preview has no room images or surfaces.'
      : !live.tracking ? 'Hold still until tracking returns, then check the scan again.'
      : check.webMapPoints === 0 && !check.cameraTimedOut && !check.preview
        ? 'No map points in this view yet. Move the camera sideways while keeping a detailed corner in view.'
        : check.verdict]
    if (check.resets) lines.push('Tracking changed. Check that the edges still line up.')
    if (check.cameraTimedOut) lines.push('Save what you have before restarting the scan to retry the camera.')
    if (!check.pathOnly) {
      if (check.preview) lines.push('Tracking preview. No camera images are available.')
      else lines.push(live.photos === 1 ? '1 photo sent for 3D.' : live.photos + ' 3D photos sent.')
      if (check.pending) lines.push('Still checking ' + check.pending + (check.pending === 1 ? ' photo.' : ' photos.'))
      if (target.unplaced) lines.push((target.unplaced === 1 ? '1 sighting has' : target.unplaced + ' sightings have') +
        ' no measured position. ' + (check.preview || check.cameraTimedOut ? 'Review these tags after saving.' : 'Try a side view.'))
    }
    return { ...result, answer: lines.join('\n\n'), actions: [
      ...(live.observations.length ? [{ id: 'things', label: actions.things }] : []),
      ...(check.cameraTimedOut ? [] : [{ id: 'guide' as const, label: actions.guide }]),
    ] }
  }
  if (command === removeRequestEnding(REVIEW_QUESTION.toLowerCase()) ||
      /^(?:check|review) (?:my |the )?(?:uncertain |tentative )?tags$/.test(command)) return reviewWalk(target)
  if (command === removeRequestEnding(PLAN_QUESTION.toLowerCase())) {
    return { ...result, answer: 'Start where you can see a corner. Include the floor, then tilt up to the ceiling. ' +
      'Sweep each wall slowly and return to the first corner. Check doorways from both sides.\n\n' +
      'Tracking preview can work without images. For photos, use a scanner with camera access.',
      actions: [{ id: 'guide', label: actions.guide }] }
  }
  if (/^(?:undo|rename|relabel|delete)\b/.test(command)) {
    return { ...result, answer: 'Open Things to review a tag, or save the walk and edit it in the viewer.',
      actions: [{ id: 'things', label: actions.things }] }
  }
  if (/^(?:guide (?:a |my )?rescan|rescan|guide me(?: through (?:a |the )?rescan)?|what should i (?:re)?scan next|what (?:do i|should i) (?:need to )?rescan)$/.test(command)) {
    return { ...result, answer: 'The camera guide shows what needs another view.', cameraAction: 'guide',
      actions: [{ id: 'guide', label: actions.guide }] }
  }
  // Legacy windows without a guide can still offer a local Find action.
  const match = /^(?:highlight|re[- ]?scan|find|locate|show me|where (?:is|are)|where[’']s)\s+(.+)$/.exec(request)
  if (!match) return null
  // Keep locally named objects searchable even if the 32-category network summary omitted them.
  const labels = walkLabels?.() ?? live.observations.map(row => row.kind)
  // Articles and possessives can be part of an actual private tag. Prefer the
  // full name, then peel off one optional qualifier at a time.
  const raw = match[1]!
  const full = removeRequestEnding(raw)
  const group = full.replace(/^all /, '')
  const candidates = new Set([raw, raw.replace(/[.!?]$/, ''), full, group, group.replace(/^(?:the|my) /, '')])
  const exactName = selection ? group.replace(/^(?:this|that|(?:the )?selected) /, '') : group
  candidates.add(exactName)
  const named = new Map(labels.map(label => [squeezeText(label).toLowerCase(), label]))
  let kind: string | undefined
  for (const name of candidates) {
    const unquoted = name.replace(/^["“'‘](.*)["”'’]$/, '$1')
    kind = named.get(name) ?? named.get(unquoted) ?? (unquoted.endsWith('s') ? named.get(unquoted.slice(0, -1)) : undefined)
    if (kind) break
  }
  if (!kind) {
    const category = requestedKind(group.replace(/^(?:the|my) /, ''))
    if (category) kind = lookupKind(category, name => named.get(name))
  }
  if (!kind && /^(?:show me |where )/.test(command)) return null
  if (!kind || kind === 'object') return { ...result, answer: 'I couldn’t match that name. Choose Find a tag to see the names in this walk.',
    actions: [{ id: 'things', label: actions.things }, { id: 'guide', label: actions.guide }] }
  if (selection && briefKind(kind) === selection.kind && !full.startsWith('all '))
    return { ...result, answer: 'Showing the selected ' + selection.kind + ' tag ' + selection.ordinal + '.', cameraAction: 'show-selected' }
  if (exactName !== group && !full.startsWith('all '))
    return { ...result, answer: 'That name doesn’t match the selected tag. Select the tag you want, then ask again.' }
  return { ...result, answer: 'Look for the highlighted tags in the camera. Use List to review the matches.', cameraAction: 'find:' + kind,
    actions: [{ id: 'find:' + kind, label: 'Find ' + kind }, { id: 'things', label: actions.things }] }
}

export async function askScene(target: Target, question: string, history: readonly SceneTurn[], signal: AbortSignal,
  previousLive?: PreviousLive, modelId?: string | null): Promise<SceneReply> {
  signal.throwIfAborted()
  if ('live' in target) {
    const local = walkCommand(target, question)
    if (local) return local
  }
  return requestAnswer(target, question, history, signal, previousLive, modelId).catch(error => {
    // A cancelled question must never change the camera. The guide only needs local evidence.
    signal.throwIfAborted()
    if ('live' in target && question.trim() === GUIDE_QUESTION && (error instanceof TypeError || error instanceof GuideUnavailable)) {
      return { answer: 'Companion is unavailable. The camera guide is using this walk’s tags and coverage.',
        cameraAction: 'guide', source: 'On this device', local: true }
    }
    throw error
  })
}

class GuideUnavailable extends SceneRequestError {}
/** A walk's question on a server with sign-in off. */
const SIGN_IN_OFF_ANSWERS = 'Hub answers need a server with sign-in on. Find a tag and Guide rescan still work on this walk.'
async function requestAnswer(target: Target, question: string, history: readonly SceneTurn[], signal: AbortSignal,
  previousLive?: PreviousLive, modelId?: string | null): Promise<SceneReply> {
  // Undefined means the user allows the default. Null requires a new
  // selection after a rejection. Local intents have already had their turn.
  if (modelId === null) throw new SceneRequestError('Choose another AI model or use the server default.')
  if (appHasNoServer()) throw new GuideUnavailable('Connect to a Scan server to ask Companion.')
  const live = 'live' in target
  const path = live ? '/capture/ask' : '/worlds/' + encodeURIComponent(target.slug) + '/ask'
  const focus = live ? focusAtSend(target) : {}
  const selected = live ? selectedAtSend(target) : undefined
  const compare = live && target.live.tracking && previousLive && wantsPreviousLive(question)
    && history.at(-2)?.role === 'user' && history.at(-1)?.role === 'assistant'
  const data = live ? { live: { ...observationSummary(target.live), tracking: target.live.tracking,
    photos: target.live.photos, planes: target.live.planes,
    ...(Object.keys(focus).length ? { spatial: focus } : {}), ...(selected ? { focus: selected } : {}) } } : !target.scanIds ? {}
    : target.scanIds.length === 1 ? { scanId: target.scanIds[0] } : { scanIds: target.scanIds }
  const capture = live && target.capture ? captureAtSend(target.capture) : undefined
  const send = (fields: object) => fetch(apiUrl(path), {
    method: 'POST', credentials: apiCredentials(), signal, redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders(),
      ...(!live && target.token ? { Authorization: 'Bearer ' + target.token } : {}) },
    body: JSON.stringify({ question, history, ...(modelId ? { modelId } : {}), ...fields, ...(compare ? { previousLive: observationSummary(previousLive) } : {}) }),
  })
  let response = await send(capture && data.live ? { live: { ...data.live, capture } } : data)
  // Older Scan servers reject additive fields before starting a turn.
  if ((capture || selected) && response.status === 400 && (await response.clone().json().catch(() => null))?.code === 'invalid') {
    signal.throwIfAborted()
    if (selected) throw new SceneRequestError(NO_FOCUS_SUPPORT)
    response = await send(data)
  }
  if (!response.ok) {
    // The server answers a walk's question only for a signed-in account, even with sign-in off (server/main.ts,
    // registerSceneAgent), so there it refuses every one and nobody can sign in. The walk's own answers still work:
    // Find a tag and Guide rescan run on the device, and askScene answers the camera guide's question from this walk.
    if (live && (response.status === 401 || response.status === 403) && await readWhoAmI() === 'off') {
      throw new GuideUnavailable(SIGN_IN_OFF_ANSWERS)
    }
    if (modelId && response.status === 400 && (await response.json().catch(() => null))?.code === 'invalid-model') {
      throw new SceneModelUnavailable('That AI model is unavailable. Choose another or use the server default.')
    }
    const messages: Record<number, string> = {
      401: 'Sign in to Scan to ask Companion.',
      403: live ? 'Sign in to Scan to ask Companion.' : 'Open this Place with editor access to ask Companion.',
      409: 'The scene has changed. Reopen it and try again.',
      429: 'The Hub is busy. Try again in a moment.',
      504: 'The Hub took too long. Try asking about one part of the scene.',
    }
    if (response.status === 503 && (await response.json().catch(() => null))?.code === 'unconfigured') {
      throw new GuideUnavailable('Connect this Scan server to a Companion Hub model to enable questions.')
    }
    const Failure = response.status === 429 || response.status >= 500 ? GuideUnavailable : SceneRequestError
    throw new Failure(messages[response.status] ?? 'Companion couldn’t read the scene. Refresh and try again.')
  }
  const result = await response.json()
  if (selected && (selected.token !== result?.focus?.token || selected.kind !== result?.focus?.kind ||
      selected.ordinal !== result?.focus?.ordinal)) throw new SceneRequestError(NO_FOCUS_SUPPORT)
  if (typeof result?.answer !== 'string' || !result.answer.trim()) throw new Error('No answer')
  const ids = new Set<string>(Array.isArray(result.actions) ? result.actions.map((a: unknown) =>
    typeof a === 'object' && a && 'id' in a && typeof a.id === 'string' ? a.id : '') : [])
  const allowed = live ? ['guide', 'things', 'more'] as const : ['things', 'plan', 'photos'] as const
  const buttons = allowed.filter(id => ids.has(id)).map(id => ({ id: String(id), label: actions[id] }))
  for (const id of ids) {
    if (!id.startsWith('find:')) continue
    const kind = id.slice(5)
    if (kind === 'object' || briefKind(kind) !== kind) continue
    if (live && !target.live.observations.some(row => row.kind === kind)) continue
    if (kind !== selected?.kind) buttons.unshift({ id, label: 'Find ' + kind + (live ? '' : ' in Place') })
  }
  if (selected) buttons.unshift({ id: 'show-selected', label: 'Show ' + selected.kind + ' tag ' + selected.ordinal })
  // A model may offer actions. Only a direct user request may take over the live camera.
  const guideRequested = live && question.trim() === GUIDE_QUESTION
  const citations = live ? [] : sightingCards(result.citations)
  return {
    answer: result.answer,
    ...(live && target.live.tracking && result.mode === 'evidence'
      ? { shots: requestedShots(target.live.observations, result.answer) } : {}),
    ...(citations.length ? { citations } : {}),
    // Sources, and words people wrote of their things (`savedText`), are for the person: a later question doesn't send them on.
    ...(citations.length || (!live && result.savedText === true) ? { savedEvidence: result.mode === 'evidence' } : {}),
    ...(compare ? { comparedLive: true } : {}),
    ...(!live && Array.isArray(result.references) ? {
      references: result.references.slice(0, 4).filter((kind:unknown) =>
        typeof kind === 'string' && kind !== 'object' && briefKind(kind) === kind),
    } : {}),
    ...(guideRequested ? { cameraAction: 'guide' } : {}),
    source: (live ? 'Live walk' : 'Saved scene') + (result.mode === 'evidence' ? ' · Scan evidence' : ' · Companion Hub'),
    evidence: Array.isArray(result.evidence) ? result.evidence.filter((e: unknown) => typeof e === 'string').slice(0, 8) : [],
    actions: buttons.slice(0, 3),
  }
}
