import { button, el, labelled } from './dom.ts'
import {
  attachFrame,
  PLAN_LIMIT,
  readScanPlan,
  replacementIssue,
  samePlans,
  savedPlans,
} from './plan-attach-file.ts'
import { isUploadTime, type Visit } from './spatialVisits.ts'
import type { Dialogue, Plan, Plans } from './guideChannel.ts'
import type { VisitSelection } from './visitSelection.ts'
import './plan-attach.css'

function preview(plan: Plan) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  const points = plan.outlines.flat()
  const xs = points.map(([x]) => x)
  const zs = points.map(([, z]) => z)
  const x = Math.min(...xs),
    z = Math.min(...zs)
  svg.setAttribute(
    'viewBox',
    [x - 0.25, z - 0.25, Math.max(...xs) - x + 0.5, Math.max(...zs) - z + 0.5].join(' '),
  )
  function path(d: string, kind: string) {
    const item = document.createElementNS(ns, 'path')
    item.setAttribute('d', d)
    item.setAttribute('class', kind)
    item.setAttribute('vector-effect', 'non-scaling-stroke')
    svg.append(item)
  }
  for (const outline of plan.outlines) path('M' + outline.join('L') + 'Z', 'outline')
  for (const wall of plan.walls) path('M' + wall.join(' '), 'wall')
  for (const opening of plan.openings) path('M' + opening.join(' '), 'opening')
  return svg
}

function slot(record: string, visit: Visit, changed: () => void, existing?: Plan) {
  const box = el('fieldset')
  const input = el('input')
  input.type = 'file'
  input.accept = '.json,application/json'
  input.setAttribute('aria-label', 'Floor plan for record ' + record)
  const result = el('div', 'sg-plan-result')
  result.setAttribute('role', 'status')
  const verify = el('input')
  verify.type = 'checkbox'
  const confirmation = labelled(
    'This plan matches record ' + record + ' in origin, direction and metre scale.',
    verify,
  )
  confirmation.hidden = true
  const date = (isUploadTime(visit) ? 'Uploaded ' : 'Captured ') + new Date(visit.observedAt).toLocaleString()
  box.append(el('legend', '', 'Record ' + record), el('div', 'sg-helper', date), input, result, confirmation)
  let plan: Plan | undefined = existing
  function show(p: Plan) {
    const rooms = p.outlines.length,
      doors = p.openings.length
    const summary = el('div')
    summary.append(
      el(
        'span',
        '',
        rooms + (rooms === 1 ? ' room' : ' rooms') + ' · ' + doors + (doors === 1 ? ' doorway' : ' doorways'),
      ),
    )
    confirmation.hidden = !visit.aligned || !visit.frameId
    if (confirmation.hidden) summary.append(el('div', 'sg-helper', 'Independent plan · visit unaligned'))
    result.replaceChildren(preview(p), summary)
  }
  if (existing) {
    show(existing)
    verify.checked = !!existing.frameId
  }
  verify.onchange = changed
  let generation = 0
  input.onchange = async () => {
    const token = ++generation
    const file = input.files?.[0]
    plan = undefined
    verify.checked = false
    confirmation.hidden = true
    changed()
    result.replaceChildren()
    if (!file) return
    if (file.size > PLAN_LIMIT) {
      result.textContent = 'Choose a floor plan under 2 MiB.'
      return
    }
    result.textContent = 'Reading plan…'
    try {
      const text = await file.text()
      if (token !== generation || !box.isConnected) return
      plan = readScanPlan(text)
      show(plan)
    } catch {
      if (token !== generation || !box.isConnected) return
      plan = undefined
      result.textContent =
        'Choose a single-level Scan floor plan JSON in metres with a closed room and walls.'
    }
    changed()
  }
  return {
    box,
    ready: () => !!plan,
    value: () => attachFrame(plan!, visit, verify.checked),
  }
}

interface Host {
  plans(): Plans | undefined
  blocked(): boolean
  saved(): void
}

