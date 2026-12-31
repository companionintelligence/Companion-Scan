/**
 * The scan sheet: a bottom sheet over the camera with three tabs. Objects lists what this run found, Export holds the
 * ways to save or share the scan, and Settings holds the AI engine and camera frames.
 * Supports:
 *   - Close by the button, a tap on the camera above it, Escape, or a pull down on its header (./sheet-drag.ts)
 *   - Select / deselect individual detections (highlighted in AR overlay)
 *   - Inline edit of label, description and facts, and Delete (./detection-edit-form.ts)
 *
 * The footer is one element, built once. Each of its controls carries data-tab, and the sheet's CSS shows the ones
 * for the open tab (index.html #side-panel); anything added without one belongs to Settings.
 */
import { androidMode, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { modeCopy } from '../inference/android.ts'
import type { DetectionStore, StoredDetection } from '../scene/store'
import type { InferMode } from '../inference/router'
import { formatBytes, type ProvisioningStatus } from '../inference/model-provisioning'
import { icon, iconLabel, type IconName } from './icons'
import { previousRunPanelNote } from './previous-run'
import { categoryColor, categoryTextColor } from './category-color.ts'
import { buildDetectionEditForm, type DetectionFactsText } from './detection-edit-form.ts'
import { DELETE_TAG_CONFIRM, detectionFactsLine, detectionSourceNote } from './detection-facts.ts'
import { dragSheetToClose } from './sheet-drag.ts'
import { canKeepModels, MODEL_LOCATION_NOTE } from './kept-models.ts'

export type PanelTab = 'objects' | 'save' | 'settings'

const PANEL_TABS: ReadonlyArray<readonly [PanelTab, string]> = [['objects', 'Objects'], ['save', 'Export'], ['settings', 'Settings']]

/**
 * What the Export button should say when the export settles.
 *
 * The button used to read "Exported" for every one of these. `onExport`
 * returned `void` and its producer swallowed its own errors, so `await
 * this.onExport()` never threw and the catch below was unreachable code — a
 * failed export, a cancelled one, and a successful one were indistinguishable
 * on screen. Reporting the outcome as a value rather than as the absence of an
 * exception is what makes the difference visible.
 */
export type ExportOutcome =
  /** Downloaded and the server has it. */
  | 'exported'
  /** Downloaded; the upload is queued offline and replays on reconnect. */
  | 'queued'
  /** Downloaded, but the server rejected it. The file is on the device. */
  | 'local-only'
  /** The user backed out (e.g. declined the low-quality confirm). */
  | 'cancelled'
  /** The export itself failed; there is no file. */
  | 'failed'

const EXPORT_LABELS: Record<ExportOutcome, string> = {
  exported: 'Exported',
  queued: 'Saved — will sync',
  'local-only': 'Saved on device',
  cancelled: 'Cancelled',
  failed: 'Export failed',
}

/** Clear's title on a read-only page (MAIN10-5). The erase is refused there, so Clear says where to do it. */
const READ_ONLY_CLEAR_TITLE = 'The scan is open in another tab. Erase it there.'

/** The edit form's fact fields (./detection-edit-form.ts), by class: each gets a focus id, as the label field does. */
const FACT_FIELD_CLASSES = [
  'edit-name', 'edit-colors', 'edit-materials', 'edit-length', 'edit-width', 'edit-height', 'edit-length-unit',
  'edit-mass', 'edit-mass-unit', 'edit-condition',
] as const

export class SidePanel {
  private panel: HTMLElement
  private content: HTMLElement
  private footer: HTMLElement
  /** A page's own button for the panel, if it has one. The phone's camera has none: Things is its sheet (A13). */
  private toggle: HTMLButtonElement | null
  private isOpen = false
  private readonly _tabs = new Map<PanelTab, HTMLButtonElement>()
  /** Set on a read-only page by setReadOnly(). Clear then erases and resets nothing (MAIN10-5). */
  private readOnly = false
  private _streamBtn: HTMLButtonElement | null = null
  private _aiServerBtn: HTMLButtonElement | null = null
  private _aiWebGPUBtn: HTMLButtonElement | null = null
  private _modelStatusText: HTMLElement | null = null
  private _modelActionBtn: HTMLButtonElement | null = null
  /**
   * The inline edit open in the list, kept across re-renders so a capture cannot wipe it.
   * Tied to the stored session it was typed in, by that session's start time: adopting
   * a server session id keeps the start time, but a load or a new session changes it,
   * so a draft never reaches another session's object.
   */
  private _editing: { startedAt: number; key: string; label: string; description: string; facts?: DetectionFactsText } | null = null

  get streamButton(): HTMLButtonElement | null { return this._streamBtn }

  /**
   * Put this panel on a read-only page (MAIN10-5, main.ts), after mount(). Clear is disabled with a
   * title that says the scan is open in another tab, and its click resets nothing: the store refuses
   * the erase without a word, so the live scan must not be emptied for an erase that did not happen.
   */
  setReadOnly(): void {
    this.readOnly = true
    const clearBtn = this.footer.querySelector<HTMLButtonElement>('#panel-clear-session-btn')
    if (!clearBtn) return
    clearBtn.disabled = true
    clearBtn.title = READ_ONLY_CLEAR_TITLE
  }

  constructor(
    private readonly store: DetectionStore,
    private readonly onExport: () => ExportOutcome | Promise<ExportOutcome>,
    private readonly onSummary?: () => void,
    private readonly onProcess?: (action: string) => void,
    private readonly onInferMode?: (mode: InferMode) => void,
    private _currentInferMode: InferMode = 'server',
    /**
     * Wave 05 ticket 0002 — starts (or resumes) the on-device model
     * download. Undefined on a device without WebGPU (wave 05 ticket 0004);
     * see this.mount()'s "On-device model" row.
     */
    private readonly onProvisionModel?: () => Promise<ProvisioningStatus>,
    /** Deletes the cached model to reclaim space — explicit, user-initiated only. */
    private readonly onRemoveModel?: () => Promise<ProvisioningStatus>,
    /**
     * Wave 05 ticket 0004 — null when this device can run on-device
     * inference; otherwise the specific reason the toggle is disabled (e.g.
     * "This browser has no WebGPU support"). A device that cannot run it
     * says so rather than failing on use, and never silently re-enables
     * later (this ticket's Non-goals) — the toggle stays disabled for the
     * lifetime of this SidePanel instance.
     */
    private readonly webGPUUnavailableReason: string | null = null,
    /**
     * Empties the live scan (main.ts) once Clear has erased the stored one. Gets the
     * number of detections the erased scan had, read before Clear emptied the store.
     */
    private readonly onScanReset?: (detectionCount: number) => void,
  ) {
    this.panel = document.getElementById('side-panel')!
    this.content = document.getElementById('panel-content')!
    this.footer = document.getElementById('panel-footer')!
    this.toggle = document.getElementById('panel-toggle') as HTMLButtonElement | null
  }

  mount(): void {
    // ── Panel header (grab handle, tabs, close button) ────────────────────
    const panelHeader = document.createElement('div')
    panelHeader.id = 'panel-header'
    const grab = document.createElement('div')
    grab.className = 'sheet-grab'
    grab.setAttribute('aria-hidden', 'true')
    const row = document.createElement('div')
    row.className = 'sheet-head-row'
    const tabs = document.createElement('div')
    tabs.className = 'panel-tabs'
    tabs.setAttribute('role', 'tablist')
    for (const [tab, label] of PANEL_TABS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.id = `panel-tab-${tab}`
      button.className = 'panel-tab'
      button.setAttribute('role', 'tab')
      button.setAttribute('aria-controls', tab === 'objects' ? 'panel-content' : 'panel-footer')
      button.textContent = label
      button.addEventListener('click', () => this.showTab(tab))
      tabs.appendChild(button)
      this._tabs.set(tab, button)
    }
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', 'Close panel')
    closeBtn.className = 'ci-icon-btn ci-icon-btn--sm'
    closeBtn.innerHTML = icon('close', { size: '20px' })
    closeBtn.addEventListener('click', () => this.setOpen(false))
    row.append(tabs, closeBtn)
    panelHeader.append(grab, row)
    this.panel.insertBefore(panelHeader, this.content)
    this.showTab('objects')
    dragSheetToClose(panelHeader, this.panel, () => this.setOpen(false))
    document.getElementById('panel-backdrop')?.addEventListener('click', () => this.setOpen(false))
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen && !this._editing) this.setOpen(false)
    })

    // ── Toggle button (outside panel) ──────────────────────────────────────
    this.toggle?.addEventListener('click', () => this.setOpen(!this.isOpen, 'objects'))

    // ── Footer buttons ─────────────────────────────────────────────────────
    // Says why the export actions are unavailable. _setActionsEnabled() shows it
    // only while they are disabled, and points each disabled control at it.
    const exportHint = document.createElement('p')
    exportHint.id = 'panel-export-hint'
    exportHint.dataset['tab'] = 'save'
    exportHint.hidden = true
    exportHint.textContent = '• Export unlocks after you scan an object'
    exportHint.className = 'ui-panel-hint'
    this.footer.appendChild(exportHint)
    // A phone app with no Scan server finds no objects, and keeps the model when the walk stops (src/ui/kept-models.ts).
    if (canKeepModels()) {
      exportHint.className = 'ui-panel-hint needs-server'
      const keptHint = document.createElement('p')
      keptHint.dataset['tab'] = 'save'
      keptHint.textContent = `• Your 3D model is saved on this phone when you stop. ${MODEL_LOCATION_NOTE}`
      keptHint.className = 'ui-panel-hint no-server-only'
      this.footer.appendChild(keptHint)
    }
    // The resting label carries the box icon. The temporary outcome labels stay text only,
    // and the timers put the icon label back.
    const exportGlbLabel = iconLabel('box', 'Export GLB', { size: '15px' })
    const exportBtn = document.createElement('button')
    exportBtn.className = 'panel-btn-primary'
    exportBtn.id = 'panel-export-glb-btn'
    exportBtn.dataset['tab'] = 'save'
    exportBtn.innerHTML = exportGlbLabel
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true
      exportBtn.textContent = 'Exporting...'
      try {
        const outcome = await this.onExport()
        exportBtn.textContent = EXPORT_LABELS[outcome] ?? EXPORT_LABELS.exported
        // Leave a bad outcome up longer — it is the one worth reading.
        setTimeout(() => { exportBtn.innerHTML = exportGlbLabel },
          outcome === 'exported' || outcome === 'cancelled' ? 1400 : 2400)
      } catch {
        // onExport is expected to report failure as a value; a throw means
        // something unhandled, which is still the user's failed export.
        exportBtn.textContent = EXPORT_LABELS.failed
        setTimeout(() => { exportBtn.innerHTML = exportGlbLabel }, 1800)
      } finally {
        exportBtn.disabled = false
      }
    })
    this.footer.appendChild(exportBtn)

    if (this.onSummary) {
      const summaryBtn = document.createElement('button')
      // The summary goes to the Scan server, and a phone app's web view saves no file: needs one (.needs-server).
      summaryBtn.className = 'panel-btn-ghost needs-server'
      summaryBtn.id = 'panel-export-summary-btn'
      summaryBtn.dataset['tab'] = 'save'
      summaryBtn.innerHTML = iconLabel('text-lines', 'Export Summary', { size: '15px' })
      summaryBtn.addEventListener('click', this.onSummary)
      this.footer.appendChild(summaryBtn)
    }

    if (this.onProcess) {
      const processWrap = document.createElement('div')
      processWrap.dataset['tab'] = 'save'
      processWrap.className = 'ui-panel-group needs-server'
      const label = document.createElement('div')
      label.className = 'ui-panel-group-label'
      label.textContent = 'Server processing'
      processWrap.appendChild(label)
      const actions: [string, IconName, string][] = [
        ['floor-plan', 'floorplan', 'Generate Floor Plan'],
        ['scene-description', 'text-lines', 'Scene Description'],
        ['object-count', 'chart', 'Object Report'],
      ]
      for (const [action, iconName, btnLabel] of actions) {
        const btn = document.createElement('button')
        btn.className = 'panel-btn-ghost'
        btn.dataset['needsObjects'] = ''
        btn.innerHTML = iconLabel(iconName, btnLabel, { size: '15px' })
        btn.addEventListener('click', () => this.onProcess!(action))
        processWrap.appendChild(btn)
      }
      this.footer.appendChild(processWrap)
    }

    const clearBtn = document.createElement('button')
    clearBtn.className = 'panel-btn-ghost panel-btn-danger'
    clearBtn.id = 'panel-clear-session-btn'
    clearBtn.dataset['tab'] = 'save'
    clearBtn.innerHTML = iconLabel('trash', 'Clear session', { size: '15px' })
    // Clear deletes this session's detections and every captured frame from
    // IndexedDB, so its confirm names what goes and what stays. The history
    // drawer's delete confirm says the same. It also empties the live scan
    // (onScanReset), so the next export cannot upload what was just cleared.
    clearBtn.addEventListener('click', async () => {
      // A read-only page erases nothing and resets nothing (MAIN10-5).
      if (this.readOnly) return
      if (!confirm('Erase this scan from this phone? Objects and photos go. Copies already on the server stay.')) return
      // Counted before Clear empties the store, so the keyframe summary of the scan being erased is right.
      // The scan's own objects: an earlier run's are in the record and go with it, but were never in this scan.
      const erased = this.store.currentRunDetections().size
      this.footer.querySelector('[data-clear-error]')?.remove()
      // clear() empties the detections before its first await, so the live scan resets
      // right after that synchronous part. It does not wait for the IndexedDB erase, so a
      // hung erase still leaves no old point cloud on screen.
      const erasing = this.store.clear()
      // Handled here too: if onScanReset throws, the await below is never reached, and a failed
      // erase would then reject with no handler. The await still reports a real failure to the user.
      erasing.catch(() => {})
      this.onScanReset?.(erased)
      try {
        await erasing
      } catch (err) {
        console.error('[panel] clear failed', err)
        // clear() had already emptied the scan, but its notify() never ran, so the
        // list would still show what was erased. Redraw it from the store.
        this.render(this.store.currentRunDetections(), this.store.selected)
        // The stored copy may still be on the phone, so the line says the erase did not finish.
        const note = document.createElement('p')
        note.dataset['clearError'] = ''
        note.dataset['tab'] = 'save'
        note.setAttribute('role', 'alert')
        note.className = 'ui-panel-error'
        note.textContent = 'Could not erase this scan from this phone. Try again.'
        clearBtn.after(note)
      }
    })
    const streamBtn = document.createElement('button')
    streamBtn.className = 'panel-btn-ghost'
    streamBtn.id = 'panel-stream-btn'
    streamBtn.dataset['tab'] = 'save'
    streamBtn.innerHTML = iconLabel('broadcast', 'Start Live Stream', { size: '15px' })
    this._streamBtn = streamBtn
    this.footer.appendChild(streamBtn)
    // Last in the Export tab, away from the buttons that save.
    this.footer.appendChild(clearBtn)

    // ── AI Engine settings ─────────────────────────────────────────────────
    if (androidMode()) {
      const note = document.createElement('div')
      note.dataset['tab'] = 'settings'
      note.className = 'ui-panel-group'
      // A fresh app is in Local mode until it connects its first server, on this same page.
      const say = (): void => {
        const mode = androidMode()
        if (mode) note.textContent = modeCopy[mode].title + ' · ' + modeCopy[mode].hint + ' Change modes in Home settings.'
      }
      say()
      globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, say)
      this.footer.appendChild(note)
    } else if (this.onInferMode) {
      const aiWrap = document.createElement('div')
      aiWrap.dataset['tab'] = 'settings'
      aiWrap.className = 'ui-panel-group'

      const aiLabel = document.createElement('div')
      aiLabel.className = 'ui-panel-group-label'
      aiLabel.textContent = 'Object detection'
      aiWrap.appendChild(aiLabel)

      // A phone app with no saved server has no engine to choose (no app build carries the on-device one): the row and
      // its note give way to the line below.
      const aiRow = document.createElement('div')
      aiRow.className = 'ui-panel-ai-row needs-server'

      const mkToggle = (iconName: IconName, label: string, mode: InferMode): HTMLButtonElement => {
        const btn = document.createElement('button')
        btn.dataset['mode'] = mode
        btn.className = 'ci-toolbar-pill ui-panel-ai-btn'
        btn.innerHTML = iconLabel(iconName, label, { size: '14px' })
        btn.addEventListener('click', () => {
          this.onInferMode!(mode)
          this._setAIMode(mode)
        })
        return btn
      }

      this._aiServerBtn = mkToggle('monitor', 'Server', 'server')
      aiRow.appendChild(this._aiServerBtn)
      // Wave 05 ticket 0004 un-gates this button — it is always offered now,
      // rather than only existing behind a build-time flag. A device that
      // cannot run it (this.webGPUUnavailableReason set) still shows the
      // control, disabled, with the specific reason in its title — "the
      // control explains why rather than failing on use" (this ticket's
      // Acceptance Criteria), and disabled buttons don't dispatch click
      // events, so onInferMode('webgpu') can never fire from here on such a
      // device.
      this._aiWebGPUBtn = mkToggle('bolt', 'On-device', 'webgpu')
      if (this.webGPUUnavailableReason) {
        this._aiWebGPUBtn.disabled = true
        this._aiWebGPUBtn.title = this.webGPUUnavailableReason
      }
      aiRow.appendChild(this._aiWebGPUBtn)
      aiWrap.appendChild(aiRow)

      const aiNote = document.createElement('div')
      aiNote.id = 'ai-engine-note'
      aiNote.className = 'ui-panel-ai-note needs-server'
      aiNote.textContent = this._aiNoteText(this._currentInferMode)
      aiWrap.appendChild(aiNote)

      const noServerNote = document.createElement('div')
      noServerNote.className = 'ui-panel-ai-note no-server-only'
      noServerNote.textContent = 'Naming objects needs a Scan server.'
      aiWrap.appendChild(noServerNote)

      // ── On-device model provisioning (wave 05 ticket 0002) ────────────────
      // Gated on the same capability as the toggle above (this.onProvisionModel
      // is undefined when router.hasWebGPU is false — see src/main.ts):
      // downloading 2.2 GB of weights a browser can never load buys nothing.
      // A dedicated row rather than folded into the WebGPU pill click: which
      // routing/fallback decisions a selected mode triggers is ticket 0004's
      // "ungate-toggle-and-fallback-policy" job, decided in src/main.ts and
      // src/inference/router.ts, not here.
      if (this.onProvisionModel) {
        const modelRow = document.createElement('div')
        modelRow.className = 'ui-panel-model-row'

        const modelStatusText = document.createElement('div')
        modelStatusText.id = 'model-provision-status'
        modelStatusText.className = 'ui-panel-model-status'
        modelStatusText.textContent = 'On-device model: checking…'
        this._modelStatusText = modelStatusText

        const modelBtn = document.createElement('button')
        modelBtn.className = 'panel-btn-ghost'
        modelBtn.id = 'panel-provision-model-btn'
        modelBtn.innerHTML = iconLabel('save', 'Download', { size: '15px' })
        modelBtn.disabled = true
        modelBtn.addEventListener('click', () => { void this._handleModelAction() })
        this._modelActionBtn = modelBtn

        modelRow.append(modelStatusText, modelBtn)
        aiWrap.appendChild(modelRow)
      }

      this.footer.appendChild(aiWrap)
      this._setAIMode(this._currentInferMode)
    }

    // The list, its count and the export buttons describe what this page's AR run found: an earlier
    // run's objects are in the history drawer, and are not exported (DetectionStore.currentRunDetections).
    this.store.subscribe((_all, selected) => this.render(this.store.currentRunDetections(), selected))
    this.render(this.store.currentRunDetections(), this.store.selected)

    // The footer is built once, but whether it overflows depends on the viewport:
    // below 700 px tall it scrolls so the object list keeps a usable height
    // (index.html). Re-check on resize — rotating a phone crosses that boundary.
    this._markScrollable(this.footer)
    window.addEventListener('resize', () => {
      this._markScrollable(this.content)
      this._markScrollable(this.footer)
    })
  }

  /**
   * Flag a scroll box that has more content below its bottom edge, so the CSS
   * can fade it. Read synchronously after the DOM is written — the layout it
   * forces is the same one the next paint would do anyway.
   */
  private _markScrollable(el: HTMLElement): void {
    el.classList.toggle('is-scrollable', el.scrollHeight - el.clientHeight > 1)
  }

  /** Show one tab of the sheet. */
  showTab(tab: PanelTab): void {
    this.panel.dataset['tab'] = tab
    for (const [name, button] of this._tabs) button.setAttribute('aria-selected', String(name === tab))
    this._markScrollable(tab === 'objects' ? this.content : this.footer)
  }

  setOpen(open: boolean, tab?: PanelTab): void {
    if (tab) this.showTab(tab)
    this.isOpen = open
    this.panel.classList.toggle('open', open)
    // The help button sits in the panel's top corner; while the panel is open that corner belongs to the panel.
    document.body.classList.toggle('side-panel-open', open)
    const count = this.store.currentRunDetections().size
    this.toggle?.setAttribute('data-count', count > 0 ? String(count) : '')
  }

  /** Update the AI engine toggle to reflect the current active mode. */
  updateInferMode(mode: InferMode): void {
    this._currentInferMode = mode
    this._setAIMode(mode)
  }

  private _setAIMode(mode: InferMode): void {
    this._currentInferMode = mode
    if (this._aiServerBtn) {
            this._aiServerBtn.setAttribute('data-active', String(mode === 'server'))
    }
    if (this._aiWebGPUBtn) {
            this._aiWebGPUBtn.setAttribute('data-active', String(mode === 'webgpu'))
    }
    const note = document.getElementById('ai-engine-note')
    if (note) note.textContent = this._aiNoteText(mode)
  }

  /**
   * The line under the engine toggle for a mode. Mount and every mode switch
   * use it, so the two cannot disagree.
   */
  private _aiNoteText(mode: InferMode): string {
    // A device that can't run on-device inference says so persistently —
    // this note is the "why" the disabled toggle's title also carries, and
    // it must survive updateInferMode() calls, not just mount() (wave 05
    // ticket 0004's "says so specifically" acceptance criterion).
    return this.webGPUUnavailableReason
      ?? (mode === 'server'
        ? 'Sends photos to your Scan server for analysis.'
        : 'Detection runs on this phone. Scan data still syncs to your Scan server.')
  }

  /**
   * Reflect a ProvisioningStatus (wave 05 ticket 0002) in the "On-device
   * model" row. Called after every status read/change — mount, download
   * click, removal, and once eagerly at boot (src/main.ts) — never inferred
   * from a click alone, so a page reload always shows the true on-disk
   * state rather than whatever the last click implied.
   */
  setModelStatus(status: ProvisioningStatus): void {
    if (!this._modelStatusText || !this._modelActionBtn) return

    const sizeLabel = formatBytes(status.bytesTotal)
    const persistedNote = status.persisted === false ? ' — not persistent, may be evicted' : ''

    // dataset.action, not textContent, drives _handleModelAction below — 'retry'
    // and 'resume' both re-run onProvisionModel (provisionModel() already skips
    // complete files and resumes partial ones); only 'remove' is a distinct call.
    if (status.state === 'ready') {
      this._modelStatusText.textContent = `On-device model: ready (${sizeLabel})${persistedNote}`
      this._modelActionBtn.textContent = 'Remove'
      this._modelActionBtn.dataset['action'] = 'remove'
    } else if (status.state === 'partial') {
      const pct = status.bytesTotal ? Math.round((status.bytesReady / status.bytesTotal) * 100) : null
      this._modelStatusText.textContent = `On-device model: ${pct !== null ? `${pct}% downloaded` : 'partially downloaded'} (${sizeLabel})`
      this._modelActionBtn.textContent = 'Resume'
      this._modelActionBtn.dataset['action'] = 'resume'
    } else if (status.state === 'error') {
      this._modelStatusText.textContent = `On-device model: ${status.error === 'insufficient-storage' ? 'not enough free storage' : 'download failed'}`
      this._modelActionBtn.textContent = 'Retry'
      this._modelActionBtn.dataset['action'] = 'retry'
    } else {
      this._modelStatusText.textContent = `On-device model: not downloaded (${sizeLabel})`
      this._modelActionBtn.innerHTML = iconLabel('save', 'Download', { size: '15px' })
      this._modelActionBtn.dataset['action'] = 'download'
    }
    this._modelActionBtn.disabled = false
  }

  private async _handleModelAction(): Promise<void> {
    const btn = this._modelActionBtn
    if (!btn) return
    const isRemove = btn.dataset['action'] === 'remove'
    btn.disabled = true
    try {
      const status = isRemove
        ? await this.onRemoveModel?.()
        : await this.onProvisionModel?.()
      if (status) this.setModelStatus(status)
    } finally {
      if (this._modelActionBtn) this._modelActionBtn.disabled = false
    }
  }

  /**
   * Gate every action that needs objects on there being objects.
   *
   * With an empty session the panel still offered a full-width primary "Export
   * GLB", plus Export Summary and the three server-processing actions — all of
   * which produce an empty file or a job over nothing. A bright primary CTA
   * next to "No objects yet" is the screen contradicting itself, and it is what
   * the empty-state screenshot showed. The buttons stay visible (they tell the
   * reader what the panel is for) but read as unavailable until there is
   * something to export.
   */
  private _setActionsEnabled(enabled: boolean): void {
    const ids = [
      'panel-export-glb-btn',
      'panel-export-summary-btn',
    ]
    const hint = document.getElementById('panel-export-hint')
    if (hint) hint.hidden = enabled
    const apply = (btn: HTMLButtonElement) => {
      btn.disabled = !enabled
      if (enabled) btn.removeAttribute('aria-describedby')
      else btn.setAttribute('aria-describedby', 'panel-export-hint')
    }
    for (const id of ids) {
      const btn = document.getElementById(id) as HTMLButtonElement | null
      if (btn) apply(btn)
    }
    for (const btn of this.footer.querySelectorAll<HTMLButtonElement>('[data-needs-objects]')) {
      apply(btn)
    }
  }

  private render(dets: Map<string, StoredDetection>, selected: Set<string>): void {
    const objectsTab = this._tabs.get('objects')
    if (objectsTab) objectsTab.textContent = dets.size > 0 ? `Objects ${dets.size}` : 'Objects'

    // A draft belongs to one stored session and one object. A load or a new
    // session must not carry it over, and an object that has gone (cleared,
    // deleted, merged away) has nothing left to save to.
    if (this._editing && (this._editing.startedAt !== this.store.startedAt || !dets.has(this._editing.key))) {
      this._editing = null
    }
    const count = dets.size
    this.toggle?.setAttribute('data-count', count > 0 ? String(count) : '')
    this._setActionsEnabled(count > 0)

    if (count === 0) {
      // Where someone who remembers objects looks for them: say where an earlier run's went.
      const earlier = this.store.previousRunCount()
      this.content.innerHTML = `
        <div class="ui-panel-empty">
          <div class="ui-panel-empty-icon">${icon('pin', { size: '32px' })}</div>
          <p class="ui-panel-empty-text">
            <strong>No objects yet.</strong>Walk slowly or tap the shutter to capture an object.
          </p>${earlier > 0 ? `
          <p data-previous-run-note class="ui-panel-empty-note">
            ${previousRunPanelNote(earlier)}
          </p>` : ''}
        </div>`
      this._markScrollable(this.content)
      return
    }

    const sorted = [...dets.entries()].sort(([, a], [, b]) => b.confidence - a.confidence)
    // What had focus in the list, and where its caret was, so the rebuild can put both back.
    const active = document.activeElement
    const focused = active instanceof HTMLElement && this.content.contains(active) ? active : null
    const focusId = focused?.dataset['focusId'] ?? null
    const caret = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
      ? { start: focused.selectionStart, end: focused.selectionEnd }
      : null
    this.content.innerHTML = ''

    for (const [key, det] of sorted) {
      this.content.appendChild(this._buildCard(key, det, selected.has(key)))
    }
    // A capture rebuilt the list while the person was typing or tapping a control:
    // put focus back on that same control (and the caret in a text field).
    if (focusId) {
      const target = [...this.content.querySelectorAll<HTMLElement>('[data-focus-id]')]
        .find((el) => el.dataset['focusId'] === focusId)
      if (target) {
        target.focus()
        if (caret && caret.start !== null && caret.end !== null
          && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
          target.setSelectionRange(caret.start, caret.end)
        }
      }
    }

    this._markScrollable(this.content)
  }

  private _buildCard(key: string, det: StoredDetection, isSelected: boolean): HTMLElement {
    const color = categoryColor(det.label)
    const conf = Math.round(det.confidence * 100)

    const card = document.createElement('div')
    card.dataset['key'] = key
    card.className = `ui-panel-card${isSelected ? ' is-selected' : ''}`

    // A tap anywhere on the card that is not a control shows the object on the camera view.
    card.addEventListener('click', (event) => {
      const target = (event as Event).target as Element | null
      if (target?.closest?.('button, input, textarea, select, label, a')) return
      this.store.toggleSelect(key)
    })

    // Thumbnail / colour swatch — the same toggle, for the keyboard and screen readers
    const imgWrap = document.createElement('button')
    imgWrap.type = 'button'
    imgWrap.setAttribute('aria-label', `${isSelected ? 'Deselect' : 'Select'} ${det.label}`)
    imgWrap.setAttribute('aria-pressed', String(isSelected))
    imgWrap.className = 'ui-panel-thumb'
    if (det.thumbnailDataUrl) {
      const img = document.createElement('img')
      img.src = det.thumbnailDataUrl
      img.className = 'ui-panel-thumb-img'
      imgWrap.appendChild(img)
    } else {
      imgWrap.classList.add('ui-panel-thumb--swatch')
      imgWrap.style.setProperty('--ui-color', color)
      imgWrap.innerHTML = '<span class="ui-panel-swatch"></span>'
    }
    imgWrap.addEventListener('click', () => this.store.toggleSelect(key))

    // Label + description + edit controls
    const info = document.createElement('div')
    info.className = 'ui-panel-info'

    const row1 = document.createElement('div')
    row1.className = 'ui-panel-row1'

    const dot = document.createElement('span')
    dot.className = 'ui-panel-dot'
    dot.style.setProperty('--ui-color', color)

    const labelEl = document.createElement('span')
    labelEl.className = 'ui-panel-label'
    labelEl.textContent = det.label

    const confEl = document.createElement('span')
    confEl.className = 'ui-panel-conf'
    confEl.style.setProperty('--ui-color', categoryTextColor(det.label))
    // A tag placed by hand or an object from the room setup has no model confidence to show: it says where it came from.
    confEl.textContent = detectionSourceNote(det) ?? `${conf}%`

    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.innerHTML = icon('pencil', { size: '18px' })
    editBtn.title = 'Edit label & description'
    editBtn.setAttribute('aria-label', `Edit ${det.label}`)
    editBtn.className = 'ci-icon-btn ci-icon-btn--sm'
    editBtn.dataset['focusId'] = `${key}:edit`

    row1.append(dot, labelEl, confEl)

    const desc = document.createElement('p')
    desc.className = 'ui-panel-desc'
    desc.textContent = det.description

    // Its name, size, mass, colours and materials, as far as they are known (./detection-facts.ts).
    const factsText = detectionFactsLine(det)
    const factsEl = document.createElement('p')
    factsEl.className = 'detection-facts ui-panel-facts'
    factsEl.textContent = factsText

    // Inline edit form: the one the history drawer uses too (./detection-edit-form.ts).
    // A draft typed before a re-render reopens here, with what was typed.
    const draft = this._editing?.key === key ? this._editing : null
    const form = buildDetectionEditForm({
      initial: draft
        ? { label: draft.label, description: draft.description, facts: draft.facts }
        : { label: det.label, description: det.description },
      stored: { label: det.label, description: det.description, facts: det.facts },
      onSave: async (text) => {
        editForm.classList.remove('is-open')
        this._editing = null
        await this.store.updateDetection(key, text)
      },
      onCancel: () => {
        editForm.classList.remove('is-open')
        this._editing = null
      },
      // A read-only page deletes nothing (MAIN10-5), so it offers no Delete.
      onDelete: this.readOnly ? undefined : async () => {
        if (!confirm(DELETE_TAG_CONFIRM)) return
        editForm.classList.remove('is-open')
        this._editing = null
        await this.store.removeDetection(key)
      },
      // Everything typed lives in SidePanel state as well as in the form, so a re-render keeps it.
      onChange: (values) => {
        if (this._editing?.key !== key) return
        this._editing.label = values.label
        this._editing.description = values.description
        this._editing.facts = values.facts
      },
    })
    const editForm = form.element
    const { labelInput, descInput } = form
    editForm.classList.add('ui-panel-edit-form')
    editForm.classList.toggle('is-open', draft !== null)
    labelInput.dataset['focusId'] = `${key}:label`
    descInput.dataset['focusId'] = `${key}:desc`
    form.saveBtn.dataset['focusId'] = `${key}:save`
    form.cancelBtn.dataset['focusId'] = `${key}:cancel`
    if (form.deleteBtn) form.deleteBtn.dataset['focusId'] = `${key}:delete`
    // The facts fields too, so a capture that rebuilds the list mid-typing puts the person back where they were.
    for (const field of FACT_FIELD_CLASSES) {
      const el = editForm.querySelector<HTMLElement>(`.${field}`)
      if (el) el.dataset['focusId'] = `${key}:${field}`
    }
    if (draft) card.dataset['editing'] = 'true'

    editBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const show = !editForm.classList.contains('is-open')
      editForm.classList.toggle('is-open', show)
      this._editing = show ? { startedAt: this.store.startedAt, key, ...form.values() } : null
      if (show) labelInput.focus()
    })

    if (factsText) info.append(row1, desc, factsEl, editForm)
    else info.append(row1, desc, editForm)

    card.append(imgWrap, info, editBtn)
    return card
  }
}
