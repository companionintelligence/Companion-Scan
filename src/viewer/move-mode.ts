/**
 * Moving a scan or an object is something the person turns on. A gizmo that is live on every selection sits in the
 * middle of the view, and a finger that meant to look around drags it: the scan moves and nothing on the canvas says
 * so. Here the gizmo is live only in Move mode, or for a mouse when the person picked the thing themselves (the
 * newest scan the editor selects on load is not their pick). A second finger cancels a drag in progress, and a
 * banner over the view says what is being moved or what is not saved, with Save, Discard and Done.
 */
import { icon } from '../ui/icons.ts'

export type MoveKind = 'translate' | 'rotate' | 'scale'

export interface GizmoControl {
  enabled: boolean
  readonly dragging: boolean
  readonly object: unknown
  axis: string | null
  reset(): void
  pointerUp(pointer: null): void
  getHelper(): { visible: boolean }
  setSize(size: number): unknown
}

export interface MoveModeHost {
  gizmo: GizmoControl
  canvas: HTMLElement
  /** Where the banner goes: the 3D view. */
  viewport: HTMLElement
  /** The name of what the gizmo holds, or null when nothing is picked. */
  targetName(): string | null
  /** The names of everything moved and not saved. */
  unsaved(): string[]
  /** Save every unsaved move. */
  save(): Promise<unknown>
  /** Put everything unsaved back where it was. */
  discard(): void
  setMode(mode: MoveKind): void
  mode(): string
  /** Move mode was turned on or off. */
  changed?(chosen: boolean): void
  /** Why the last save did not go through, or null. On a phone the Edit panel that says so is closed. */
  saveProblem?(): string | null
}

/** Whether a drag may move things. `touch` is true when the last pointer used was a finger. */
export function gizmoLive(state: { chosen: boolean; picked: boolean; touch: boolean }): boolean {
  return state.chosen || (state.picked && !state.touch)
}

export interface BannerView {
  text: string
  tone: 'info' | 'check'
  /** Which buttons to offer. */
  actions: Array<'turn' | 'discard' | 'save' | 'done'>
}

/** What the banner says, or null for no banner. */
export function bannerFor(state: { chosen: boolean; target: string | null; unsaved: readonly string[]; mode: string; problem?: string | null }): BannerView | null {
  const { chosen, target, unsaved, mode, problem } = state
  if (unsaved.length > 0) {
    const what = unsaved.length === 1 ? `${unsaved[0]} moved` : `${unsaved.length} things moved`
    return { text: `${what} · ${problem || 'not saved'}`, tone: 'check', actions: ['discard', 'save', ...(chosen ? ['done' as const] : [])] }
  }
  if (!chosen) return null
  if (!target) return { text: 'Tap a scan or an object to move it', tone: 'info', actions: ['done'] }
  if (mode === 'scale') return { text: `Resize ${target}: drag a handle`, tone: 'info', actions: ['done'] }
  const verb = mode === 'rotate' ? `Turn ${target}: drag the ring` : `Move ${target}: drag an arrow`
  return { text: verb, tone: 'info', actions: ['turn', 'done'] }
}

