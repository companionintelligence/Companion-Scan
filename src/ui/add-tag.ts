/**
 * Add tag: the scanner's control for tagging an object by hand (src/scene/manual-tag.ts says what a tag is).
 *
 *  1. The Tag control (#add-tag-btn) arms the next tap on the camera view, and says so on the status line. A second
 *     press, or Cancel, disarms it.
 *  2. That tap is read the way a calibration tap is: through the host's tap sampler (src/ar/calibration-taps.ts), which
 *     reads the runtime's hit test where the finger was, with the scatter limit lifted and the range held to
 *     MAX_TAG_RANGE_M, the resolver's own limit. A tap that finds nothing says why and stays armed for another try.
 *  3. A sheet asks what it is, from the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004),
 *     the menu the headset and the editor offer, in the Unity quick-tag menu's layout: the quick groups as chips, the
 *     rest behind More, and under them the open group's labels. A label is filed under its group's category; a typed
 *     name is filed under the open group's, or under none with no group open. (A new tag has no current tag, so the
 *     row the layout keeps for it above the groups is not drawn here.)
 *  4. The host stores it and answers with the line for the status (src/main.ts addManualTag).
 *
 * The tap is normalised against the canvas as the calibration and the probe log normalise theirs, and read from the
 * same two events: a touch on a touch screen, a pointer elsewhere (a controller-driven runtime has no touches).
 */
import type { TapRefusal } from '../ar/tap-sampling.ts'
import type { Vec3 } from '../world/types.ts'
import { MAX_DEPTH_M } from '../shared/panoptic_lift.ts'
import { OTHER_LABEL, TAG_MENU, TAG_MENU_LABELS, type TagMenuGroup, type ThingCategory } from '../shared/thing-categories.ts'
import { cleanTagLabel, MAX_TAG_LABEL_CHARS } from '../scene/manual-tag.ts'

/** Farthest a tagged spot may be, metres: the resolver's own limit for a hit (MAX_HIT_DISTANCE_M), one number (FN-041). */
export const MAX_TAG_RANGE_M = MAX_DEPTH_M

/** The labels the sheet offers, read from TAG_MENU in its order: without the catch-all, which a typed name replaces here. */
export const TAG_CHOICES: readonly string[] = TAG_MENU_LABELS

/** What the sheet answers: the label, and the Memory category it is filed under (null: none). */
export interface TagChoice {
  label: string
  category: ThingCategory | null
}

export const TAG_ARMED_TEXT = 'Tap the object to tag'
/** While the tap's hits are read: the sampler reads a short burst, and the phone has to be still for it. */
export const TAG_READING_TEXT = 'Hold still…'
export const TAG_CANCELLED_TEXT = 'Tagging cancelled'

/** What a refused tap says. The person stays in tag mode and can tap again. */
export function tagRefusalText(refusal: Pick<TapRefusal, 'reason' | 'rangeM'>): string {
  switch (refusal.reason) {
    case 'tracking':
      return 'Tracking is recovering. Hold still, then tap the object again.'
    case 'too-far':
      return typeof refusal.rangeM === 'number' && Number.isFinite(refusal.rangeM)
        ? `That spot is ${refusal.rangeM.toFixed(1)} m away. Move closer, then tap it again.`
        : 'That spot is too far. Move closer, then tap it again.'
    case 'unsteady':
      return 'Hold the phone still, then tap the object again.'
    case 'no-hit':
    case 'too-few-hits':
    default:
      return 'No surface found there. Aim at the object, then tap it again.'
  }
}

/** A tap's position on the canvas as fractions of its width and height, or null for one outside it. */
export function canvasPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null
  const x = (clientX - rect.left) / rect.width
  const y = (clientY - rect.top) / rect.height
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x, y }
}

export type TagTapReading = { position: Vec3 } | { refusal: string }

export interface AddTagDeps {
  button: HTMLButtonElement | null
  canvas: Pick<HTMLElement, 'addEventListener' | 'removeEventListener' | 'getBoundingClientRect'>
  /** Why a tag cannot be added now (no AR yet, a read-only page, a frame choice open), or null when it can. */
  blocked: () => string | null
  /** Reads the tap at canvas-normalised x, y: where it landed, or the sentence that says why there is no spot. */
  readTap: (x: number, y: number) => Promise<TagTapReading>
  /**
   * Stores the tag. Resolves the line for the status. `category` is the Memory category the person filed it under from
   * the menu (null: none), to be stored as the tag's `category` fact.
   */
  place: (position: Vec3, label: string, tap: { x: number; y: number }, category: ThingCategory | null) => Promise<string>
  /** Writes a line to the status. */
  say: (text: string) => void
  /** Where the label sheet is put. The document's body by default. */
  host?: HTMLElement
  /** Told when tagging starts and ends, so the page can hold what would talk over it. */
  onArmedChange?: (armed: boolean) => void
}