/** A fresh read pins the version for this confirmation. Never retry an unconfirmed write. */
export function planAttachment(selection: VisitSelection, dialogue: Dialogue, host: Host) {
  let dialog: HTMLDialogElement | undefined
  const launch = button('Add floor plans', () => {
    if (!selection.current() || host.blocked() || dialog) return
    const previous = host.plans()
    const sheet = el('dialog', 'sg-plan-attach')
    dialog = sheet
    const title = el('h2', '', previous ? 'Replace floor plans' : 'Add floor plans')
    title.id = 'sg-attach-title'
    sheet.setAttribute('aria-labelledby', title.id)
    const status = el('p', 'sg-helper', 'Checking the latest visit records…')
    status.setAttribute('role', 'status')
    let version: number | undefined
    let writing = false
    const active = () => sheet.open && selection.current()
    const dismiss = button('Cancel', () => sheet.close())
    const consent = el('input')
    consent.type = 'checkbox'
    const confirm = labelled(
      'Replace the changed plans in Memory. This supersedes the previous outlines and frame choices.',
      consent,
    )
    confirm.hidden = !previous
    const save = button(previous ? 'Replace in Memory' : 'Save both to Memory', async () => {
      if (
        !active() ||
        writing ||
        host.blocked() ||
        version === undefined ||
        !a.ready() ||
        !b.ready() ||
        (previous && !consent.checked)
      )
        return
      const plans: Plans = [a.value(), b.value()]
      writing = a.box.disabled = b.box.disabled = consent.disabled = dismiss.disabled = save.disabled = true
      status.textContent = 'Checking and saving floor plans…'
      let issue: string | undefined
      try {
        if (previous) issue = await replacementIssue(dialogue, previous, plans)
        if (!active()) return
        if (!issue && (host.blocked() || !samePlans(previous, host.plans())))
          issue = 'Review changed. Close and refresh before saving.'
        if (!issue) {
          const receipt = await dialogue.request({ action: 'plans', version, plans })
          if (active() && savedPlans(receipt, version, plans)) return host.saved()
        }
      } catch {
        // A lost acknowledgement can still mean the request was committed.
      }
      if (!active()) return
      status.textContent =
        issue ||
        'Save unconfirmed. Reopen these visits in Memory and check for changes, saved layouts or room anchors before trying again.'
      writing = dismiss.disabled = false
      dismiss.textContent = 'Close'
    })
    save.className = 'sg-fill'
    save.disabled = true
    function update() {
      save.disabled =
        writing || version === undefined || !a.ready() || !b.ready() || (!!previous && !consent.checked)
    }
    function changed() {
      consent.checked = false
      update()
    }
    consent.onchange = update
    const a = slot('A', selection.pair.before, changed, previous?.[0])
    const b = slot('B', selection.pair.after, changed, previous?.[1])
    const row = el('div', 'sg-row')
    row.append(dismiss, save)
    sheet.append(
      title,
      el(
        'p',
        '',
        previous
          ? 'Choose a corrected Scan JSON or update an alignment. Leave unchanged plans as they are. Detach any room anchors and review saved layouts first.'
          : 'Choose a Scan floor plan JSON for each visit. Only room outlines, walls and doorways are saved.',
      ),
      el(
        'p',
        'sg-helper',
        'Leave alignment unchecked if unsure. Only verified plans can use scanned object positions.',
      ),
      a.box,
      b.box,
      confirm,
      el('p', '', 'Saving ends this review. Reopen both visits in Memory to use the plans.'),
      status,
      row,
    )
    sheet.oncancel = (event) => {
      if (writing) event.preventDefault()
    }
    sheet.onclose = () => {
      sheet.remove()
      dialog = undefined
    }
    document.body.append(sheet)
    sheet.showModal()
    void dialogue
      .request({ action: 'read' })
      .then((state) => {
        if (!active()) return
        if (!samePlans(previous, state.plans)) {
          status.textContent = 'The saved plans changed. Reopen these visits in Memory to review them.'
          return
        }
        if (previous && !dialogue.room) {
          status.textContent = 'Reopen with room access to check existing anchors before replacing plans.'
          return
        }
        version = state.version
        status.textContent = ''
        update()
      })
      .catch(() => {
        if (active()) status.textContent = 'Could not check Memory. Close and refresh the conversation.'
      })
  })
  launch.hidden = true
  return { launch, dispose: () => dialog?.remove() }
}
