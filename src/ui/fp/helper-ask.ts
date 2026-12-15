/**
 * The other phone's side of Let another phone scan into Home (A09, wave 29's 0015): the link's question before the
 * camera, with the server named. Nothing of the place is shown behind it. Cancel goes to this phone's own Home.
 */
import type { ProblemCopy } from '../server-library.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { h } from './dom.ts'
import { FINISH_COPY } from './finish-copy.ts'
import { scanInto, scanIntoBody, SHARE_COPY } from './share-copy.ts'
import { openSheet, type SheetHandle } from './sheet.ts'

export interface HelperAskOptions {
  place: string
  server: string
  /** Run inside the tap on Start scanning: iOS grants motion access to a tap alone. */
  start(): void
  /** Any way out but Start scanning. */
  leave(): void
}

export function openHelperAsk(doc: Document, options: HelperAskOptions, stack: BackStack = backStack()): SheetHandle {
  let started = false
  const body = h(doc, 'p', 'fp-sheet-text', {}, [scanIntoBody(options.place, options.server)])
  const start = fpButton(doc, { label: SHARE_COPY.startScanning, kind: 'primary', block: true, onClick: () => {
    started = true
    sheet.close()
    options.start()
  } })
  start.id = 'helper-start'
  // Through Back, so the sheet's history entry is gone before `leave` goes to another page.
  const cancel = fpButton(doc, { label: SHARE_COPY.cancel, block: true, onClick: () => stack.back() })
  cancel.id = 'helper-cancel'
  const sheet = openSheet(doc, {
    title: scanInto(options.place),
    body: [body],
    actions: [start, cancel],
    describedBy: body,
    className: 'fp-confirm',
    onClose: () => { if (!started) options.leave() },
  }, stack)
  sheet.element.id = 'helper-sheet'
  return sheet
}

/** The link's place couldn't be read: today's words for why, and the way to this phone's own Home. */
export function openHelperProblem(doc: Document, problem: ProblemCopy, leave: () => void, stack: BackStack = backStack()): SheetHandle {
  const body = h(doc, 'p', 'fp-sheet-text', {}, [problem.long])
  const sheet = openSheet(doc, {
    title: problem.short,
    body: [body],
    actions: [fpButton(doc, { label: FINISH_COPY.goHome, kind: 'primary', block: true, onClick: () => stack.back() })],
    describedBy: body,
    className: 'fp-confirm',
    onClose: leave,
  }, stack)
  sheet.element.id = 'helper-problem-sheet'
  return sheet
}
