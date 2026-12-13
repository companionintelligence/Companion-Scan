/**
 * The "On this Mac" block of the editor's Splat tools (viewer.html, #mac-splat): solve the selected scan's captured
 * session on this Mac's GPU, follow it, cancel it, show the splat in the scan, save it as SPZ or PLY, and send it to the
 * server as the scan's splat layer (./device-splat-send.ts). Drawn only in the macOS desktop app (./mac-splat-solve.ts).
 * One solve at a time; its splat lasts until it is discarded, the next solve begins, or the app is closed.
 *
 * {@link macSplatView} is what the block says in each state, and the rest binds it to the page. Every name and message
 * goes in as text, never as markup.
 */
import { SENDING_SPLAT_TEXT, type SplatLayerUpload, type SplatSendOutcome } from './device-splat-send.ts'
import {
  discardMacSplat,
  MacSolveCancelled,
  macSolveAvailability,
  macSplatPly,
  runMacSolve,
  saveMacSplat,
  type MacSolveAvailability,
  type MacSolveProgress,
  type MacSolveResult,
  type TauriCore,
} from './mac-splat-solve.ts'

/** The selected scan, as far as solving it needs. */
export interface MacSplatScan {
  scanId: string
  sessionId: string | null
  name: string
  /** The server path of the scan's frames: /worlds/<slug>/frames/<scanId>. */
  framesPath: string
  /** The capture's scale kind (src/world/scale-mode.ts), when the scan records one. */
  scaleKind?: string
  /** Where its splat is sent to be the scan's layer: the scan's file. */
  layer?: Pick<SplatLayerUpload, 'scanFile'>
}

export interface MacSplatHost {
  currentScan(): MacSplatScan | null
  serverFetch(path: string, signal: AbortSignal): Promise<Response>
  /** Shows the solved splat in the scan, loading it once; does nothing when the scan is not in the editor now. */
  showSplat(scanId: string, view: ArrayBuffer): Promise<void>
  setSplatVisible(scanId: string, visible: boolean): void
  removeSplat(scanId: string): void
  /** Sends a splat's PLY to the server as a scan's splat layer, with the page's credentials. */
  sendSplat?(upload: SplatLayerUpload, ply: Blob): Promise<SplatSendOutcome>
}

interface Subject {
  scanId: string
  name: string
  warnings: string[]
}

export type MacSplatState =
  | { kind: 'idle' }
  | Subject & { kind: 'running', progress: MacSolveProgress | null, cancelling: boolean }
  | Subject & { kind: 'done', result: MacSolveResult, visible: boolean, saved: boolean, note?: string, sending?: boolean, sent?: boolean }
  | Subject & { kind: 'failed', message: string }

export interface MacSplatView {
  hidden: boolean
  status: string
  /** The bar's value, 0 to 1, or null for no bar. */
  progress: number | null
  warnings: string[]
  solveLabel: string
  solveEnabled: boolean
  /** While a solve runs there is only Cancel. */
  solveHidden: boolean
  cancel: boolean
  /** The result's controls: show, save, send and discard. */
  result: boolean
  showChecked: boolean
  /** Send to server: there with the result when the scan is one the server has, and off while a send goes. */
  send: boolean
  sendEnabled: boolean
}

export const IDLE_TEXT = 'Trains a Gaussian splat from this scan\'s camera frames on this Mac\'s GPU. The frames are '
  + 'downloaded from your Scan server, and the splat stays on this Mac unless you send it there.'


/** The share of the bar the download takes; the solver's own progress fills the rest. */
const DOWNLOAD_SHARE = 0.15

export function overallProgress(progress: MacSolveProgress | null): number {
  if (!progress) return 0
  if (progress.phase === 'frames') return progress.total > 0 ? DOWNLOAD_SHARE * progress.done / progress.total : 0
  return DOWNLOAD_SHARE + (1 - DOWNLOAD_SHARE) * progress.fraction
}

export function progressText(progress: MacSolveProgress | null): string {
  if (!progress) return 'Reading the list of frames…'
  if (progress.phase === 'frames') return `Downloading frames: ${progress.done} of ${progress.total}.`
  return `${progress.label}…`
}

export function durationText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

export function resultText(result: MacSolveResult): string {
  return `${result.gaussians.toLocaleString('en-US')} Gaussians from ${result.frames.toLocaleString('en-US')} frames `
    + `in ${durationText(result.seconds)}.`
}

