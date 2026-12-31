/**
 * What is over the row of tools: what to do next while one is on, the hint of a first visit and that the server isn't
 * answering, or asks for a sign-in (wave 30, docs/factory/30-editor-redesign/0006). One of them at a time, except the last,
 * which is above the others.
 */
import { SERVER_PROBLEM_COPY, serverProblemText } from '../ui/fp/problem-copy.ts'
import { VIEW_COPY } from '../ui/fp/view-copy.ts'
import type { MeasureView } from './room-view.ts'

/** The phone's words for a finger, for a mouse: "Click two points." */
export function pressed(words: string, touch: boolean): string {
  return touch ? words : words.replaceAll('Tap', 'Click')
}

/** What to do next while measuring, or what was measured. */
export function measureSays(view: MeasureView, touch: boolean, miss: string = VIEW_COPY.miss): string {
  if (view.missed) return pressed(miss, touch)
  if (view.result !== null) return view.result
  if (view.kind === 'distance') return pressed(view.points === 1 ? VIEW_COPY.tapSecond : VIEW_COPY.tapTwo, touch)
  if (view.closed) return 'These corners make no shape. Take one back, or clear them.'
  return pressed(VIEW_COPY.tapCorners, touch)
}

/** Said while the server doesn't answer. */
export const notAnswering = (server: string): string =>
  `${server} isn't answering. What you change is saved when it's back, so keep this page open.`

/** Said while a login in front of the server asks an app for a sign-in (`loginAsks`, src/ui/server-setting.ts). */
export const asksForSignIn = (server: string): string =>
  `${serverProblemText({ kind: 'sign-in' }, server)} What you change isn't saved until you do, so keep this page open.`

const MEASURED_ON = { dots: VIEW_COPY.onDots, model: VIEW_COPY.onModel, surface: VIEW_COPY.onSurface }

export interface StripsHost {
  touch: boolean
  serverName(): string
  adding(): boolean
  /** A drag slides Plan, so the hint of a first visit waits until the view turns again. */
  onPlan(): boolean
  stopAdding(): void
  /** What is being measured, or null while nothing is. */
  measuring(): MeasureView | null
  /** What the measured points are on: the look alone doesn't say, as Outlines can draw a scan without its dots. */
  measuredOn(): 'dots' | 'model' | 'surface'
  /** What a press that hit nothing says. */
  miss(): string
  measure(kind: 'distance' | 'area' | null): void
  undoPoint(): void
  clearPoints(): void
  closeShape(): void
  again(): void
  signIn(): void
}

export interface ToolStrips {
  draw(): void
  /** Why nothing reaches the server: it doesn't answer, or it asks for a sign-in. Null once something does. */
  trouble(why: 'away' | 'sign-in' | null): void
  hint(on: boolean): void
  /** Says that the page won't update by itself and why, until OK is pressed. */
  noLiveUpdates(words: string): void
}

export function mountToolStrips(host: StripsHost, doc: Document = document): ToolStrips {
  const at = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
  const strip = at('measure-strip')
  const numbers = at<HTMLDetailsElement>('measure-numbers')
  let hinting = false
  let signInAsked = false
  const press = (id: string, run: () => void): void => at(id).addEventListener('click', run)
  press('strip-again', () => (signInAsked ? host.signIn() : host.again()))
  press('strip-live-ok', () => { at('strip-live').hidden = true })
  press('strip-add-cancel', () => host.stopAdding())
  press('measure-distance', () => host.measure('distance'))
  press('measure-area', () => host.measure('area'))
  press('measure-close', () => host.closeShape())
  press('measure-undo', () => host.undoPoint())
  press('measure-clear', () => host.clearPoints())
  press('measure-done', () => host.measure(null))
  at('strip-add-say').textContent = pressed(VIEW_COPY.tapWhere, host.touch)

  const draw = (): void => {
    const view = host.measuring()
    const adding = host.adding()
    strip.hidden = view === null
    at('strip-add').hidden = !adding
    at('strip-hint').hidden = !hinting || view !== null || adding || host.onPlan()
    if (view === null) {
      numbers.open = false
      return
    }
    const area = view.kind === 'area'
    at('measure-distance').setAttribute('aria-pressed', String(!area))
    at('measure-area').setAttribute('aria-pressed', String(area))
    const say = at('measure-say')
    const words = measureSays(view, host.touch, host.miss())
    if (say.textContent !== words) say.textContent = words
    const rough = at('measure-rough')
    rough.hidden = view.result === null || view.missed
    rough.textContent = MEASURED_ON[host.measuredOn()]
    at('measure-close').hidden = !area || view.closed || view.points < 3
    at('measure-undo').hidden = !area || view.points === 0
    at('measure-clear').hidden = view.points === 0
    numbers.hidden = !area || view.points < 2
  }
  return {
    draw,
    trouble(why) {
      signInAsked = why === 'sign-in'
      at('strip-trouble').hidden = why === null
      at('strip-trouble-say').textContent = why === null ? '' : (signInAsked ? asksForSignIn : notAnswering)(host.serverName())
      at('strip-again').textContent = signInAsked ? SERVER_PROBLEM_COPY.signIn : SERVER_PROBLEM_COPY.tryAgain
    },
    hint(on) {
      hinting = on
      draw()
    },
    noLiveUpdates(words) {
      at('strip-live-say').textContent = words
      at('strip-live').hidden = false
    },
  }
}
