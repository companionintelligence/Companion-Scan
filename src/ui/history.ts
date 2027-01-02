/**
 * Session history drawer — lets the user browse and reload past scan sessions
 * stored in IndexedDB without needing to re-scan the room.
 *
 * Each session card can be expanded to show its detections, which can be
 * individually selected/deselected, have their label, description and facts
 * edited, and be deleted.
 */
import { homeHistory } from '../capture/home-history.ts'
import { homeStitchSketch } from '../capture/home-stitch.ts'
import type { DetectionStore, StoredDetection } from '../scene/store'
import type { BackStack, LayerHandle } from './fp/back-stack.ts'
import { gpuButton } from './gpu-room.ts'
import { photoDownload } from './fp/photo-checkpoint.ts'
import { icon, iconLabel } from './icons'
import { PREVIOUS_RUN_LABEL } from './previous-run'
import { categoryColor } from './category-color.ts'
import { buildDetectionEditForm } from './detection-edit-form.ts'
import { DELETE_TAG_CONFIRM, detectionFactsLine, detectionSourceNote } from './detection-facts.ts'
import { dragSheetToClose } from './sheet-drag.ts'

/** Delete's title on a read-only page (MAIN10-5). The delete is refused there, so the control says where to do it. */
const READ_ONLY_DELETE_TITLE = 'The scan is open in another tab, so sessions can be deleted only from there.'

export class SessionHistory {
  private drawer: HTMLElement
  /** A page's own button for the drawer, if it has one. The phone's camera has none: Home's saved-scan card opens it. */
  private trigger: HTMLButtonElement | null
  private body: HTMLElement
  private isOpen = false
  /** Tracks which session cards are expanded to show their detections */
  private expandedSessions = new Set<string>()
  /** Set on a read-only page by setReadOnly(). Delete is then disabled and does nothing (MAIN10-5). */
  private readOnly = false
  /** The drawer's layer on the page's back stack while it is open, so Back (Android's included) closes it first. */
  private layer: LayerHandle | null = null
  /** The stack's depth when that layer was pushed: while it is still the depth, nothing has opened over the drawer. */
  private layerDepth = 0

  /**
   * `onScanReset` empties the live scan (main.ts). It runs after deleting the
   * session being scanned and after switching to another, so the next export
   * cannot carry geometry from a session that is no longer the one shown. It
   * gets the number of detections the scan being left had, read before the
   * store changed.
   *
   * Given the page's back stack (src/ui/fp/back-stack.ts), the open drawer is a
   * layer on it, as a sheet is: Back closes the drawer before anything under it.
   */
  private continueHome?: (sessionId: string, room: number) => void
  private standaloneHome?: () => boolean

  enableHomeResume(resume: (sessionId: string, room: number) => void, available: () => boolean): void {
    if (this.readOnly) return
    this.continueHome = resume
    this.standaloneHome = available
  }

  constructor(
    private readonly store: DetectionStore,
    private readonly onScanReset: (detectionCount: number) => void = () => {},
    private readonly stack: BackStack | null = null,
  ) {
    this.drawer = document.getElementById('history-drawer')!
    this.trigger = document.getElementById('history-btn') as HTMLButtonElement | null
    this.body = document.getElementById('history-body')!
  }