export function macSplatView(state: MacSplatState, availability: MacSolveAvailability | null, scan: MacSplatScan | null): MacSplatView {
  const view: MacSplatView = {
    hidden: availability === null, status: IDLE_TEXT, progress: null, warnings: [], solveLabel: 'Solve on this Mac',
    solveEnabled: false, solveHidden: false, cancel: false, result: false, showChecked: true, send: false, sendEnabled: false,
  }
  if (availability && !availability.available) {
    view.status = availability.reason ?? 'This Mac cannot solve splats.'
    return view
  }
  if (state.kind === 'running') {
    const here = scan?.scanId === state.scanId
    view.status = state.cancelling ? 'Stopping…'
      : here ? progressText(state.progress)
        : `Solving ${state.name}: ${Math.round(overallProgress(state.progress) * 100)}%.`
    view.progress = overallProgress(state.progress)
    view.warnings = here ? state.warnings : []
    view.solveHidden = true
    view.cancel = !state.cancelling
    return view
  }
  if (!scan) {
    view.status = 'Select a scan to solve it on this Mac.'
    return view
  }
  if (!scan.sessionId) {
    view.status = 'This scan has no captured session to solve: only a scan captured with the camera stream does.'
  } else {
    view.solveEnabled = true
  }
  if (state.kind !== 'idle' && state.scanId === scan.scanId) {
    view.warnings = state.warnings
    if (state.kind === 'failed') view.status = state.message
    else {
      view.status = [`Solved on this Mac: ${resultText(state.result)}`, state.note ?? (state.saved ? '' : 'Save it to keep it.')]
        .filter(Boolean).join(' ')
      view.solveLabel = 'Solve again'
      view.result = true
      view.showChecked = state.visible
      view.send = scan.layer !== undefined
      view.sendEnabled = view.send && !state.sending
    }
  } else if (state.kind === 'done' && !state.saved && !state.sent && scan.sessionId) {
    view.status = `The splat of ${state.name} is not saved. Solving this scan replaces it.`
  }
  return view
}

/**
 * Sends a finished solve's splat to the server as the scan's splat layer: its PLY, background shell and all, which the
 * server leaves out of the layer by `result.background`. The splat was solved from the scan's own frames, so it is
 * placed in the scan as it is (`scan-session`).
 */
export async function sendMacSplat(core: TauriCore, host: Pick<MacSplatHost, 'sendSplat'>, scan: MacSplatScan, result: MacSolveResult): Promise<SplatSendOutcome> {
  if (!scan.layer || !host.sendSplat) return { ok: false, text: 'This scan is not one the server has, so its splat cannot be sent there.' }
  try {
    const ply = new Blob([await macSplatPly(core, result.job)])
    return await host.sendSplat({ ...scan.layer, trained: 'scan-session', background: result.background, sessionId: scan.sessionId }, ply)
  } catch (error) {
    const message = typeof error === 'object' && error !== null && 'message' in error ? String((error as Error).message) : String(error)
    return { ok: false, text: `Could not send the splat: ${message.slice(0, 200)}` }
  }
}

function element<T extends HTMLElement>(doc: Document, id: string): T | null {
  return doc.getElementById(id) as T | null
}

