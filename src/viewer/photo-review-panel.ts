import { saveFile } from '../shared/save-file.ts'
import { button, el } from './guide/dom.ts'
import type { PhotoIssue, PhotoReport, PhotoView } from './photo-review-types.ts'
import './photo-review.css'

interface ReviewOptions {
  title: string
  current(): boolean
  run(signal: AbortSignal): Promise<PhotoReport>
  apply?(issue: PhotoIssue, dx: number, dy: number): Promise<string>
}

const labels = {
  alignment: 'Offset',
  surface: 'Surface',
  coverage: 'Missing detail',
}
const suggestions = {
  alignment: 'Check the offset against a second view before moving this tag.',
  surface: 'Compare the boundary and finish with a photo taken from another angle.',
  coverage: 'Capture a second angle to fill this area, then rebuild the surface.',
}

function proposal(issue: PhotoIssue) {
  return {
    issue,
    dx: issue.kind === 'coverage' ? 0 : issue.dx,
    dy: issue.kind === 'coverage' ? 0 : issue.dy,
    size: 100,
    action: 'Capture another angle',
    note: issue.suggestion?.trim() || suggestions[issue.kind],
    state: 'edit' as 'edit' | 'kept' | 'dismissed' | 'staged',
  }
}
type Proposal = ReturnType<typeof proposal>

function snapshot({ dx, dy, size, action, note, state }: Proposal) {
  return JSON.stringify([dx, dy, size, action, note, state])
}

// Recompute from the untouched detection to avoid rounding drift after a resize.
function region({ issue, size }: Proposal): PhotoIssue['box'] {
  const [left, top, right, bottom] = issue.box
  const x = ((right - left) * (size - 100)) / 200
  const y = ((bottom - top) * (size - 100)) / 200
  return [Math.max(0, left - x), Math.max(0, top - y), Math.min(1, right + x), Math.min(1, bottom + y)]
}

function workspace() {
  const dialog = el('dialog', 'photo-review')
  dialog.setAttribute('aria-labelledby', 'rv-title')
  // Only static markup. Content from scans and the worker goes through textContent.
  dialog.innerHTML = `
    <header>
      <div><h2 id="rv-title">Photo review</h2><p class="rv-name"></p></div>
      <button type="button" class="rv-close" aria-label="Close photo review" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>
      </button>
    </header>
    <div class="rv-wait" role="status"></div>
    <div class="rv-body" hidden>
      <section class="rv-compare" aria-label="Photo and reconstruction">
        <div class="rv-strip">
          <select class="rv-frames" aria-label="Review frame"></select>
          <div class="rv-modes" role="group" aria-label="Image view">
            <button type="button" data-mode="photo">Photo</button>
            <button type="button" data-mode="split">Split</button>
            <button type="button" data-mode="render">Render</button>
          </div>
        </div>
        <div class="rv-stage">
          <div class="rv-pair">
            <img class="rv-source" alt="Source photograph" draggable="false">
            <div class="rv-result">
              <img alt="Reconstruction" draggable="false">
              <img class="rv-patch" alt="" draggable="false">
            </div>
            <div class="rv-mark" hidden></div>
            <div class="rv-divider" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M8 8l-4 4 4 4m8-8 4 4-4 4"/></svg>
            </div>
            <input type="range" min="0" max="100" value="50" aria-label="Photo on left, render on right">
          </div>
        </div>
        <div class="rv-camera"><strong></strong><span></span><p></p></div>
      </section>
      <aside aria-label="Reconstruction issues">
        <h3>Review priorities</h3>
        <div class="rv-ranks"></div>
        <p class="rv-empty"></p>
        <section class="rv-edit">
          <h3>Proposed correction</h3>
          <p class="rv-detail"></p>
          <div class="rv-shift">
            <label>Right (px)<input type="number" step="any" required></label>
            <label>Down (px)<input type="number" step="any" required></label>
          </div>
          <div class="rv-repair" hidden>
            <label>Repair action
              <select>
                <option>Capture another angle</option>
                <option>Separate foreground edge</option>
                <option>Rebuild thin structure</option>
                <option>Fit a plane</option>
              </select>
            </label>
            <label>
              <span>Region size <strong></strong></span>
              <input type="range" aria-label="Region size" min="25" max="175" value="100">
            </label>
          </div>
          <p class="rv-preview"></p>
          <label>Correction note<textarea rows="2" maxlength="400"></textarea></label>
          <div class="rv-actions">
            <button type="button" class="rv-reset">Reset</button>
            <button type="button" class="rv-dismiss">Dismiss</button>
            <button type="button" class="rv-keep">Keep proposal</button>
          </div>
          <div class="rv-stage-action" hidden>
            <label><input type="checkbox">I checked the scan origin and the tag’s 3D placement.</label>
            <button type="button">Apply to editor draft</button>
          </div>
        </section>
      </aside>
    </div>
    <footer hidden>
      <p role="status" aria-live="polite"></p>
      <button type="button" class="rv-save">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>
        <span>Export draft</span>
      </button>
    </footer>`
  return dialog
}

