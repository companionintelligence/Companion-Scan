/** Read-only image detections from a saved session. They have no measured depth
 * or persistent identity. An editor can separately review a multi-view estimate. */
import type { PhotoCandidate } from '../shared/triangulate-sightings.ts'
import { freePicture, showPicture } from '../shared/server-picture.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import { keyframePath, SESSION_MAX_FRAMES } from './mac-splat-plan.ts'
import { frameTagRevision, savedFrameTags, type QuestFrameTags } from '../shared/quest-frame-tags.ts'

/** A gap in the stored frames must not move boxes onto the next photo. */
function readFrames(record: unknown, sessionId: string): QuestFrameTags[] {
  if (!record || typeof record !== 'object') return []
  const { sessionId: id, keyframeIndices, frameTags } = record as Record<string, unknown>
  if (id !== sessionId || !Array.isArray(keyframeIndices)) return []
  const stored = new Set(keyframeIndices.slice(0, SESSION_MAX_FRAMES))
  return savedFrameTags(frameTags, SESSION_MAX_FRAMES).filter(frame => stored.has(frame.index))
}

type Estimate = PhotoCandidate & { scanId: string; id: string }
interface PhotoReview {
  path(scanId: string): string | null
  approve(estimate: Estimate, label: string): Promise<void>
}

