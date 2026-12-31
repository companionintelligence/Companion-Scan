/**
 * One way back: the redesigned pages and sheets open as layers on one stack, and every Back closes the top one
 * (wave 29, docs/factory/29-footprint-redesign/0002). The design: "Back always goes one level up."
 *
 * Each layer adds a history entry for the current address, unchanged, with its depth in `history.state`. So the
 * browser's Back and the Back control (which calls {@link BackStack.back}) arrive here as `popstate`, and so does
 * Android's, which the app hands over ({@link handleBackButton}). With no layer open nothing here runs and Back does
 * what it did before.
 *
 * The page can load onto a layer's entry: a reload while a sheet was open lands on the sheet's entry, and the sheet is
 * gone. Depths count from where the page loaded, so the next layer's Back still lands one level below it.
 *
 * A layer may ask first (the camera's Leave this scan? sheet): Back then puts its entry back and asks, and closes it
 * only on a yes. A layer closed by its own control (Close, the scrim, an answer) closes at once, and its entry (with
 * those of any layers above it) is taken off the history after it in one step, without asking.
 *
 * A layer is told why it closed. `back` is a Back on it: the browser's, the phone's, the Back control or the layer's own
 * Back that dismisses it. Anything else is `closed`: its Close, a layer under it closing, or {@link BackStack.clear}. So
 * a page whose Back opens what it came from (Ask an AI opens Share again) does that for a Back only, and not when the
 * editor clears its sheets for another Place.
 */

import { topDialog } from '../top-layer.ts'

/** Why a layer closed (above). */
export type CloseReason = 'back' | 'closed'

export interface BackLayer {
  /** Takes the layer off the screen. Called once, with why. */
  close(reason: CloseReason): void
  /** Asked before Back closes the layer: resolve true to let it close. A layer that never asks leaves this out. */
  ask?(): boolean | Promise<boolean>
}

export interface LayerHandle {
  /**
   * Closes this layer (and any opened above it) from its own control, without asking. `back` when that control is the
   * layer's Back; the layers above it close as `closed`.
   */
  dismiss(reason?: CloseReason): void
  /** Whether the layer is still open. */
  readonly open: boolean
}

export interface BackStack {
  /** Opens a layer on top. */
  push(layer: BackLayer): LayerHandle
  /** Back: closes the top layer, asking first if it asks. With nothing open it does nothing. */
  back(): void
  /**
   * Closes every open layer without asking, as `closed`, and resolves once their entries are off the history, for a page
   * about to leave by reloading or a part of one about to show another Place. Left on, the reloaded page starts on one of
   * them and its first Back is spent stepping off it.
   */
  clear(): Promise<void>
  /** How many layers are open. */
  readonly depth: number
  /** Where the sheets go, when that isn't the page itself. */
  readonly root?: HTMLElement
}

/** The part of `window.history` the stack uses. */
export interface HistoryLike {
  readonly state: unknown
  pushState(data: unknown, unused: string): void
  back(): void
  go(delta: number): void
}

/** Where `popstate` comes from. */
export interface PopSource {
  addEventListener(type: 'popstate', listener: (event: { state: unknown }) => void): void
}

const STATE_KEY = 'fpDepth'
/** How long {@link BackStack.clear} waits for its step back to land. */
const CLEAR_WAIT_MS = 500

function depthOf(state: unknown): number {
  const value = (state as Record<string, unknown> | null | undefined)?.[STATE_KEY]
  return typeof value === 'number' && value >= 0 ? value : 0
}

interface Entry {
  layer: BackLayer
  closed: boolean
  /** Back already asked and was told yes, so the next pop closes it without asking again. */
  leaving: boolean
}