export function createMoveMode(host: MoveModeHost, win: Window = window) {
  const doc = host.viewport.ownerDocument
  let chosen = false
  let picked = false
  let touch = win.matchMedia?.('(pointer: coarse)').matches ?? false
  let cancelled = false
  let saving = false
  /** The pointers down on the view, by id, with their kind. */
  const pointers = new Map<number, string>()

  const banner = doc.createElement('div')
  banner.id = 'move-banner'
  banner.className = 'mode-banner'
  banner.hidden = true
  banner.setAttribute('role', 'status')
  const mark = doc.createElement('span')
  mark.className = 'mode-banner-icon'
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = icon('move')
  const text = doc.createElement('span')
  text.className = 'mode-banner-text'
  const buttons = doc.createElement('div')
  buttons.className = 'mode-banner-actions'
  banner.append(mark, text, buttons)
  host.viewport.appendChild(banner)

  function action(id: string, label: string, iconName: Parameters<typeof icon>[0], run: () => void, strong = false): HTMLButtonElement {
    const button = doc.createElement('button')
    button.type = 'button'
    button.id = `move-banner-${id}`
    button.className = strong ? 'mode-banner-btn is-primary' : 'mode-banner-btn'
    button.innerHTML = icon(iconName)
    const word = doc.createElement('span')
    word.textContent = label
    button.appendChild(word)
    button.addEventListener('click', run)
    return button
  }

  let shown = ''
  function renderBanner(): void {
    const view = bannerFor({ chosen, target: host.targetName(), unsaved: host.unsaved(), mode: host.mode(), problem: saving ? null : host.saveProblem?.() })
    banner.hidden = !view
    if (!view) { shown = ''; return }
    const signature = JSON.stringify([view, saving, host.mode()])
    if (signature === shown) return
    shown = signature
    banner.dataset['tone'] = view.tone
    text.textContent = view.text
    const made: HTMLButtonElement[] = []
    for (const name of view.actions) {
      if (name === 'turn') {
        const turning = host.mode() === 'rotate'
        made.push(action('turn', turning ? 'Move' : 'Turn', turning ? 'move' : 'refresh', () => {
          host.setMode(turning ? 'translate' : 'rotate')
          sync()
        }))
      } else if (name === 'discard') {
        const button = action('discard', 'Discard', 'undo', () => { host.discard(); sync() })
        // A save under way cannot be called back.
        button.disabled = saving
        made.push(button)
      } else if (name === 'save') {
        const button = action('save', saving ? 'Saving' : 'Save', 'save', () => {
          saving = true
          sync()
          void host.save().finally(() => { saving = false; sync() })
        }, true)
        button.disabled = saving
        made.push(button)
      } else {
        made.push(action('done', 'Done', 'check', () => api.exit()))
      }
    }
    // Redrawing must not take the keyboard's place with it.
    const focused = buttons.contains(doc.activeElement) ? doc.activeElement!.id : ''
    buttons.replaceChildren(...made)
    // A button that went disabled (Save, while saving) cannot take focus: its neighbour does.
    if (focused) (made.find((button) => button.id === focused && !button.disabled) ?? made.find((button) => !button.disabled))?.focus()
  }

  function sync(): void {
    host.changed?.(chosen)
    if (!cancelled) {
      const live = gizmoLive({ chosen, picked, touch })
      // A drag under way is ended first: a disabled TransformControls ignores the release, and stays mid-drag.
      if (!live && host.gizmo.dragging) { cancelDrag(); return }
      host.gizmo.enabled = live
      if (!live) host.gizmo.axis = null
      host.gizmo.getHelper().visible = live && !!host.gizmo.object
      host.gizmo.setSize(touch ? 1.4 : 1)
    }
    renderBanner()
  }

  // Captured, so it is decided before the gizmo's own listeners see the press.
  doc.addEventListener('pointerdown', (event) => {
    // Not mid-drag: a touch elsewhere on the page must not take over from the mouse that is dragging.
    if (host.gizmo.dragging) return
    const wasTouch = touch
    touch = (event as PointerEvent).pointerType === 'touch'
    if (wasTouch !== touch) sync()
  }, { capture: true })
  // A mouse that moves brings its gizmo back before the button goes down, so a press cannot grab one not drawn.
  doc.addEventListener('pointermove', (event) => {
    if (!touch || (event as PointerEvent).pointerType !== 'mouse' || host.gizmo.dragging) return
    touch = false
    sync()
  }, { capture: true })

  /** Lets the gizmo answer again once nothing is down on the view. */
  function settle(): void {
    if (pointers.size > 0 || !cancelled) return
    cancelled = false
    sync()
  }

  /** Puts the dragged thing back and ends the drag: the press turned out not to be a move. */
  function cancelDrag(): void {
    if (!host.gizmo.dragging) return
    // Set first: reset() tells the editor something changed, the editor syncs, and that must not cancel again.
    cancelled = true
    // reset() and pointerUp() do nothing on a disabled gizmo.
    host.gizmo.enabled = true
    host.gizmo.reset()
    host.gizmo.pointerUp(null)
    host.gizmo.enabled = false
    renderBanner()
  }

  host.canvas.addEventListener('pointerdown', (event) => {
    const { pointerId, pointerType, isPrimary } = event as PointerEvent
    // The first finger of a new touch: any still listed were lifted where this page did not hear it.
    if (pointerType === 'touch' && isPrimary) for (const [id, type] of pointers) if (type === 'touch') pointers.delete(id)
    pointers.set(pointerId, pointerType)
    // A second finger means a pinch, not a move: leave the gesture to the camera.
    if (pointers.size > 1) {
      cancelDrag()
      // Also before any drag, since the second finger can land on a handle.
      host.gizmo.enabled = false
      cancelled = true
    }
  }, { capture: true })
  // The system took the touch (an edge swipe, a notification): TransformControls would stay mid-drag, and the next
  // swipe would move the thing instead of turning the view.
  host.canvas.addEventListener('pointercancel', (event) => {
    cancelDrag()
    pointers.delete((event as PointerEvent).pointerId)
    settle()
  }, { capture: true })
  const lift = (event: Event): void => {
    pointers.delete((event as PointerEvent).pointerId)
    settle()
  }
  win.addEventListener('pointerup', lift, { capture: true })
  win.addEventListener('pointercancel', lift, { capture: true })
  win.addEventListener('keydown', (event) => {
    // One Escape does one thing: a tool that used it (Add, Area) says so.
    if ((event as KeyboardEvent).key !== 'Escape' || !chosen || event.defaultPrevented) return
    // Escape takes back the drag under way; pressed again, it leaves Move mode.
    if (host.gizmo.dragging) { cancelDrag(); settle() }
    else api.exit()
  })

  const api = {
    /** Turn Move mode on, with Move or Turn. */
    enter(mode: MoveKind): void {
      chosen = true
      host.setMode(mode)
      sync()
    },
    exit(): void {
      chosen = false
      sync()
    },
    get active(): boolean { return chosen },
    /** The selection changed: `byPerson` is false when the editor picked it (the newest scan, on load). */
    selected(byPerson: boolean): void {
      picked = byPerson
      sync()
    },
    /** Whether the current selection was the person's. */
    get picked(): boolean { return picked },
    /** Something moved, was saved or was put back. */
    sync,
  }
  return api
}

export type MoveMode = ReturnType<typeof createMoveMode>
