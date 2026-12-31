/** The phone's camera HUD, presented on a texture when the browser hides the document during XR. */
import { cameraLine, roomLine, sceneLine, type PanelCameraState, type PanelState, type PanelWalk } from './xr-panel-layout.ts'
import { paintWell, ALERT_INK } from './xr-panel-glass.ts'
import { guideTarget } from '../ui/fp/rescan-guide.ts'
import type { GuideTarget } from '../capture/rescan-guide.ts'
import type { XrWalkTags } from './xr-walk-tags.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'

const PAGE_SIZE = 4

/** Read only labels while Things or Ask is open. No camera frames, room geometry or persistent data. */
export function walkLabels(doc: Document): string[] {
  let labels: string[] = []
  doc.dispatchEvent(new CustomEvent('scan:xr-things', {
    detail: (names: string[]) => { labels = names },
  }))
  return labels
}

// Preserve discovery order within each group. Only two review buttons fit on
// Ask. Keep the full Things list in its original order for stable paging.
function reviewLabels(counts: Map<string, number>): string[] {
  const repeated: string[] = []
  const other: string[] = []
  for (const [name, count] of counts) {
    if (count > 1) repeated.push(name)
    else if (other.length < 2) other.push(name)
    if (repeated.length === 2) return repeated
  }
  return repeated.concat(other).slice(0, 2)
}

// Rings and List are phone controls. Refer only to placed XR tabs, without
// claiming an occluded tag is currently visible or assigning a photo depth.
function targetCue(target: GuideTarget, placed: number, camera?: PanelCameraState): string {
  const { keys, unplaced } = target
  if (!keys.length) return 'No matches now. Choose another tag in Things.'
  if (unplaced === keys.length) return camera === 'live' || camera === 'xr-access'
    ? 'Depth unknown. Try a side view to place the tag.'
    : 'Depth unknown. No 3D marker for a photo alone.'
  const tags = placed === 1 ? 'the gold tag' : `the ${placed} gold tags`
  if (unplaced) return `Depth unknown for ${unplaced} of ${keys.length}. ` +
    (placed ? `Check ${tags}.` : 'No gold tags nearby.')
  if (!placed) return 'No 3D match nearby. Check Things.'
  if (target.mode === 'check') return 'Try another angle on the gold tag.'
  return placed > 1 ? `Check ${tags} for duplicate sightings.` : 'Look for the gold tag in the room.'
}

export function readWalk(hud: HTMLElement, page: PanelWalk['page'], labels: string[], index: number,
  tabs?: Pick<XrWalkTags, 'highlightedCount'>, camera?: PanelCameraState): PanelWalk {
  const text = (selector: string) => hud.querySelector(selector)?.textContent?.trim() ?? ''
  const upload = hud.querySelector<HTMLButtonElement>('.fp-cam-sending')
  const card = hud.querySelector<HTMLElement>('.fp-guide')
  const blocked = !!hud.querySelector('.fp-coach.is-block')
  const hint = text('.fp-coach-hint:not([hidden])')
  const guiding = card && !card.hidden && !blocked && !hint
  // The generic gold-tab cue must never mask a completed rescan. Show
  // the actual acknowledgement and evidence instead of asking again.
  const target = guiding && tabs && !card.classList.contains('is-done') ? guideTarget(card) : undefined
  // Same-name tags all highlight together. Count sightings without claiming unique objects.
  const counts = new Map<string, number>()
  if (page === 'ask' || page === 'things') for (const label of labels) {
    const kind = label.trim().toLowerCase()
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const views = /^(\d+)\/(\d+)$/.exec(hud.querySelector<HTMLElement>('.fp-cam-panel')?.dataset?.views ?? '')
  const pages = Math.max(1, Math.ceil(counts.size / PAGE_SIZE))
  const at = page === 'ask' ? 0 : Math.max(0, Math.min(pages - 1, index))
  const names = page === 'ask' ? reviewLabels(counts) : [...counts.keys()].slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE)
  return {
    page,
    timer: text('.fp-cam-timer:not([hidden]) .fp-pill-label'),
    sending: upload && !upload.hidden ? upload.textContent?.trim() ?? '' : '',
    guide: !card ? undefined : card.hidden ? 'available'
      : guiding && card.classList.contains('is-done') ? 'done'
      : guiding && card.classList.contains('has-next-tip') ? 'tip'
      : guiding && card.classList.contains('can-skip') ? 'skippable' : 'active',
    coach: target && tabs ? targetCue(target, tabs.highlightedCount(target.keys), camera)
      : text(guiding ? '.fp-guide-title' : '.fp-coach-line'),
    context: target ? (target.mode === 'find' ? 'Find · ' : 'Check · ') + target.kind
      : text(guiding ? '.fp-guide-detail' : '.fp-coach-ctx:not([hidden])'),
    hint,
    blocked,
    ready: !!hud.querySelector('.fp-cam-finish.is-ready'),
    ...(views ? { views: { done: Number(views[1]), total: Number(views[2]) } } : {}),
    things: Number(text('.fp-cam-count')) || 0,
    labels: names,
    labelCounts: names.map(name => counts.get(name)!),
    pageIndex: at,
    pageCount: pages,
  }
}