/** The Items drawer follows the selected scan even if its GLB is still being processed. */
export function createFrameTagPanel(
  panel: HTMLElement,
  read: (path: string, signal: AbortSignal) => Promise<Response>,
  /** A keyframe's address for an image to load, or null when it couldn't be read. `signal` stops a read nobody waits for. */
  photoUrl: (path: string, signal: AbortSignal) => Promise<string | null>,
  review?: PhotoReview,
) {
  const summary = panel.querySelector<HTMLElement>('.frame-tags-summary')!
  const previous = panel.querySelector<HTMLButtonElement>('[data-frame="previous"]')!
  const next = panel.querySelector<HTMLButtonElement>('[data-frame="next"]')!
  const toggle = panel.querySelector<HTMLButtonElement>('[data-frame="toggle"]')!
  const counter = panel.querySelector<HTMLElement>('.frame-tags-counter')!
  const stage = panel.querySelector<HTMLElement>('.frame-tags-stage')!
  const labels = panel.querySelector<HTMLElement>('ol')!
  let active: string | null = null
  let request: AbortController | undefined
  /** The photo on the stage, while it is being read. */
  let photo: AbortController | undefined
  let frames: QuestFrameTags[] = []
  let position = 0
  let selected: { frame: number; detection: number } | null = null
  let cited = false
  const link = new URLSearchParams(location.search)
  const evidence = link.has('frame') || link.has('detection') || link.has('revision')
  let attempted = false
  // Outside the panel, which a refused link hides, so it keeps the tab's own margin as the tab's other lines do.
  const message = document.createElement('p')
  message.className = 'ed-say'
  message.setAttribute('role', 'status')
  panel.before(message)
  message.hidden = true
  function notify(text: string) {
    message.textContent = text
    message.hidden = !text
  }
  let reveal = false

  const proposals = document.createElement('div')
  panel.append(proposals)
  async function reviewEstimates(scanId: string, signal: AbortSignal) {
    const path = review?.path(scanId)
    if (!path || !review || frames.length < 3) return
    const check = document.createElement('button')
    check.className = 'ed-btn is-line'
    check.textContent = 'Check for 3D matches'
    check.onclick = async () => {
      check.disabled = true
      try {
        const response = await read(path, signal)
        if (!response.ok) throw new Error()
        const { candidates } = await response.json() as { candidates: Estimate[] }
        if (signal.aborted) return
        if (!candidates.length) {
          check.textContent = 'No matches yet. Solve photos taken from different positions first.'
          return
        }
        proposals.replaceChildren()
        for (const item of candidates) {
          if (item.scanId !== scanId || !/^pc-[a-f0-9]{32}$/.test(item.id)) continue
          const row = document.createElement('section')
          row.className = 'photo-proposal'
          const title = document.createElement('strong')
          title.textContent = item.label + ' · ' + item.observations.length + ' views'
          const tip = document.createElement('p')
          tip.textContent = 'Estimated position · depth sensitivity ' + Math.ceil(item.uncertaintyM * 100) + ' cm. Check the boxes show one object.'
          row.append(title, tip)
          for (const obs of item.observations) {
            const at = frames.findIndex(f => f.index === obs.frameIndex)
            if (at < 0 || !frames[at]?.detections[obs.detectionIndex]) continue
            const view = document.createElement('button')
            view.className = 'ed-btn is-line is-small'
            view.textContent = 'View #' + obs.frameIndex
            view.onclick = () => {
              position = at
              selected = { frame: obs.frameIndex, detection: obs.detectionIndex }
              notify('Reviewing ' + item.label + ' · Box ' + (obs.detectionIndex + 1) + ' on frame #' + obs.frameIndex)
              reveal = true
              draw()
            }
            row.append(view)
          }
          const name = document.createElement('input')
          name.className = 'ci-input'
          name.value = item.label
          name.maxLength = 80
          name.setAttribute('aria-label', 'Name for ' + item.label)
          const add = document.createElement('button')
          add.className = 'ed-btn is-fill'
          add.textContent = 'Confirm one object'
          add.onclick = async () => {
            const label = name.value.trim()
            if (!label || signal.aborted) return
            add.disabled = true
            try {
              await review.approve(item, label)
              row.textContent = 'Added ' + label + ' at an estimated position.'
            } catch {
              tip.textContent = 'Could not save. Check editor access and refresh the photos.'
              add.disabled = false
            }
          }
          row.append(name, add)
          proposals.append(row)
        }
      } catch {
        check.textContent = 'Unable to check matches. Retry with editor access.'
        check.disabled = false
      }
    }
    proposals.append(check)
  }

  function draw() {
    const frame = frames[position]
    if (!active || !frame) return
    photo?.abort()
    previous.disabled = position === 0
    next.disabled = position === frames.length - 1
    counter.textContent = 'Frame #' + frame.index
    toggle.textContent = reveal ? 'Hide photo' : 'Show photo'
    stage.replaceChildren()
    labels.replaceChildren()
    stage.hidden = !reveal
    for (const detection of frame.detections) {
      const item = document.createElement('li')
      item.textContent = detection.label + ' · ' + Math.round(100 * detection.confidence) + '%'
      if (selected?.frame === frame.index && selected.detection === labels.childElementCount) {
        item.setAttribute('aria-current', 'true')
        item.title = 'Cited observation'
      }
      labels.append(item)
    }
    if (!reveal) return
    // Use the selected session's own signed path only after a request to see
    // the photo. No photo URL or HTML from a detection is used.
    const image = document.createElement('img')
    image.alt = 'Photo from frame #' + frame.index
    image.referrerPolicy = 'no-referrer'
    stage.append(image)
    const unavailable = () => {
      if (stage.contains(image)) stage.textContent = 'Photo unavailable.'
    }
    image.onerror = unavailable
    image.onload = () => {
      if (!stage.contains(image)) return
      frame.detections.forEach(({ bbox: [x, y, right, bottom] }, i) => {
        const box = document.createElement('span')
        box.setAttribute('aria-hidden', 'true')
        box.textContent = String(i + 1)
        if (selected?.frame === frame.index && selected.detection === i) box.classList.add('cited')
        box.style.left = x * 100 + '%'
        box.style.top = y * 100 + '%'
        box.style.width = (right - x) * 100 + '%'
        box.style.height = (bottom - y) * 100 + '%'
        stage.append(box)
      })
    }
    const { signal } = photo = new AbortController()
    void photoUrl(keyframePath(active, frame.index), signal).then(url => {
      if (stage.contains(image)) showPicture(image, url)
      else freePicture(url)
    }).catch(unavailable)
  }

  previous.onclick = () => { position--; draw() }
  next.onclick = () => { position++; draw() }
  toggle.onclick = () => { reveal = !reveal; draw() }

  return async (sessionId: string | null, scanId?: string) => {
    const target = evidence && !!scanId && link.get('scan') === scanId
    if (target && !attempted) {
      attempted = true
      notify('Checking the cited observation…')
    }
    if (active === sessionId && cited === target) return
    cited = target
    selected = null
    if (!target) notify('')
    request?.abort()
    photo?.abort()
    proposals.replaceChildren()
    active = null
    frames = []
    position = 0
    reveal = false
    panel.hidden = true
    labels.replaceChildren()
    stage.replaceChildren()
    const missing = () => {
      if (target) notify('This observation changed or is unavailable. Ask for a fresh link.')
    }
    if (!isServerSessionId(sessionId)) { missing(); return }
    active = sessionId
    request = new AbortController()
    const { signal } = request
    try {
      const response = await read('/sessions/' + encodeURIComponent(sessionId), signal)
      if (!response.ok) {
        if (signal.aborted) return
        if (target && response.status === 401) notify('Sign in with your Scan account to open the cited photo.')
        else if (target && response.status === 403) notify('This account does not have access to the cited photo.')
        else missing()
        return
      }
      const data: unknown = await response.json()
      if (signal.aborted) return
      frames = readFrames(data, sessionId)
      if (target) {
        const index = link.get('frame') ?? ''
        const det = link.get('detection') ?? ''
        const candidate = frames.find(f => String(f.index) === index)
        if (!candidate || !/^[0-7]$/.test(det) || !candidate.detections[Number(det)]) return missing()
        const revision = await frameTagRevision(sessionId, candidate)
        if (signal.aborted) return
        if (link.get('revision') !== revision) return missing()
        position = frames.indexOf(candidate)
        selected = { frame: candidate.index, detection: Number(det) }
        notify('Cited observation · Box ' + (Number(det) + 1) + ' on frame #' + candidate.index)
      }
      if (!frames.length) return
      summary.textContent = frames.length === 1 ? '1 tagged photo' : frames.length + ' tagged photos'
      draw()
      panel.hidden = false
      if (scanId) void reviewEstimates(scanId, signal)
      if (target) panel.scrollIntoView({ block: 'nearest' })
    } catch {
      // A private or unavailable session should never block the scan's 3D inventory.
      if (!signal.aborted) { active = null; missing() }
    }
  }
}