  mount(): void {
    if (this.trigger) {
      this.trigger.addEventListener('click', () => this.toggle())
      // A page ships the button disabled, as it does the Walk the room button: until this
      // line a tap on it reached no handler and was lost without a word.
      this.trigger.disabled = false
    }
    document.getElementById('history-close')?.addEventListener('click', () => this.close())
    const header = document.getElementById('history-header')
    const panel = document.getElementById('history-panel')
    if (header && panel) dragSheetToClose(header, panel, () => this.close())

    // Close on backdrop tap
    this.drawer.addEventListener('click', (e) => {
      if (e.target === this.drawer) this.close()
    })

    // Close on Escape key
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close()
    })
  }

  /**
   * Put the drawer on a read-only page (MAIN10-5, main.ts). Each session's delete control is disabled
   * when its row is drawn, and does nothing if clicked: the store refuses a delete without a word, and
   * the live scan must not be reset for one that did not happen. Load is unaffected, since it only reads.
   */
  setReadOnly(): void {
    this.readOnly = true
  }

  async open(): Promise<void> {
    this.isOpen = true
    this.drawer.classList.add('open')
    // One layer however often it opens: a second open only draws the list again.
    if (this.stack && !this.layer?.open) {
      this.layer = this.stack.push({ close: () => this._hide() })
      this.layerDepth = this.stack.depth
    }
    await this._render()
  }

  /**
   * Closes the drawer from its own controls or code. Its Back entry comes off the history too. While a layer opened
   * over the drawer holds the top (the walk's Back guard, a sheet), the drawer only hides: taking its entry off would
   * close that layer with it. companionBack (src/agents/scene-companion-back.ts) follows the same rule.
   */
  close(): void {
    this._hide()
    const layer = this.layer
    if (!layer?.open || this.stack?.depth !== this.layerDepth) return
    this.layer = null
    layer.dismiss()
  }

  private _hide(): void {
    this.isOpen = false
    this.drawer.classList.remove('open')
  }

  toggle(): void {
    this.isOpen ? this.close() : this.open()
  }

  private async _render(): Promise<void> {
    this.body.innerHTML = '<p class="ui-hist-loading">Loading…</p>'

    const sessions = await this.store.allSessions()
    this.body.innerHTML = ''

    if (sessions.length === 0) {
      this.body.innerHTML = `
        <div class="ui-hist-empty">
          <div class="ui-hist-empty-icon">${icon('clock', { size: '30px' })}</div>
          <p class="ui-hist-empty-text">
            <strong>No saved sessions yet.</strong>Scan a room to create one.
          </p>
        </div>`
      return
    }

    sessions.sort((a, b) => b.startedAt - a.startedAt)

    for (const s of sessions) {
      this.body.appendChild(this._buildSessionCard(s))
    }
  }

  private _buildSessionCard(s: { sessionId: string; startedAt: number; count: number }): HTMLElement {
    const wrap = document.createElement('div')
    wrap.dataset['sessionId'] = s.sessionId
    wrap.className = 'ui-hist-session'

    const date = new Date(s.startedAt)
    const isToday = date.toDateString() === new Date().toDateString()
    const dateStr = isToday
      ? `Today ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
      : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

    // ── Session header row ─────────────────────────────────────────────────
    const header = document.createElement('div')
    header.className = 'ui-hist-header'

    const isExpanded = this.expandedSessions.has(s.sessionId)

    const left = document.createElement('div')
    left.className = 'ui-hist-left'
    left.innerHTML = `
      <div class="ui-hist-date">
        <span class="ui-hist-arrow${isExpanded ? ' is-expanded' : ''}">▶</span>
        ${dateStr}
      </div>
      <div class="ui-hist-count">
        ${s.count} object${s.count === 1 ? '' : 's'}
        <span class="ui-hist-id">${s.sessionId.slice(-8)}</span>
      </div>
    `

    // Actions: load + delete
    const actions = document.createElement('div')
    actions.className = 'ui-hist-actions'

    // Named for the item as well as the action, because the glyph is all a
    // screen reader would otherwise have to go on.
    const what = `${s.count} object${s.count === 1 ? '' : 's'}`

    const loadBtn = document.createElement('button')
    loadBtn.textContent = 'Load'
    // Not "into view": the objects an earlier run saved are not drawn in this run's view (see _buildDetectionRow).
    loadBtn.title = 'Open this session'
    loadBtn.setAttribute('aria-label', `Load session from ${dateStr}, ${what}`)
    loadBtn.className = 'ci-inline-btn ci-inline-btn--primary history-action'
    loadBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      loadBtn.classList.add('is-busy')
      // Both read before the load replaces the store's session and detections. The count is the scan's own
      // objects (this run's): the ones an earlier run saved were never part of the scan being left.
      const before = this.store.sessionId
      const leavingCount = this.store.currentRunDetections().size
      let loaded = false
      try {
        loaded = await this.store.loadSession(s.sessionId)
      } catch (err) {
        console.error('[history] load failed', err)
      } finally {
        loadBtn.classList.remove('is-busy')
      }
      // Reset whenever the store moved to another session, even when the load
      // then failed part way: the live scan must not outlive the session it showed.
      if (this.store.sessionId !== before) this.onScanReset(leavingCount)
      if (!loaded) {
        // The row stays, and says why nothing changed.
        wrap.querySelector('[data-load-error]')?.remove()
        const note = document.createElement('p')
        note.dataset['loadError'] = ''
        note.setAttribute('role', 'alert')
        note.className = 'ui-hist-error'
        note.textContent = 'Could not load this session. Try again.'
        header.after(note)
        return
      }
      this.close()
    })

    const delBtn = document.createElement('button')
    delBtn.innerHTML = iconLabel('trash', 'Delete', { size: '14px' })
    delBtn.title = 'Delete session'
    delBtn.setAttribute('aria-label', `Delete session from ${dateStr}, ${what}`)
    delBtn.className = 'ci-inline-btn ci-inline-btn--danger history-action'
    if (this.readOnly) {
      delBtn.disabled = true
      delBtn.title = READ_ONLY_DELETE_TITLE
    }
    delBtn.addEventListener('click', async (e) => {
      // A read-only page deletes nothing and resets nothing (MAIN10-5).
      if (this.readOnly) return
      e.stopPropagation()
      // The same confirm as Clear in the side panel, naming what goes.
      if (!confirm(`Erase this session from this phone? ${what} and their photos go. Copies already on the server stay.`)) return
      const wasActive = this.store.sessionId === s.sessionId
      // Read before the delete empties the store, for the reset that follows it. This run's objects only,
      // as for a load above.
      const leavingCount = this.store.currentRunDetections().size
      delBtn.disabled = true
      try {
        await this.store.deleteSession(s.sessionId)
      } catch (err) {
        console.error('[history] delete failed', err)
        delBtn.disabled = false
        // The row stays, and says why it is still there.
        wrap.querySelector('[data-delete-error]')?.remove()
        const note = document.createElement('p')
        note.dataset['deleteError'] = ''
        note.setAttribute('role', 'alert')
        note.className = 'ui-hist-error'
        note.textContent = 'Could not delete this session. It is still here.'
        header.after(note)
        return
      }
      wrap.remove()
      this.expandedSessions.delete(s.sessionId)
      if (wasActive) this.onScanReset(leavingCount)
      if (this.body.children.length === 0) await this._render()
    })

    actions.append(loadBtn, delBtn)
    header.append(left, actions)

    // ── Detection list (expandable) ────────────────────────────────────────
    const detList = document.createElement('div')
    detList.className = `ui-hist-detlist${isExpanded ? ' is-expanded' : ''}`

    // Toggle expand on header click
    header.addEventListener('click', async () => {
      const expanding = !this.expandedSessions.has(s.sessionId)
      const arrow = left.querySelector<HTMLSpanElement>('span')

      if (expanding) {
        this.expandedSessions.add(s.sessionId)
        detList.classList.add('is-expanded')
        arrow?.classList.add('is-expanded')
        if (detList.children.length === 0) await this._populateDetections(s.sessionId, detList)
      } else {
        this.expandedSessions.delete(s.sessionId)
        detList.classList.remove('is-expanded')
        arrow?.classList.remove('is-expanded')
      }
    })

    // Pre-populate if already expanded
    if (isExpanded) {
      void this._populateDetections(s.sessionId, detList)
    }

    const photos = !this.readOnly && photoDownload(document, this.store, s.sessionId)
    wrap.append(header)
    if (photos) {
      wrap.append(photos)
      const train = gpuButton(document, { store: this.store, id: s.sessionId })
      if (train) wrap.append(train)
    }
    if (photos && this.continueHome && this.standaloneHome?.()) {
      const id = s.sessionId
      void this.store.standaloneRoom(id).then(ok => {
        if (!ok || !this.standaloneHome?.() || !wrap.isConnected || this.readOnly || !this.isOpen) return
        const { tracks, next } = homeHistory(this.store.localRoomPhotos(id))
        if (!tracks.length) return
        const panel = document.createElement('div')
        panel.className = 'ui-hist-note'
        tracks.forEach(({ rooms, epoch, graph }, index) => {
          const text = document.createElement('p')
          text.textContent = `Track ${index + 1} · Epoch ${epoch} · Rooms ${[...rooms].join(', ')} · ${graph?.doors.length ?? 0} checked links`
          panel.append(text)
          if (graph) panel.append(homeStitchSketch(document, graph))
        })
        const info = document.createElement('p')
        info.textContent = 'Continuing starts a separate camera track. Earlier coordinates stay unaligned.'
        const resume = document.createElement('button')
        resume.className = 'ci-inline-btn ci-inline-btn--primary history-action'
        resume.textContent = this.store.sessionId === id ? `Continue in room ${next}` : 'Load to continue'
        resume.onclick = async () => {
          const available = () => this.standaloneHome?.() && this.isOpen && wrap.isConnected && !this.readOnly && !this.store.arRunId &&
            homeHistory(this.store.localRoomPhotos(id)).next === next
          if (!available()) return
          if (this.store.sessionId !== id) {
            const leaving = this.store.currentRunDetections().size
            resume.disabled = true
            try {
              if (!await this.store.standaloneRoom(id) || !available() || !await this.store.loadSession(id)) return
              this.onScanReset(leaving)
              resume.textContent = `Continue in room ${next}`
            } catch {
              info.textContent = 'Could not reopen this walk. Try again.'
            } finally {
              resume.disabled = false
            }
          } else this.continueHome?.(id, next)
        }
        panel.append(info, resume)
        wrap.append(panel)
      }).catch(() => {})
    }
    wrap.append(detList)
    return wrap
  }

  /** Load the full session from IDB and render per-detection rows inside `container`. */
  private async _populateDetections(sessionId: string, container: HTMLElement): Promise<void> {
    // We need full detection data — load from IDB via a temp session load
    const sessions = await this.store.allSessions()  // just the summary
    const summary = sessions.find(s => s.sessionId === sessionId)
    if (!summary || summary.count === 0) {
      container.innerHTML = `<p class="ui-hist-note">No detections in this session.</p>`
      return
    }

    // Load full detections from store (by temporarily requesting all sessions via IDB directly)
    // We use the existing allSessions() summary — for inline editing we need to load the session.
    // Strategy: load into store only if it is the active session, otherwise provide a read-only view.
    const isActive = this.store.sessionId === sessionId

    if (isActive) {
      this._renderDetectionRows(container, this.store.detections, sessionId, isActive)
    } else {
      // Read-only: previewing a past session must not disturb the live one.
      // This used to load into the store and put the old data back afterwards,
      // which cleared the user's selection on every expand and let a capture
      // landing mid-preview persist the previewed session's detections under
      // the active session id.
      const detections = await this.store.readSession(sessionId)
      if (!detections) {
        container.innerHTML = `<p class="ui-hist-note">Could not load session.</p>`
        return
      }
      this._renderDetectionRows(container, detections, sessionId, false)
    }
  }

  private _renderDetectionRows(
    container: HTMLElement,
    dets: Map<string, StoredDetection>,
    sessionId: string,
    isActive: boolean,
  ): void {
    container.innerHTML = ''
    if (dets.size === 0) {
      container.innerHTML = `<p class="ui-hist-note">No detections.</p>`
      return
    }

    for (const [key, det] of dets.entries()) {
      container.appendChild(this._buildDetectionRow(key, det, sessionId, isActive))
    }
  }

  private _buildDetectionRow(
    key: string,
    det: StoredDetection,
    _sessionId: string,
    isActive: boolean,
  ): HTMLElement {
    const isSelected = isActive && this.store.selected.has(key)
    const row = document.createElement('div')
    row.className = `ui-hist-row${isSelected ? ' is-selected' : ''}`

    const conf = Math.round(det.confidence * 100)
    const p = det.worldPos

    // Colour dot, in the colour the pin and the panel draw this label in (./category-color.ts)
    const dot = document.createElement('div')
    dot.className = 'ui-hist-dot'
    dot.style.setProperty('--ui-dot-color', categoryColor(det.label))

    // Info
    const info = document.createElement('div')
    info.className = 'ui-hist-info'

    const labelEl = document.createElement('div')
    labelEl.className = 'ui-hist-label'
    labelEl.textContent = det.label

    const coordEl = document.createElement('div')
    coordEl.className = 'ui-hist-coord'
    coordEl.textContent = `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}  ${detectionSourceNote(det) ?? `${conf}%`}`
    info.append(labelEl, coordEl)

    // Its name, size, mass, colours and materials, as far as they are known (./detection-facts.ts).
    const factsText = detectionFactsLine(det)
    if (factsText) {
      const factsEl = document.createElement('div')
      factsEl.className = 'detection-facts ui-hist-facts'
      factsEl.textContent = factsText
      info.append(factsEl)
    }

    // A position is in the frame of the run that found the object. The ones an earlier run saved stay listed
    // here, and are not drawn in the AR view, counted, or exported: this note is why (DetectionStore.isCurrentRun).
    const placedByThisRun = this.store.isCurrentRun(det)
    if (!placedByThisRun) {
      const runEl = document.createElement('div')
      runEl.dataset['previousRun'] = ''
      runEl.className = 'ui-hist-prev-run'
      runEl.textContent = PREVIOUS_RUN_LABEL
      info.append(runEl)
    }

    // Right-side actions: select toggle (active sessions only) + edit
    const btns = document.createElement('div')
    btns.className = 'ui-hist-btns'

    // Selection highlights an object in the AR view and in the panel list, and an earlier run's object is in neither.
    if (isActive && placedByThisRun) {
      const selBtn = document.createElement('button')
      selBtn.title = isSelected ? 'Deselect' : 'Select'
      selBtn.textContent = isSelected ? '☑' : '☐'
      selBtn.className = `ci-icon-btn ci-icon-btn--sm ui-hist-sel${isSelected ? ' is-selected' : ''}`
      selBtn.setAttribute('aria-label', `${isSelected ? 'Deselect' : 'Select'} ${det.label}`)
      selBtn.addEventListener('click', () => {
        this.store.toggleSelect(key)
        // Re-render this row in place
        const newRow = this._buildDetectionRow(key, det, _sessionId, isActive)
        row.replaceWith(newRow)
      })
      btns.appendChild(selBtn)
    }

    if (isActive) {
      const editBtn = document.createElement('button')
      editBtn.innerHTML = icon('pencil', { size: '18px' })
      editBtn.title = 'Edit'
      editBtn.className = 'ci-icon-btn ci-icon-btn--sm'
      editBtn.setAttribute('aria-label', `Edit ${det.label}`)

      // The panel's form (./detection-edit-form.ts), here as a popover over the row.
      const form = buildDetectionEditForm({
        initial: { label: det.label, description: det.description },
        stored: { label: det.label, description: det.description, facts: det.facts },
        onSave: async (text) => {
          editForm.classList.remove('is-open')
          await this.store.updateDetection(key, text)
          labelEl.textContent = text.label
          // The row is drawn again from what was saved, so its facts line and its next edit start from it.
          const saved = this.store.getDetection(key)
          if (saved) row.replaceWith(this._buildDetectionRow(key, saved, _sessionId, isActive))
        },
        onCancel: () => {
          editForm.classList.remove('is-open')
        },
        // A read-only page deletes nothing (MAIN10-5), so it offers no Delete.
        onDelete: this.readOnly ? undefined : async () => {
          if (!confirm(DELETE_TAG_CONFIRM)) return
          editForm.classList.remove('is-open')
          if (await this.store.removeDetection(key)) row.remove()
        },
      })
      const editForm = form.element
      editForm.classList.add('ui-hist-edit-form')

      editBtn.addEventListener('click', () => {
        editForm.classList.toggle('is-open')
      })

      btns.appendChild(editBtn)
      row.appendChild(editForm)
    }

    row.append(dot, info, btns)
    return row
  }
}