export function createMacSplatPanel(doc: Document, host: MacSplatHost, core: TauriCore) {
  let availability: MacSolveAvailability | null = null
  let state: MacSplatState = { kind: 'idle' }
  let controller: AbortController | null = null

  const render = () => {
    const scan = host.currentScan()
    const view = macSplatView(state, availability, scan)
    const root = element(doc, 'mac-splat')
    if (!root) return
    root.hidden = view.hidden
    const status = element(doc, 'mac-splat-status')
    if (status && status.textContent !== view.status) status.textContent = view.status
    const bar = element<HTMLProgressElement>(doc, 'mac-splat-progress')
    if (bar) {
      bar.hidden = view.progress === null
      if (view.progress !== null) bar.value = view.progress
    }
    const list = element(doc, 'mac-splat-warnings')
    if (list) {
      list.hidden = view.warnings.length === 0
      list.replaceChildren(...view.warnings.map((warning) => {
        const item = doc.createElement('li')
        item.textContent = warning
        return item
      }))
    }
    const solve = element<HTMLButtonElement>(doc, 'btn-mac-splat-solve')
    if (solve) {
      solve.textContent = view.solveLabel
      solve.disabled = !view.solveEnabled
      solve.hidden = view.solveHidden
    }
    const cancel = element<HTMLButtonElement>(doc, 'btn-mac-splat-cancel')
    if (cancel) {
      cancel.hidden = !view.cancel
      cancel.classList.toggle('is-grow', view.solveHidden)
    }
    const result = element(doc, 'mac-splat-result')
    if (result) result.hidden = !view.result
    const sendButton = element<HTMLButtonElement>(doc, 'btn-mac-splat-send')
    if (sendButton) {
      sendButton.hidden = !view.send
      sendButton.disabled = !view.sendEnabled
    }
    const show = element<HTMLInputElement>(doc, 'mac-splat-show')
    if (show) show.checked = view.showChecked
    // A splat belongs to its scan; show it whenever that scan is the one in view.
    if (state.kind === 'done' && state.visible && scan?.scanId === state.scanId) {
      void host.showSplat(state.scanId, state.result.view).catch((error: unknown) => {
        console.error('[viewer] mac splat load failed:', error)
        if (state.kind !== 'done') return
        // Not shown again by itself, so a splat that fails to load is not loaded over and over.
        state = { ...state, visible: false, note: 'The splat could not be drawn here; saving it still works.' }
        render()
      })
    }
  }

  const solve = async () => {
    const scan = host.currentScan()
    if (!scan?.sessionId || state.kind === 'running') return
    if (state.kind === 'done') {
      host.removeSplat(state.scanId)
      void discardMacSplat(core, state.result.job).catch(() => {})
    }
    const own = new AbortController()
    controller = own
    const warnings = scan.scaleKind === 'arbitrary'
      ? ['This capture was not measured in metres, so the splat is not to scale and depth may be less accurate.']
      : []
    state = { kind: 'running', scanId: scan.scanId, name: scan.name, warnings, progress: null, cancelling: false }
    render()
    const warn = (message: string) => {
      if (state.kind === 'running' && !state.warnings.includes(message) && state.warnings.length < 12) {
        state = { ...state, warnings: [...state.warnings, message] }
        render()
      }
    }
    try {
      const result = await runMacSolve({
        core,
        sessionId: scan.sessionId,
        framesPath: scan.framesPath,
        serverFetch: (path, signal) => host.serverFetch(path, signal),
        signal: own.signal,
        onProgress: (progress) => {
          if (state.kind !== 'running') return
          state = { ...state, progress }
          render()
        },
        onWarning: warn,
      })
      const current = state as MacSplatState
      if (current.kind !== 'running') return
      state = { kind: 'done', scanId: scan.scanId, name: scan.name, warnings: current.warnings, result, visible: true, saved: false }
    } catch (error) {
      const current = state as MacSplatState
      if (current.kind !== 'running') return
      if (error instanceof MacSolveCancelled) state = { kind: 'idle' }
      else {
        console.warn('[viewer] mac splat solve failed:', error)
        state = {
          kind: 'failed', scanId: scan.scanId, name: scan.name, warnings: current.warnings,
          message: error instanceof Error ? error.message : String(error),
        }
      }
    } finally {
      if (controller === own) controller = null
    }
    render()
  }

  const save = async (format: 'spz' | 'ply') => {
    if (state.kind !== 'done') return
    const { result } = state
    try {
      const saved = await saveMacSplat(core, result.job, format)
      if (saved && state.kind === 'done') state = { ...state, saved: true, note: `Saved as .${format}.` }
    } catch (error) {
      if (state.kind === 'done') {
        const message = typeof error === 'object' && error !== null && 'message' in error ? String((error as Error).message) : String(error)
        state = { ...state, note: `Could not save: ${message.slice(0, 200)}` }
      }
    }
    render()
  }

  const send = async () => {
    const scan = host.currentScan()
    if (state.kind !== 'done' || state.sending || scan?.scanId !== state.scanId) return
    const { result } = state
    state = { ...state, sending: true, note: SENDING_SPLAT_TEXT }
    render()
    const outcome = await sendMacSplat(core, host, scan, result)
    // A solve begun or discarded meanwhile has a state of its own.
    if (state.kind === 'done' && state.result.job === result.job) {
      state = { ...state, sending: false, sent: state.sent === true || outcome.ok, note: outcome.text }
      render()
    }
  }

  element(doc, 'btn-mac-splat-solve')?.addEventListener('click', () => { void solve() })
  element(doc, 'btn-mac-splat-send')?.addEventListener('click', () => { void send() })
  element(doc, 'btn-mac-splat-cancel')?.addEventListener('click', () => {
    if (state.kind !== 'running') return
    state = { ...state, cancelling: true }
    controller?.abort()
    render()
  })
  element(doc, 'btn-mac-splat-save-spz')?.addEventListener('click', () => { void save('spz') })
  element(doc, 'btn-mac-splat-save-ply')?.addEventListener('click', () => { void save('ply') })
  element(doc, 'btn-mac-splat-discard')?.addEventListener('click', () => {
    if (state.kind !== 'done') return
    const { scanId, result } = state
    host.removeSplat(scanId)
    void discardMacSplat(core, result.job).catch(() => {})
    state = { kind: 'idle' }
    render()
  })
  element<HTMLInputElement>(doc, 'mac-splat-show')?.addEventListener('change', (event) => {
    if (state.kind !== 'done') return
    const visible = (event.target as HTMLInputElement).checked
    state = { ...state, visible }
    host.setSplatVisible(state.scanId, visible)
    render()
  })
  // Leaving the page ends the solve: nothing else could follow it.
  globalThis.addEventListener?.('pagehide', () => controller?.abort())

  void macSolveAvailability(core).then((answer) => {
    availability = answer
    render()
  })

  return { render }
}
