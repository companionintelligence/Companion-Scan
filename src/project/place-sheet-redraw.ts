/**
 * When the Place picker (src/main.ts, mountPlacePicker) may redraw itself. Its render() rebuilds the whole sheet, so a
 * redraw that lands while the person is typing a new Place, reading the nearby list or naming a new Area closes what
 * they were in or empties it. What they typed is lost.
 *
 * Two redraws come on their own: one when GPS first answers and one when frames this phone kept reach the server.
 * While the person is in one of those parts of the sheet, the redraw is held. It runs once they leave, unless the sheet
 * has been drawn again meanwhile.
 *
 * A draw reads the list before it rebuilds the sheet, which can take as long as a GET /projects. A redraw that came on
 * its own asks again (proceed) once it has read the list, so a form opened while it was reading is not closed either.
 */

/** How a held redraw draws: from the list already fetched (a GPS answer moves only the distances) or from a new one. */
export type HeldRedraw = 'reuse' | 'fetch'

export interface RedrawGate {
  /** Draws now, or holds the redraw while the person is busy in the sheet. False when it was held. */
  request(reuseList: boolean): boolean
  /**
   * Asked by a redraw that came on its own once it has read what it draws, just before it rebuilds the sheet. True when
   * it may. False when the person opened something meanwhile: the redraw is held again, to run when they leave it.
   */
  proceed(reuseList: boolean): boolean
  /** Runs the held redraw, if there is one and the sheet is shown with nothing open that it would close. */
  release(): void
  /** Every draw calls this: whatever was held has now been drawn. */
  drawn(): void
  /** The redraw being held, or null. */
  held(): HeldRedraw | null
}

export function redrawGate(options: {
  /** Whether the person is in something a redraw would close or empty. */
  busy: () => boolean
  /** Whether the sheet is on screen. */
  shown: () => boolean
  draw: (reuseList: boolean) => void
}): RedrawGate {
  let held: HeldRedraw | null = null
  const hold = (reuseList: boolean): void => {
    // A held 'fetch' stays 'fetch': reading the list again also moves the distances.
    if (held !== 'fetch') held = reuseList ? 'reuse' : 'fetch'
  }
  return {
    request(reuseList) {
      if (!options.busy()) {
        // A 'fetch' still held is drawn as one: drawing from the old list would drop it.
        options.draw(reuseList && held !== 'fetch')
        return true
      }
      hold(reuseList)
      return false
    },
    proceed(reuseList) {
      if (!options.busy()) return true
      hold(reuseList)
      return false
    },
    release() {
      if (held && options.shown() && !options.busy()) options.draw(held === 'reuse')
    },
    drawn() {
      held = null
    },
    held: () => held,
  }
}
