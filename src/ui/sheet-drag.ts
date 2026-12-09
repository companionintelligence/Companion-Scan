/**
 * Pull a bottom sheet down by its header to close it.
 *
 * The header follows the finger; let go past {@link CLOSE_AFTER_PX} and the sheet closes, short of that it springs
 * back. A touch that starts on a button is left to the button. The sheet's own CSS transition is switched off while the
 * finger is down, so it tracks without lag, and handed back on release.
 */
export const CLOSE_AFTER_PX = 80

export function dragSheetToClose(handle: HTMLElement, sheet: HTMLElement, close: () => void): void {
  let startY: number | null = null

  handle.addEventListener('pointerdown', (event) => {
    if ((event.target as Element | null)?.closest?.('button, input, a, select')) return
    startY = event.clientY
    handle.setPointerCapture?.(event.pointerId)
  })
  handle.addEventListener('pointermove', (event) => {
    if (startY === null) return
    sheet.classList.add('is-sheet-dragging')
    sheet.style.setProperty('--ui-sheet-drag-y', `${Math.max(0, event.clientY - startY)}px`)
  })
  const release = (event: PointerEvent) => {
    if (startY === null) return
    const pulled = event.clientY - startY
    startY = null
    sheet.classList.remove('is-sheet-dragging')
    sheet.style.removeProperty('--ui-sheet-drag-y')
    if (event.type === 'pointerup' && pulled > CLOSE_AFTER_PX) close()
  }
  handle.addEventListener('pointerup', release)
  handle.addEventListener('pointercancel', release)
}