/** The native range control supports keyboard, pointer, touch and screen readers.
 * Only pixels within the selected rectangle move. Source and render stay intact. */
function comparison(dialog: HTMLDialogElement) {
  const stage = dialog.querySelector<HTMLElement>('.rv-stage')!
  const pair = dialog.querySelector<HTMLElement>('.rv-pair')!
  const source = pair.querySelector<HTMLImageElement>('.rv-source')!
  const render = pair.querySelector<HTMLImageElement>('.rv-result img')!
  const patch = pair.querySelector<HTMLImageElement>('.rv-patch')!
  const marker = pair.querySelector<HTMLElement>('.rv-mark')!
  const wipe = pair.querySelector<HTMLInputElement>('input')!
  const modes = dialog.querySelectorAll<HTMLButtonElement>('[data-mode]')
  let frame: PhotoView | undefined
  let previous: Proposal | undefined
  const fit = () => {
    if (!frame) return
    const scale = Math.min(stage.clientWidth / frame.width, stage.clientHeight / frame.height)
    pair.style.setProperty('--width', frame.width * scale + 'px')
    pair.style.setProperty('--height', frame.height * scale + 'px')
  }
  const resize = new ResizeObserver(fit)
  resize.observe(stage)
  function split() {
    pair.style.setProperty('--split', wipe.value + '%')
    wipe.setAttribute('aria-valuetext', wipe.value + '% photo, ' + (100 - wipe.valueAsNumber) + '% render')
  }
  wipe.oninput = split
  function mode(name: string) {
    for (const control of modes) control.setAttribute('aria-pressed', String(control.dataset.mode === name))
    pair.dataset.view = name
    wipe.hidden = name !== 'split'
  }
  for (const control of modes) control.onclick = () => mode(control.dataset.mode!)
  mode('split')
  split()
  return {
    show(view: PhotoView, selected?: Proposal) {
      if (view !== frame) {
        frame = view
        source.src = view.photo
        render.src = patch.src = view.render
        fit()
      }
      marker.hidden = patch.hidden = !selected || selected.state === 'dismissed'
      if (!selected || marker.hidden) {
        if (previous) {
          wipe.value = '50'
          split()
        }
        previous = undefined
        return
      }
      const [left, top, right, bottom] = region(selected)
      if (selected !== previous) {
        previous = selected
        wipe.valueAsNumber = Math.max(8, Math.min(92, 50 * (left + right)))
        pair.style.setProperty('--handle', top + bottom > 1 ? '20%' : '80%')
        split()
      }
      for (const [key, value] of Object.entries({
        left,
        top,
        right,
        bottom,
        dx: selected.dx,
        dy: selected.dy,
      }))
        pair.style.setProperty('--' + key, 100 * value + '%')
      patch.hidden = selected.dx === 0 && selected.dy === 0
    },
    close() {
      resize.disconnect()
    },
  }
}

