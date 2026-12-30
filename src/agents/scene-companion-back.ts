import type { BackStack, LayerHandle } from '../ui/fp/back-stack.ts'

/**
 * The Ask Companion panel as a layer on the page's back stack (src/ui/fp/back-stack.ts), so Back closes the open
 * panel the way it closes a sheet. Without it, Back during a walk went past the panel to the walk's own entry and asked
 * Leave this scan? with the panel still open behind the question.
 */
export interface CompanionBack {
  /** The panel has opened: Back now closes it. */
  opened(): void
  /**
   * Closes the panel and takes its entry off the history. While a sheet opened over the panel holds the top, the panel
   * only hides: taking its entry off would close that sheet with it. The walk's end clears both (`BackStack.clear`).
   */
  close(): void
}

/** `hide` takes the panel off the screen. With no stack (the editor's panel) closing only hides it, as before. */
export function companionBack(stack: BackStack | undefined, hide: () => void): CompanionBack {
  let layer: LayerHandle | undefined
  let depth = 0
  return {
    opened() {
      if (!stack || layer?.open) return
      layer = stack.push({ close: hide })
      depth = stack.depth
    },
    close() {
      if (layer?.open && stack?.depth === depth) layer.dismiss()
      else hide()
    },
  }
}