export function createBackStack(history: HistoryLike, events: PopSource): BackStack {
  const entries: Entry[] = []
  /** The depth of the entry the page loaded on: 0, unless it loaded onto a layer's entry. */
  const base = depthOf(history.state)
  /** Steps back this stack has taken itself, each one `go(-n)` and one popstate, which is not a Back. */
  let ownPops = 0
  /** Layers opened while one of those was still on its way, waiting to add their entries. */
  let waiting = 0
  let asking = false
  /** Who waits for the steps back to land ({@link BackStack.clear}). */
  let settled: Array<() => void> = []

  const pushEntry = (): void => {
    history.pushState({ ...(history.state as object | null), [STATE_KEY]: base + entries.length - waiting }, '')
  }

  const closeTop = (reason: CloseReason): void => {
    const top = entries.pop()
    if (!top || top.closed) return
    top.closed = true
    top.layer.close(reason)
  }

  /** Takes `count` entries off the history in one step. */
  const stepBack = (count: number): void => {
    if (count <= 0) return
    ownPops += 1
    history.go(-count)
  }

  events.addEventListener('popstate', (event) => {
    if (ownPops > 0) {
      ownPops -= 1
      // A layer opened while this step was on its way adds its own entry now.
      while (ownPops === 0 && waiting > 0) {
        waiting -= 1
        pushEntry()
      }
      if (ownPops === 0) {
        const landed = settled
        settled = []
        for (const resolve of landed) resolve()
      }
      return
    }
    // Below `base` is a Back past where the page loaded, which leaves no layer open.
    const target = Math.max(0, depthOf(event.state) - base)
    // Forward onto an entry whose layer has closed: step back over it, so the next Back is not spent on nothing.
    if (target > entries.length) {
      stepBack(target - entries.length)
      return
    }
    while (entries.length > target) {
      const top = entries[entries.length - 1]!
      if (top.layer.ask && !top.leaving) {
        // Back on a layer that asks: its entry is gone, so put it back, then ask.
        history.pushState({ ...(event.state as object | null), [STATE_KEY]: base + entries.length }, '')
        if (asking) return
        asking = true
        void Promise.resolve(top.layer.ask()).then((leave) => {
          asking = false
          if (!leave || top.closed) return
          top.leaving = true
          history.back()
        }, () => {
          asking = false
        })
        return
      }
      // A Back past several layers goes back from the lowest one. Those above it closed on the way.
      closeTop(entries.length - 1 === target ? 'back' : 'closed')
    }
  })

  /**
   * Closes the layer at `at` and everything opened above it, now; then takes their entries off the history. The one at
   * `at` closes for `reason`, the rest as `closed`.
   */
  const closeFrom = (at: number, reason: CloseReason): void => {
    const above = entries.length - at
    for (let i = 0; i < above; i += 1) closeTop(i === above - 1 ? reason : 'closed')
    const unpushed = Math.min(waiting, above)
    waiting -= unpushed
    stepBack(above - unpushed)
  }

  const stack: BackStack = {
    push(layer) {
      const entry: Entry = { layer, closed: false, leaving: false }
      entries.push(entry)
      if (ownPops > 0) waiting += 1
      else pushEntry()
      return {
        get open() {
          return !entry.closed
        },
        dismiss(reason = 'closed') {
          if (entry.closed) return
          const at = entries.indexOf(entry)
          if (at >= 0) closeFrom(at, reason)
        },
      }
    },
    back() {
      if (entries.length === 0) return
      history.back()
    },
    clear() {
      if (entries.length > 0) closeFrom(0, 'closed')
      if (ownPops === 0) return Promise.resolve()
      // Bounded: a history that never answers must not hold the page that is leaving.
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, CLEAR_WAIT_MS)
        settled.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
    get depth() {
      return entries.length
    },
  }
  return stack
}

/** A stack for sheets in a part of a page whose Back is for something else: it adds nothing to the browser's history. */
export function innerBackStack(root: HTMLElement): BackStack {
  const states: unknown[] = [null]
  let landed = (_event: { state: unknown }): void => {}
  const history: HistoryLike = {
    get state() {
      return states.at(-1)
    },
    pushState(state) {
      states.push(state)
    },
    back: () => history.go(-1),
    go(delta) {
      states.length = Math.max(1, states.length + delta)
      landed({ state: states.at(-1) })
    },
  }
  const stack = createBackStack(history, { addEventListener: (_type, listener) => { landed = listener } })
  return Object.defineProperty(stack, 'root', { value: root })
}

/** The part of Capacitor's App plugin (8.1.2) that hands over Android's Back. */
export interface BackButtonSource {
  addListener?(event: 'backButton', listener: (event: { canGoBack?: boolean }) => void): unknown
  /** Puts the app in the background, as the Home button does: it goes on running. */
  minimizeApp?(): Promise<unknown>
}

/** The stacks each App plugin's Back is for. One press is one Back, so they share one listener. */
const heard = new WeakMap<BackButtonSource, BackStack[]>()

/**
 * Android's Back in the app. Left to itself the App plugin asks the WebView to go back and Chromium passes over an entry
 * that was added with no touch on the page since the one before it. So Back did nothing on a layer that opened by itself:
 * a page opened when the server answered, the room's page after a save, a second sheet after a first Back (seen on a
 * Fold7). Going back from the page passes over nothing. With no layer open Back goes where the WebView could. With nowhere left to
 * go, on Home or the first screen, it leaves the app as Android expects, and the app keeps running: nothing is closed.
 */
export function handleBackButton(stack: BackStack, history: Pick<HistoryLike, 'back'>, app: BackButtonSource | undefined, doc?: Document): void {
  if (!app?.addListener) return
  const others = heard.get(app)
  if (others) {
    others.push(stack)
    return
  }
  const stacks = [stack]
  heard.set(app, stacks)
  app.addListener('backButton', ({ canGoBack }) => {
    // A shell dialog can be above the current page without a history entry, even on Home. Give only the
    // top dialog the equivalent of its Close button. In particular, closing a Delete question means Keep.
    const top = doc && topDialog(doc)
    if (top?.classList.contains('cs-dialog')) {
      top.close()
      return
    }
    const open = stacks.filter(({ depth }) => depth > 0)
    // The page's own layers stand above the sheets in a part of it.
    const next = open.find(({ root }) => !root) ?? open[0]
    if (next) next.back()
    else if (canGoBack) history.back()
    else app.minimizeApp?.().catch((error: unknown) => console.warn('[back] could not leave the app:', error))
  })
}

let shared: BackStack | null = null

/** The page's one stack, made on first use. */
export function backStack(): BackStack {
  if (!shared) {
    shared = createBackStack(window.history, window)
    handleBackButton(shared, window.history, (globalThis as { Capacitor?: { Plugins?: { App?: BackButtonSource } } }).Capacitor?.Plugins?.App, window.document)
  }
  return shared
}