const NIGHT = '#041620'
const SAGE = '#c5e8dc'
const WHITE = '#f3faf7'
const AMBER = '#ffcb79'

/** Copy only the live footprint's own tile, trail, dot and arrow geometry. The source is already
 * cropped and oriented for the phone. Drawing primitives avoids image decoding or external URLs. */
function drawMap(ctx: CanvasRenderingContext2D, svg: SVGSVGElement): void {
  const { width, height } = svg.viewBox.baseVal
  if (!width || !height) return
  ctx.save()
  ctx.translate(36, 145)
  const scale = 242 / Math.max(width, height)
  ctx.scale(scale, scale)
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  for (const tile of svg.querySelectorAll<SVGRectElement>('.fp-tiles rect')) {
    const args = [tile.x.baseVal.value, tile.y.baseVal.value, tile.width.baseVal.value, tile.height.baseVal.value] as const
    if (tile.classList.contains('fp-unseen')) {
      ctx.strokeStyle = '#91a5aa'
      ctx.strokeRect(...args)
    } else {
      ctx.fillStyle = SAGE
      ctx.fillRect(...args)
    }
  }
  const goal = svg.querySelector<SVGCircleElement>('.fp-guide-tile')
  if (goal) {
    ctx.beginPath()
    ctx.arc(goal.cx.baseVal.value, goal.cy.baseVal.value, goal.r.baseVal.value, 0, Math.PI * 2)
    ctx.strokeStyle = AMBER
    ctx.lineWidth = 2.5
    ctx.stroke()
  }
  for (const path of svg.querySelectorAll<SVGPathElement>('.fp-trail, .fp-casing, .fp-wedge, .fp-you')) {
    const shape = new Path2D(path.getAttribute('d') ?? '')
    ctx.lineWidth = Number(path.getAttribute('stroke-width')) || 2
    if (path.classList.contains('fp-wedge')) {
      ctx.fillStyle = 'rgba(58,231,186,.3)'
      ctx.fill(shape)
    } else if (path.classList.contains('fp-you')) {
      ctx.save()
      const transforms = (path.parentNode as SVGGElement).transform.baseVal
      for (let i = 0; i < transforms.numberOfItems; i++) {
        const m = transforms.getItem(i).matrix
        ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f)
      }
      ctx.strokeStyle = NIGHT
      ctx.fillStyle = SAGE
      ctx.stroke(shape)
      ctx.fill(shape)
      ctx.restore()
    } else {
      ctx.strokeStyle = path.classList.contains('fp-trail') ? '#3ae7ba' : NIGHT
      ctx.stroke(shape)
    }
  }
  for (const dot of svg.querySelectorAll<SVGCircleElement>('.fp-dot')) {
    ctx.beginPath()
    ctx.arc(dot.cx.baseVal.value, dot.cy.baseVal.value, dot.r.baseVal.value, 0, 2 * Math.PI)
    ctx.fillStyle = NIGHT
    ctx.fill()
  }
  ctx.restore()
}