export interface AddTag {
  readonly armed: boolean
  arm(): void
  disarm(text?: string): void
  stop(): void
}

/** Wire the Tag control. Returns null without a button (a page that has none). */
export function mountAddTag(deps: AddTagDeps): AddTag | null {
  const button = deps.button
  if (!button) return null
  let armed = false
  let busy = false
  let sheet: HTMLElement | null = null
  /** The open sheet's answer. A sheet closed any way at all answers, so the tap waiting on it always ends. */
  let answer: ((choice: TagChoice | null) => void) | null = null

  const setArmed = (on: boolean) => {
    if (on !== armed) deps.onArmedChange?.(on)
    armed = on
    button.classList.toggle('active', on)
    button.setAttribute('aria-pressed', String(on))
    // While armed the rest of the capture bar is hidden, so this button says how to back out.
    const caption = button.querySelector<HTMLElement>('.bar-caption')
    if (caption) caption.textContent = on ? 'Cancel' : 'Tag'
    button.setAttribute('aria-label', on ? 'Cancel tagging' : 'Tag: add a tag by hand')
  }

  /** Close the sheet, if one is open, answering `choice` (null: no tag). */
  const settleSheet = (choice: TagChoice | null) => {
    sheet?.remove()
    sheet = null
    const pending = answer
    answer = null
    pending?.(choice)
  }

  const disarm = (text?: string) => {
    setArmed(false)
    settleSheet(null)
    if (text) deps.say(text)
  }

  const arm = () => {
    const why = deps.blocked()
    if (why) {
      deps.say(why)
      return
    }
    setArmed(true)
    deps.say(TAG_ARMED_TEXT)
  }

  /**
   * The sheet that asks what the tagged thing is, from TAG_MENU. Resolves the label and its category, or null for Cancel
   * or a sheet closed otherwise.
   */
  const askLabel = (): Promise<TagChoice | null> => new Promise((resolve) => {
    settleSheet(null)
    const el = document.createElement('div')
    el.id = 'tag-sheet'
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-label', 'Name this tag')
    // Placed from the top of what is visible, so the keyboard a typed name opens never covers it (src/ui/keyboard.ts).
    el.className = 'ui-tag-sheet'
    el.innerHTML = `
      <div class="ui-tag-sheet-title">What is it?</div>
      <div class="tag-sheet-groups"></div>
      <div class="tag-sheet-groups tag-sheet-more-groups"></div>
      <div class="tag-sheet-choices"></div>
      <div class="ui-tag-sheet-row">
        <input type="text" class="ci-field tag-sheet-input" placeholder="Or type a name" aria-label="Tag name" maxlength="${MAX_TAG_LABEL_CHARS}" />
        <button class="ci-inline-btn ci-inline-btn--primary tag-sheet-add">Add</button>
      </div>
      <button class="ci-inline-btn ci-inline-btn--muted tag-sheet-cancel">Cancel</button>
    `
    const quickRow = el.querySelector<HTMLElement>('.tag-sheet-groups')!
    const moreRow = el.querySelector<HTMLElement>('.tag-sheet-more-groups')!
    const choices = el.querySelector<HTMLElement>('.tag-sheet-choices')!
    const input = el.querySelector<HTMLInputElement>('.tag-sheet-input')!
    // Only while this sheet is the open one: a click that lands after it closed answers nothing.
    const done = (choice: TagChoice | null) => {
      if (sheet === el) settleSheet(choice)
    }
    /** The group whose labels show, and which a typed name is filed under; none until a group is pressed. */
    let open: TagMenuGroup | null = null
    const groupChips: Array<{ group: TagMenuGroup; chip: HTMLElement }> = []
    const groupChip = (group: TagMenuGroup): HTMLElement => {
      const chip = document.createElement('button')
      chip.className = 'ci-inline-btn tag-sheet-group'
      chip.textContent = group.name
      chip.setAttribute('aria-expanded', 'false')
      chip.addEventListener('click', (e) => {
        e.stopPropagation()
        showGroup(open === group ? null : group)
      })
      groupChips.push({ group, chip })
      return chip
    }
    const showGroup = (group: TagMenuGroup | null) => {
      open = group
      for (const { group: candidate, chip } of groupChips) {
        chip.classList.toggle('active', candidate === group)
        chip.setAttribute('aria-expanded', String(candidate === group))
      }
      // A group behind More stays in view while it is the open one.
      if (group && !group.quick) moreRow.hidden = false
      choices.replaceChildren()
      for (const label of group?.labels.filter((candidate) => candidate !== OTHER_LABEL) ?? []) {
        const chip = document.createElement('button')
        chip.className = 'ci-inline-btn tag-sheet-choice'
        chip.textContent = label
        chip.addEventListener('click', (e) => {
          e.stopPropagation()
          done({ label, category: group?.category ?? null })
        })
        choices.appendChild(chip)
      }
      input.placeholder = group?.category ? `Or type a name (${group.name})` : 'Or type a name'
    }
    for (const group of TAG_MENU.filter((candidate) => candidate.quick)) quickRow.appendChild(groupChip(group))
    const more = document.createElement('button')
    more.className = 'ci-inline-btn ci-inline-btn--muted tag-sheet-more'
    more.textContent = 'More'
    more.setAttribute('aria-expanded', 'false')
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      moreRow.hidden = !moreRow.hidden
      more.setAttribute('aria-expanded', String(!moreRow.hidden))
    })
    quickRow.appendChild(more)
    for (const group of TAG_MENU.filter((candidate) => !candidate.quick)) moreRow.appendChild(groupChip(group))
    moreRow.hidden = true
    const addTyped = () => {
      const label = cleanTagLabel(input.value)
      if (label) done({ label, category: open?.category ?? null })
      else input.focus()
    }
    el.querySelector<HTMLButtonElement>('.tag-sheet-add')!.addEventListener('click', (e) => {
      e.stopPropagation()
      addTyped()
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addTyped()
      else if (e.key === 'Escape') done(null)
    })
    el.querySelector<HTMLButtonElement>('.tag-sheet-cancel')!.addEventListener('click', (e) => {
      e.stopPropagation()
      done(null)
    })
    sheet = el
    answer = resolve
    ;(deps.host ?? document.body).appendChild(el)
  })

  const tap = async (clientX: number, clientY: number) => {
    if (!armed || busy) return
    const point = canvasPoint(clientX, clientY, deps.canvas.getBoundingClientRect())
    if (!point) return
    const why = deps.blocked()
    if (why) {
      disarm(why)
      return
    }
    busy = true
    try {
      deps.say(TAG_READING_TEXT)
      const reading = await deps.readTap(point.x, point.y)
      if (!armed) return
      if ('refusal' in reading) {
        deps.say(reading.refusal)
        return
      }
      const choice = await askLabel()
      if (!armed) return
      if (choice === null) {
        disarm(TAG_CANCELLED_TEXT)
        return
      }
      setArmed(false)
      deps.say(await deps.place(reading.position, choice.label, point, choice.category))
    } catch (err) {
      console.warn('[add-tag] the tag was not added:', err)
      disarm('The tag was not added. Try again.')
    } finally {
      busy = false
    }
  }

  const onTouchStart = (event: TouchEvent) => {
    // A two-finger touch is a pinch, not a tap.
    if (event.touches.length !== 1) return
    const touch = event.touches[0]!
    void tap(touch.clientX, touch.clientY)
  }
  // Real touchscreens fire touchstart and pointerdown for one tap; this takes the touch one and skips the pointer one.
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    void tap(event.clientX, event.clientY)
  }
  const onButton = () => {
    if (armed) disarm(TAG_CANCELLED_TEXT)
    else arm()
  }

  setArmed(false)
  button.addEventListener('click', onButton)
  deps.canvas.addEventListener('touchstart', onTouchStart as EventListener, { passive: true })
  deps.canvas.addEventListener('pointerdown', onPointerDown as EventListener)

  return {
    get armed() { return armed },
    arm,
    disarm,
    stop: () => {
      disarm()
      button.removeEventListener('click', onButton)
      deps.canvas.removeEventListener('touchstart', onTouchStart as EventListener)
      deps.canvas.removeEventListener('pointerdown', onPointerDown as EventListener)
    },
  }
}