export function openPhotoReview(options: ReviewOptions): void {
  if (!options.current() || document.querySelector('dialog.photo-review[open]')) return
  const dialog = workspace()
  const get = <T extends HTMLElement = HTMLElement>(query: string) => dialog.querySelector<T>(query)!
  const wait = get('.rv-wait')
  const body = get('.rv-body')
  const footer = get('footer')
  const status = get('footer p')
  const save = get<HTMLButtonElement>('.rv-save')
  const frames = get<HTMLSelectElement>('.rv-frames')
  const list = get('.rv-ranks')
  const detail = get('.rv-edit')
  const [x, y] = dialog.querySelectorAll<HTMLInputElement>('.rv-shift input')
  const repair = get('.rv-repair')
  const action = get<HTMLSelectElement>('.rv-repair select')
  const size = get<HTMLInputElement>('.rv-repair input')
  const note = get<HTMLTextAreaElement>('textarea')
  const keep = get<HTMLButtonElement>('.rv-keep')
  const dismiss = get<HTMLButtonElement>('.rv-dismiss')
  const stage = get('.rv-stage-action')
  const check = get<HTMLInputElement>('.rv-stage-action input')
  const apply = get<HTMLButtonElement>('.rv-stage-action button')
  const abort = new AbortController()
  const image = comparison(dialog)
  let report: PhotoReport
  let drafts: Proposal[] = []
  let selected: Proposal | undefined
  let frame: PhotoView
  const unsaved = () =>
    drafts.some(
      (d, i) =>
        d.state !== 'dismissed' && snapshot(d) !== snapshot(proposal(d.issue)) && snapshot(d) !== exported[i],
    )
  let exported: string[] = []
  let busy = false

  function close() {
    abort.abort()
    clearInterval(watch)
    image.close()
    if (dialog.open) dialog.close()
    dialog.remove()
  }
  function current() {
    if (!dialog.open || !options.current()) close()
    return !abort.signal.aborted
  }
  function leave() {
    if (!unsaved() || confirm('Close without exporting your proposal changes?')) close()
  }
  const watch = setInterval(current, 350)
  get('.rv-name').textContent = options.title
  get('.rv-close').onclick = leave
  // Editor shortcuts must not step the underlying walk or cancel a newly staged move.
  dialog.addEventListener('keydown', (event) => event.stopPropagation())
  dialog.oncancel = (event) => {
    event.preventDefault()
    leave()
  }
  dialog.onclose = close
  document.body.append(dialog)
  dialog.showModal()

  const kept = () => drafts.filter((d) => d.state === 'kept' || d.state === 'staged')
  function controls() {
    body.inert = busy
    const count = kept().length
    save.disabled = busy || (!count && !report.views.some((v) => v.recovered))
    get('.rv-save span').textContent = count ? 'Export draft' : 'Export cameras'
    status.textContent = count
      ? count + (count === 1 ? ' proposal' : ' proposals') + ' kept · Original preserved'
      : 'Draft only · Original scan preserved'
    for (const [i, element] of Array.from(list.children).entries()) {
      const d = drafts[i]
      element.setAttribute('aria-pressed', String(d === selected))
      const issue = d.issue
      element.querySelector('small')!.textContent =
        d.state === 'edit'
          ? labels[issue.kind] + ' · ' + issue.views + (issue.views === 1 ? ' view' : ' views')
          : { dismissed: 'Dismissed', kept: 'Kept', staged: 'Staged in editor' }[d.state]
    }
    image.show(frame, selected)
    if (!selected) return
    const { issue, state, dx, dy } = selected
    const staged = state === 'staged'
    const coverage = issue.kind === 'coverage'
    get('.rv-shift').hidden = coverage
    repair.hidden = !coverage
    get('.rv-repair strong').textContent = selected.size + '%'
    size.setAttribute('aria-valuetext', selected.size + '% of the detected region')
    const valid = (coverage || (x.validity.valid && y.validity.valid)) && !!note.value.trim()
    keep.disabled = !valid || state !== 'edit'
    keep.textContent = staged ? 'Staged' : state === 'kept' ? 'Kept' : 'Keep proposal'
    dismiss.textContent = state === 'dismissed' ? 'Restore' : 'Dismiss'
    dismiss.disabled = get<HTMLButtonElement>('.rv-reset').disabled = staged
    note.disabled = action.disabled = size.disabled = state === 'dismissed' || staged
    x.disabled = y.disabled = note.disabled || coverage
    // offsetPoint rejects large displacements. Keep the note exportable in that case.
    const tooFar = Math.hypot(dx, dy) > 0.25
    stage.hidden =
      !options.apply ||
      !issue.targetId ||
      (!!frame.recovered && frame.recovered.seedFrameId !== frame.frame) ||
      issue.kind !== 'alignment' ||
      state !== 'kept' ||
      !(dx || dy) ||
      tooFar
    apply.disabled = stage.hidden || !check.checked
    get('.rv-preview').textContent = !note.value.trim()
      ? 'Add a correction note.'
      : coverage
        ? 'The outline marks the area to repair. Export the proposal to keep it.'
        : !valid
          ? 'Keep the offsets within the image size.'
          : tooFar
            ? 'Too far to move a tag safely. Export this note for manual review.'
            : dx || dy
              ? 'Pixel preview on the render. Negative values move left or up.'
              : 'Offsets preview only this region of the render.'
  }

  function show(view: PhotoView, draft?: Proposal) {
    selected = draft
    frame = view
    check.checked = false
    frames.selectedIndex = report.views.indexOf(frame)
    const camera = view.camera
    const unresolved = camera.mode === 'unresolved'
    get('.rv-camera strong').textContent = {
      rotation: 'Rotation only',
      pose: 'Position and rotation',
      unresolved: 'Unresolved camera',
    }[camera.mode]
    get('.rv-camera span').textContent = unresolved
      ? 'Unaligned images'
      : camera.inliers +
        ' inliers · ' +
        camera.heldOut +
        ' held-out matches' +
        (camera.errorPx === null ? '' : ' · ' + camera.errorPx.toFixed(2) + ' px error')
    get('.rv-camera p').textContent =
      camera.mode === 'rotation' && (!view.recovered || view.recovered.seedFrameId === view.frame)
        ? 'This view supports direction only. Move sideways to measure depth.'
        : camera.reason
    detail.hidden = !draft
    const empty = get('.rv-empty')
    empty.hidden = !!draft
    empty.textContent = unresolved
      ? 'This camera could not be matched. Try a photo with more shared detail.'
      : drafts.length
        ? 'No priority issue in this frame. Pick an issue above to inspect it.'
        : 'No supported discrepancies in the compared regions. Unseen surfaces still need review.'
    if (draft) {
      get('.rv-detail').textContent = draft.issue.detail
      for (const [input, size, n] of [
        [x, view.width, draft.dx],
        [y, view.height, draft.dy],
      ] as const) {
        input.min = String(-size)
        input.max = String(size)
        input.valueAsNumber = Math.round(n * size * 100) / 100
      }
      action.value = draft.action
      size.valueAsNumber = draft.size
      note.value = draft.note
    }
    controls()
  }
  function choose(draft: Proposal) {
    const view = report.views.find((v) => v.frame === draft.issue.frame)
    if (view) show(view, draft)
  }
  frames.onchange = () => {
    const view = report.views[frames.selectedIndex]
    show(
      view,
      drafts.find((d) => d.issue.frame === view.frame),
    )
  }
  function edit(event: Event) {
    if (!selected) return
    if (event.target === x && x.validity.valid) selected.dx = x.valueAsNumber / frame.width
    if (event.target === y && y.validity.valid) selected.dy = y.valueAsNumber / frame.height
    selected.size = size.valueAsNumber
    selected.action = action.value
    selected.note = note.value
    selected.state = 'edit'
    check.checked = false
    controls()
  }
  x.oninput = y.oninput = note.oninput = size.oninput = action.onchange = edit
  get('.rv-reset').onclick = () => {
    if (!selected) return
    Object.assign(selected, proposal(selected.issue))
    choose(selected)
  }
  dismiss.onclick = () => {
    if (!selected) return
    selected.state = selected.state === 'dismissed' ? 'edit' : 'dismissed'
    choose(selected)
  }
  keep.onclick = () => {
    if (!selected || !current()) return
    selected.state = 'kept'
    controls()
  }
  check.onchange = controls
  apply.onclick = async () => {
    if (!selected || !options.apply || !current() || apply.disabled || busy) return
    busy = true
    controls()
    let message: string
    try {
      message = await options.apply(selected.issue, selected.dx, selected.dy)
      selected.state = 'staged'
    } catch (e) {
      message = e instanceof Error ? e.message : 'Unable to stage this change. Reopen the scan and try again.'
    }
    if (!current()) return
    busy = false
    controls()
    status.textContent = message
    if (selected.state === 'staged') get<HTMLButtonElement>('.rv-close').focus()
  }
  save.onclick = async () => {
    if (!current() || busy || save.disabled) return
    const cameraOnly = !kept().length
    busy = true
    controls()
    // Never serialize the views directly. They contain the photos and rendered pixels.
    const packet = {
      schema: 'companion.photo-corrections.v1',
      scanId: report.scanId,
      revision: report.revision,
      coordinates: 'Image fractions from top left, positive right and down',
      views: report.views.map(({ frame, width, height, camera, recovered }) => {
        const { mode, reason, inliers, heldOut, errorPx, rotation, translation } = camera
        return {
          frame,
          width,
          height,
          recovered,
          camera: { mode, reason, inliers, heldOut, errorPx, rotation, translation },
        }
      }),
      proposals: kept().map((draft) => {
        const { issue, dx, dy, note, state, action } = draft
        const { frame, targetId, label, kind, score, views, detail } = issue
        return {
          frame,
          targetId,
          label,
          box: region(draft),
          ...(kind === 'coverage' ? { originalBox: issue.box, action } : { dx, dy }),
          kind,
          score,
          views,
          detail,
          note: note.trim(),
          staged: state === 'staged',
        }
      }),
    }
    let message = 'Export cancelled.'
    try {
      const file = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' })
      const result = await saveFile(
        document,
        cameraOnly ? 'photo-cameras.json' : 'photo-corrections.json',
        file,
        abort.signal,
      )
      if (result !== 'left') {
        exported = drafts.map((d) => (d.state === 'kept' || d.state === 'staged' ? snapshot(d) : ''))
        message = cameraOnly ? 'Cameras exported without photos.' : 'Draft exported without photos.'
      }
    } catch {
      message = 'Could not export. Your changes are still here.'
    }
    if (!current()) return
    busy = false
    controls()
    status.textContent = message
  }

  async function load() {
    wait.textContent = 'Matching camera views and checking the reconstruction…'
    try {
      report = await options.run(abort.signal)
      if (!current()) return
      if (!report.views.length) throw Error('No photos available. Add overlapping views to the scan.')
      for (const i of report.views.keys())
        frames.add(new Option('Photo ' + (i + 1) + ' of ' + report.views.length, String(i)))
      drafts = report.issues
        .filter((issue) =>
          report.views.some((v) => v.frame === issue.frame && v.camera.mode !== 'unresolved'),
        )
        .slice(0, 3)
        .map(proposal)
      for (const [i, d] of drafts.entries()) {
        const item = button('', () => choose(d))
        const caption = el('span')
        let label = d.issue.label
        if (!d.issue.targetId && label === 'Unassigned region') {
          const [x, y, u, v] = d.issue.box
          const row = ['Upper', 'Middle', 'Lower'][Math.min(2, Math.floor((y + v) * 1.5))]
          const column = ['left', 'centre', 'right'][Math.min(2, Math.floor((x + u) * 1.5))]
          label =
            row +
            ' ' +
            column +
            ' · Photo ' +
            (1 + report.views.findIndex((view) => view.frame === d.issue.frame))
        }
        caption.append(el('strong', '', label), el('small'))
        item.append(el('b', '', String(i + 1)), caption)
        list.append(item)
      }
      wait.hidden = true
      footer.hidden = body.hidden = false
      if (drafts.length) choose(drafts[0])
      else show(report.views.find((v) => v.camera.mode !== 'unresolved') ?? report.views[0])
    } catch (error) {
      if (!current()) return
      wait.replaceChildren(
        el('p', '', error instanceof Error ? error.message : 'The photos could not be compared.'),
        button('Try again', () => void load()),
      )
    }
  }
  void load()
}