/** Draw the current page above the same hit rectangles the controller and hand rays see. */
export function drawWalk(ctx: CanvasRenderingContext2D, state: PanelState, walk: PanelWalk, map: SVGSVGElement | null): void {
  const text = (words: string, x: number, y: number, width: number, px = 28, tint = WHITE, weight = 600) => {
    ctx.fillStyle = tint
    ctx.font = `${weight} ${px}px Manrope, system-ui, sans-serif`
    let shown = words.slice(0, 128)
    if (ctx.measureText(shown).width > width) {
      while (shown && ctx.measureText(shown + '…').width > width) shown = shown.slice(0, -1)
      shown += '…'
    }
    ctx.fillText(shown, x, y)
  }
  const preview = state.camera === 'no-images' && !state.streaming
  const live = state.camera === 'live'
  const camera = state.camera ? cameraLine(state.camera) : ''
  const status = preview ? 'Camera images unavailable' : camera
  const rec = live ? ALERT_INK : SAGE
  const sending = state.streaming ? `${walk.sending || 'Photos for 3D'} · ${state.sent} sent` : 'Photos for 3D off'
  if (walk.page === 'walk') {
    paintWell(ctx, 32, 28, 184, 64)
    paintWell(ctx, 230, 28, walk.guide ? 226 : 418, 64)
    ctx.beginPath()
    ctx.arc(59, 60, 9, 0, Math.PI * 2)
    ctx.fillStyle = live ? '#ff8080' : rec
    ctx.fill()
    text(preview ? 'Preview' : walk.timer || 'Starting', 80, 42, 128, 28)
    // Camera frames may still be live when automatic 3D photos are off.
    // Keep the red camera indicator independent of the upload setting.
    const summary = preview ? 'No images' : state.streaming
      ? (/Offline|Not sending/.test(sending) ? 'Not sending' : state.sent + ' sent') : '3D photos off'
    text(walk.guide ? summary : preview ? status : sending, 250, 42, walk.guide ? 192 : 375,
      27, /Offline|Not sending/.test(sending) ? AMBER : WHITE)
    if (map) {
      paintWell(ctx, 32, 116, 250, 300)
      drawMap(ctx, map)
    }
    const left = map ? 302 : 40
    const space = 840 - left
    text(walk.context || 'Companion Scan', left, 119, space, 25, SAGE)
    const blocked = state.camera === 'off' || state.camera === 'stalled' || state.camera === 'timeout'
    const guiding = !!walk.guide && walk.guide !== 'available'
    const guidance = (preview && !guiding && !walk.blocked ? 'Look around to check the room.'
      : walk.coach || state.sweepHint || state.status) || 'Look around the room.'
    const remaining = guidance.split(/\s+/)
    for (let i = 0; i < 3 && remaining.length; i++) {
      ctx.font = '700 33px Manrope, system-ui, sans-serif'
      let line = remaining.shift()!
      while (remaining.length && ctx.measureText(line + ' ' + remaining[0]).width <= space) line += ' ' + remaining.shift()
      if (i === 2 && remaining.length) line += ' ' + remaining.join(' ')
      text(line, left, 158 + i * 40, space, 33, walk.blocked ? AMBER : WHITE, 700)
    }
    const said = state.note || walk.hint || state.sweepHint?.match(/Object arc.*/)?.[0]
    // How far the room is, so a person knows when to finish. The room's counts are in More.
    if (!said && walk.views && !guiding && !preview) {
      const { done, total } = walk.views
      text(`${done} of ${total} views`, left, 285, space, 24, SAGE)
      const bar = (width: number, tint: string) => {
        ctx.beginPath()
        ctx.roundRect(left, 319, width, 10, 5)
        ctx.fillStyle = tint
        ctx.fill()
      }
      bar(space, 'rgba(197,232,220,.2)')
      if (done > 0) bar(space * done / total, '#3ae7ba')
    } else text(said || roomLine(state), left, 293, space, 24, SAGE)
    text(!preview ? (state.camera === 'off' ? 'Camera off · tracking only' : camera) : 'Tracking only',
      left, 344, guiding && walk.canChat ? 640 - left : space, 24, blocked ? AMBER : rec)
    return
  }
  if (walk.page === 'ask' || walk.page === 'chat') {
    ctx.beginPath()
    ctx.arc(58, 61, 15, 0, Math.PI * 2)
    ctx.fillStyle = '#55efae'
    ctx.fill()
    text('Ask Companion', 90, 37, 360, 38, WHITE, 700)
    if (live) text('● REC', 478, 49, 140, 26, rec)
    if (walk.conversation) {
      if (preview) text('No images', 465, 49, 180, 26, AMBER)
      text(walk.conversation.title, 40, 102, 800, 25, SAGE)
      walk.conversation.lines.forEach((line, i) => text(line, 40, 144 + i * 38, 800, 30))
      return
    }
    const source = preview ? 'On this headset · Tracking only' : 'On this headset · Current walk'
    text(source + (walk.things ? ` · ${walk.things} ${walk.things === 1 ? 'thing' : 'things'}` : ''), 40, 96, 800, 25, SAGE)
    if (walk.guide && walk.labels.length) {
      const repeated = (walk.labelCounts?.[0] ?? 0) > 1
      text(state.note || (repeated ? 'Choose one to check for duplicates.' : 'Choose a thing to find it.'),
        40, 140, 800, 28, state.note ? AMBER : WHITE)
    } else {
      text(state.note || (walk.labels.length ? 'Open All things to review the walk.' : 'No things found yet.'), 40, 152, 800, 33, state.note ? AMBER : WHITE)
      text(preview ? 'Practice a room scan with the guide.'
        : state.scene ? 'Add a thing or follow the guide.' : 'Use the guide to check coverage.',
        40, 211, 800, 29)
    }
    text(roomLine(state) || 'Check things in person before relying on them.', 40, 289, 800, 26, SAGE)
    return
  }
  if (walk.page === 'things') {
    text(`Things   ${walk.things}`, 40, 40, 600, 38, SAGE)
    if (live) text('● REC', 333, 48, 136, 26, rec)
    if (walk.pageCount > 1) text(`${walk.pageIndex + 1} / ${walk.pageCount}`, 482, 48, 158)
    if (!walk.labels.length) text('No things found yet.', 40, 148, 800)
    if (walk.guide && state.note) text(state.note, 40, 92, 600, 24, AMBER)
    if (!walk.guide) for (const [index, label] of walk.labels.entries()) {
      text(`${walk.pageIndex * PAGE_SIZE + index + 1}`, 40, 118 + index * 52, 70, 27, SAGE)
      text(thingTitle(label), 118, 118 + index * 52, 704, 31)
    }
    return
  }
  text('More', 40, 40, 600, 38, SAGE)
  text(state.camera === 'off' ? 'Camera off · tracking only' : status, 40, 112, 800, 28, rec)
  text(preview ? 'Tracking only' : sending, 40, 156, 800)
  const room = state.debug && state.scene ? sceneLine(state.scene) : roomLine(state)
  if (room) text(room, 40, 200, 800, 27)
  if (state.debug) text(state.pose, 40, 244, 800, 24, SAGE)
  // Tracking is the ordinary state: only what departs from it is said. The count of photos read for names
  // (../ui/scan-summary.ts tallyLine) is no warning, and reads as a second, different count of the photos sent.
  const ordinary = state.status === 'Tracking' || /^[\d,]+ photos? · /.test(state.status)
  const said = state.note || (ordinary ? '' : state.status)
  if (said) text(said, 40, state.debug ? 286 : 244, 800, 25, AMBER)
}
