import { PLACE_ACCESS_ENDED } from '../shared/place-access.ts'
import { briefKind } from '../shared/scene-tasks.ts'
import { sceneModel } from './scene-model.ts'
import { lucideIcon, type LucideName } from '../ui/icons.ts'
import { failureText } from '../ui/fp/failure-text.ts'
import { publishVisibleViewport } from '../ui/keyboard.ts'
import { overArSession } from '../ui/top-layer.ts'
import { makeOrb, localReader } from './scene-orb.ts'
import { installedDictation } from './scene-dictation.ts'
import { companionBack } from './scene-companion-back.ts'
import type { BackStack } from '../ui/fp/back-stack.ts'
import { connectConversation } from '../ar/xr-conversation.ts'
import type { WalkFocus } from '../ar/walk-focus.ts'
import { askScene, FINISH_QUESTION, GUIDE_QUESTION, PLAN_QUESTION, REVIEW_QUESTION, SceneRequestError, SceneModelUnavailable,
  observationSummary, type PreviousLive, type WalkTarget } from './scene-client.ts'
import { localWalkChange } from './walk-context.ts'
import { liveTagPicker } from './live-tag-picker.ts'
import { asksForChecks, sceneHandoff } from './scene-handoff.ts'
import { renderSighting, type EvidenceView, type SightingCard } from './scene-evidence.ts'
import { shotControls, type SaveShot, type Shot } from './scene-shot.ts'
import './scene-companion.css'

export interface SceneTurn { role: 'user' | 'assistant'; content: string }
export interface SceneReply {
  answer: string
  /** Only set by local commands. Keep both sides of the turn off the Hub. */
  local?: boolean
  /** The reply contains historical counts authorized only for this turn. */
  comparedLive?: boolean
  source?: string
  evidence?: string[]
  /** Generated locally from this walk. Never accept a draft supplied by a model. */
  shots?: Shot[]
  /** Observed kinds mentioned in the answer. Only locally resolved references are actionable. */
  references?: string[]
  proofs?: Array<{ label:string; id:string }>
  citations?: SightingCard[]
  savedEvidence?: boolean
  actions?: Array<{ id: string; label: string; icon?: LucideName }>
  /** Local camera intent only. Never hydrate this field from a server response. */
  cameraAction?: string
  applyGuide?: () => boolean
  guidePrompt?: 'help' | 'retry'
}

/** What the panel gives the figure: a place for its buttons, the panel's own Send, and quiet for the microphone. */
export interface SceneFigureHost {
  slot: HTMLElement
  /** Asks in this conversation, as if typed. The answer shown, or nothing when there was none. */
  ask(question: string): Promise<string | undefined>
  /** Ends dictation and reading aloud here, so one voice and one microphone are in use. */
  quiet(): void
}
/** The assistant's figure in the scene. It speaks and listens for this panel and keeps no conversation. */
export interface SceneFigure {
  thinking(on: boolean): void
  /** Stops listening and speaking. The figure stays. */
  stop(): void
  dispose(): void
}

/** A drawer of the page that has the assistant as one of its pages. The drawer opens and closes it. */
export interface CompanionDrawer {
  /** The page it fills. */
  page: HTMLElement
  /** The button in `host` was pressed. */
  toggle(): void
  /** Something it offered is about to be shown in the scene, or Escape was pressed: a drawer over the scene goes. */
  letGo(): void
}

export type SceneCompanionOptions = {
  /** Where it lives in a page with a drawer. Without one it is a window of its own over the scene. */
  drawer?: CompanionDrawer
  /** The page can stand the assistant in its scene. `open` gives nothing when the scene changed before it was ready. */
  figure?: { available(): boolean; open(host: SceneFigureHost): Promise<SceneFigure | undefined> }
  host: HTMLElement
  immersiveHost?: HTMLElement
  focus?: WalkFocus
  guiding?: () => boolean
  surface: 'editor' | 'scanner'
  /** Change the key when the conversation would refer to another Place, visit, walk or account. */
  scope: () => { key: string; label: string; slug?: string; scanIds?: string[] | null; checkOwner?: Promise<import('../shared/scan-destination.ts').ScanDestination | null>; walkKey?: string; limitedMs?: number; canCompare?: boolean; preview?: boolean; allowModels?: boolean } | null
  /** Live tag names for the on-device picker only. Never add them to a turn. */
  walkLabels?: () => string[]
  saveShot?: SaveShot
  onAction?: (id: string) => void
  onSighting?: (citation: SightingCard, view: EvidenceView, signal: AbortSignal) => Promise<boolean>
  /** The page's back stack, so Back closes the open panel. The walk passes it; the editor has none. */
  stack?: BackStack
} & (
  | { surface: 'scanner'; walkTarget: () => WalkTarget; ask?: never }
  | { walkTarget?: never; ask: (question: string, history: readonly SceneTurn[], signal: AbortSignal, modelId?: string | null) => Promise<SceneReply> }
)

const examples: Array<[LucideName, string, string, string[]]> = [
  ['box', 'Inventory my office', 'Make an office inventory. Group similar items and flag possible duplicates.', ['desk', 'printer', 'monitor', 'laptop', 'keyboard']],
  ['move', 'Make space for a party', 'What furniture could I move for a party? Keep the exits clear and flag measurements to check.', ['table', 'chair', 'armchair', 'sofa']],
  ['house', 'Cook with what I have', 'Suggest a recipe using only ingredients I confirm. What do I need to check?', ['tomato', 'garlic', 'pasta', 'rice', 'egg', 'cheese', 'oven', 'refrigerator']],
  ['pencil', 'Write a garden poem', 'Write a short poem about my garden using details from this scan.', ['plant', 'tree', 'flower', 'fern', 'bench', 'potted plant']],
  ['layers', 'Build a pillow fort', 'How could we build a pillow fort with the cushions and blankets here?', ['blanket', 'pillow', 'cushion', 'sheet', 'sofa']],
  ['triangle-alert', 'Review workshop hazards', 'Which possible fire hazards in my workshop should I inspect in person? What can’t the scan tell us?', ['saw', 'power saw', 'paint can', 'power strip', 'heater', 'workbench', 'work glove', 'vise']],
  ['ruler', 'Plan a remodel', 'What should I measure or photograph before remodeling this space?', ['window', 'cabinet', 'sink', 'doorway', 'wall']],
  ['box', 'Check a PC build', 'Make a PC equipment checklist for this bench. Which part labels need a close-up?', ['computer', 'screwdriver', 'cable', 'keyboard', 'mouse']],
  ['search', 'Check my packing', 'Help me pack. Which travel items should I double-check before leaving?', ['suitcase', 'backpack', 'charger', 'headphones']],
  ['scan-line', 'Document a move-in', 'Make a short move-in photo checklist for this room. What is missing from the scan?', ['door', 'outlet', 'window', 'wall']],
]

function actionIcon(id: string): LucideName {
  if (id.startsWith('find:')) return 'locate-fixed'
  switch (id) {
    case 'photos': return 'images'
    case 'plan': return 'map'
    case 'more': return 'ellipsis'
    case 'guide': return 'scan-line'
    default: return 'box'
  }
}

function control(name: string, icon: LucideName): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('aria-label', name)
  button.title = name
  button.innerHTML = lucideIcon(icon, { size: '20' })
  return button
}

let nextId = 0

/** A HUD on the live and saved scenes. All text from scans, models and tools stays plain text. */
export function mountSceneCompanion({ host, surface, scope, ask, walkTarget, onAction, onSighting, walkLabels, saveShot, immersiveHost, focus, stack, guiding, figure, drawer }: SceneCompanionOptions) {
  const panel = document.createElement('section')
  panel.id = 'scene-companion-' + ++nextId
  panel.className = 'scene-companion'
  panel.dataset.surface = surface
  panel.hidden = true
  if (drawer) panel.classList.add('is-page')
  else {
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', 'Ask Companion')
  }
  panel.tabIndex = -1
  panel.innerHTML = `
    <header>
      <div class="sc-title"><h2>Ask Companion</h2><p></p></div>
    </header>
    <div class="sc-scroll">
      <div class="sc-ideas">
        <p class="sc-preview" hidden></p>
        <h3>What would you like to do?</h3>
        <details><summary>More ideas ${lucideIcon('chevron-down', { size: '16' })}</summary></details>
      </div>
      <div class="sc-log" role="log" aria-label="Conversation"></div>
      <p class="sc-status" role="status"></p>
    </div>
    <form>
      <div class="sc-composer">
        <textarea aria-label="Question" rows="2" maxlength="1000" autocomplete="off" enterkeyhint="send" placeholder="Ask about this space…"></textarea>
      </div>
      <p>Hub answers use your question, recent chat and a scene summary. This chat sends no photos or audio.</p>
    </form>`
  const header = panel.querySelector('header')!
  const title = header.querySelector('p')!
  const scroller = panel.querySelector<HTMLElement>('.sc-scroll')!
  const models = sceneModel(scroller, () => {
    const current = scope()
    if (!current || (surface === 'editor' ? !current.allowModels : !walkTarget)) return
    return current.walkKey ?? current.key
  })
  const log = panel.querySelector<HTMLElement>('.sc-log')!
  const ideas = panel.querySelector<HTMLElement>('.sc-ideas')!
  const preview = ideas.querySelector<HTMLElement>('.sc-preview')!
  const more = ideas.querySelector('details')!
  const status = panel.querySelector<HTMLElement>('.sc-status')!
  const form = panel.querySelector('form')!
  const input = form.querySelector('textarea')!
  const submit = control('Send question', 'send')
  submit.type = 'submit'
  const stop = control('Stop response', 'circle-x')
  const mic = control('Dictate on this device', 'mic')
  mic.className = 'sc-mic'
  mic.hidden = true
  form.querySelector('.sc-composer')!.append(mic, submit, stop)
  let followUps: ReturnType<typeof sceneHandoff> | null = null
  const resumeChecks = control('My follow-ups', 'grid-2x2-check')
  resumeChecks.hidden = true
  resumeChecks.onclick = () => followUps?.open()
  const clear = control('Clear conversation', 'trash-2')
  const dismiss = control('Close companion', 'x')
  const orb = makeOrb()
  header.prepend(orb)
  if (surface === 'editor' && onSighting) header.append(resumeChecks)
  header.append(clear)
  if (!drawer) header.append(dismiss)
  const reader = localReader(orb)
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.title = 'Ask Companion'
  trigger.className = 'scene-companion-trigger'
  trigger.setAttribute('aria-label', trigger.title)
  trigger.setAttribute('aria-controls', panel.id)
  trigger.setAttribute('aria-expanded', 'false')
  if (!drawer) trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.append(makeOrb())
  host.append(trigger)
  ;(drawer?.page ?? document.body).append(panel)
  publishVisibleViewport()
  const back = companionBack(stack, hide)

  let key: string | undefined
  let walkKey: string | undefined
  let pendingQuestion = ''
  let active: AbortController | null = null
  let checking: AbortController | undefined
  let dictation: Awaited<ReturnType<typeof installedDictation>> = null
  let listening: AbortController | null = null
  let watch: number | undefined
  const history: SceneTurn[] = []
  let previous: { summary: PreviousLive; shared: boolean } | undefined
  let continuity = 0
  let limitedMs: number | undefined
  function forgetComparison() {
    continuity++
    log.querySelector('.sc-rescan-follow')?.remove()
    if (!previous) return
    previous = undefined
    log.querySelector('.sc-compare')?.remove()
  }
  // Never carry a reply, a camera action or a follow-up about one instance
  // over to another of the same kind. Keep unsent text for review.
  let boundSelection: string | undefined
  function syncSelection() {
    if (!focus) return
    const selected = focus.snapshot().focus
    const next = selected && selected.token + '/' + selected.ordinal
    if (next === boundSelection) return
    boundSelection = next
    const waiting = !!active
    cancel(!!panel.hidden)
    forgetComparison()
    reader.stop()
    shown?.stop()
    xr?.retireAnswer()
    history.length = 0
    log.replaceChildren()
    status.textContent = waiting ? 'Selection changed. Review your question before sending.' : ''
    update()
  }
  function trackingLost() {
    focus?.trackingLost()
    forgetComparison()
    if (boundSelection) syncSelection()
  }
  const lifetime = new AbortController()
  const xr = immersiveHost && focus && walkLabels && surface === 'scanner' ? connectConversation(immersiveHost, {
    focus, reader, models, labels: walkLabels, clear: reset, onGap: forgetComparison, guiding,
    selectionChanged: syncSelection, showSelected: () => onAction?.('show-selected'),
    guide: () => onAction?.('guide'),
    available() {
      if (!panel.hidden || lifetime.signal.aborted || document.hidden) return false
      if (scope()?.key !== key) refresh()
      return !!key
    },
    ask: async question => { await submitQuestion(question, true) },
    stop: () => cancel(true),
  }) : undefined
  // A single placed Find match or XR selection is a candidate, never a
  // declaration. The wearer can confirm or release it in either interface.
  const hold = document.createElement('button')
  hold.type = 'button'
  hold.hidden = true
  const targetBar = document.createElement('div')
  targetBar.className = 'sc-selected'
  const pick = document.createElement('button')
  const selectedLabel = document.createElement('strong')
  const unpick = control('Clear selection', 'x')
  pick.type = 'button'
  targetBar.append(pick, selectedLabel, unpick)
  if (focus && surface === 'scanner') scroller.prepend(targetBar, hold)
  unpick.onclick = () => {
    if (!focus || !key || scope()?.key !== key || active || listening) return
    focus.select()
    syncSelection()
  }
  function showHold() {
    if (!focus || panel.hidden || !key || active || listening) { targetBar.hidden = hold.hidden = true; return }
    const { selectedKey, heldKey, spatial, focus: selected, centered } = focus.snapshot()
    const name = centered && briefKind(centered.name)
    targetBar.hidden = !selected && (!name || name === 'object')
    unpick.hidden = selectedLabel.hidden = !selected
    pick.hidden = !!selected
    const caption = selected ? 'Selected · ' + selected.kind + ' tag ' + selected.ordinal : name ? 'Select centered ' + name : ''
    const labelNode = selected ? selectedLabel : pick
    if (labelNode.textContent !== caption) labelNode.textContent = caption
    pick.onclick = () => {
      if (!key || key !== scope()?.key || active || listening || panel.hidden) return
      if (centered && focus.selectCentered(centered)) syncSelection()
      else status.textContent = 'The view changed. Point at a single tag and try again.'
      showHold()
    }
    hold.hidden = !selectedKey && !heldKey
    if (hold.hidden) return
    const label = heldKey ? 'Release ' + spatial.held : 'Mark ' + spatial.selected +
      (selected ? ' tag ' + selected.ordinal : '') + ' as held'
    if (hold.textContent !== label) hold.textContent = label
    hold.onclick = () => {
      if (!key || key !== scope()?.key || active || listening || panel.hidden) return
      if (heldKey) {
        if (focus.snapshot().heldKey === heldKey) focus.release()
      } else if (selectedKey) focus.hold(selectedKey)
      showHold()
    }
  }

  // Keep the two camera actions in reach even when the Hub returns only prose.
  const tools = document.createElement('div')
  const picker = document.createElement('div')
  const find = control('Find a tag', 'search')
  const guide = control('Guide rescan', 'scan-line')
  const guideCaption = document.createTextNode('Guide rescan')
  function updateGuideControl() {
    const label = guiding?.() ? 'Check rescan' : 'Guide rescan'
    if (guideCaption.data !== label) {
      guideCaption.data = label
      guide.title = label
      guide.setAttribute('aria-label', label)
    }
  }

  // The assistant can stand in the scene. The figure is another way to talk to this panel, never a second conversation.
  const figureBox = document.createElement('div')
  figureBox.className = 'sc-figure'
  figureBox.hidden = true
  const figureSlot = document.createElement('div')
  figureSlot.className = 'sc-figure-slot'
  figureSlot.hidden = true
  const figureToggle = control('Show in the scene', 'person-standing')
  const figureCaption = document.createTextNode('Show in the scene')
  figureToggle.append(figureCaption)
  figureToggle.className = 'sc-figure-toggle'
  figureToggle.setAttribute('aria-pressed', 'false')
  let shown: SceneFigure | undefined
  let opening = 0
  if (figure) {
    figureBox.append(figureToggle, figureSlot)
    const top = document.createElement('div')
    header.replaceWith(top)
    top.append(header, figureBox)
  }
  function drawFigure() {
    const label = shown ? 'Hide from the scene' : 'Show in the scene'
    if (figureCaption.data !== label) {
      figureCaption.data = label
      figureToggle.title = label
      figureToggle.setAttribute('aria-label', label)
      figureToggle.setAttribute('aria-pressed', String(!!shown))
    }
    figureSlot.hidden = !shown
    panel.classList.toggle('has-figure', !!shown)
  }
  function hideFigure() {
    opening++
    const was = shown
    shown = undefined
    was?.dispose()
    figureToggle.disabled = false
    drawFigure()
  }
  figureToggle.onclick = async () => {
    if (shown) return hideFigure()
    if (!figure?.available()) return
    const mine = ++opening
    figureToggle.disabled = true
    try {
      const next = await figure.open({
        slot: figureSlot,
        ask: question => submitQuestion(question),
        quiet() { cancelDictation(); reader.stop() },
      })
      if (mine !== opening || lifetime.signal.aborted) return next?.dispose()
      shown = next
      shown?.thinking(!!active)
    } catch {
      if (mine === opening) status.textContent = 'Could not load the guide. Try again when connected.'
    } finally {
      if (mine === opening) {
        figureToggle.disabled = false
        drawFigure()
        update()
      }
    }
  }
  let tags: ReturnType<typeof liveTagPicker> | undefined
  let chatOffset = 0
  picker.hidden = true
  if (surface === 'scanner' && onAction && walkLabels) {
    tools.className = 'sc-walk-tools'
    picker.className = 'sc-picker'
    picker.id = panel.id + '-picker'
    find.append('Find a tag')
    find.setAttribute('aria-controls', picker.id)
    find.setAttribute('aria-expanded', 'false')
    guide.append(guideCaption)
    tools.append(find, guide)
    const top = document.createElement('div')
    header.replaceWith(top)
    top.append(header, tools)
    scroller.before(picker)
    tags = liveTagPicker(picker, walkLabels, label => useTool('find:' + label))
    guide.onclick = () => {
      if (guideCaption.data !== 'Check rescan') return useTool('guide')
      hidePicker()
      if (input.value.trim()) {
        status.textContent = 'Send or clear your draft before checking the guide.'
        return
      }
      void submitQuestion('Did you get it?')
    }
    find.onclick = () => {
      if (!key || active || listening) return
      if (!picker.hidden) return hidePicker()
      showPicker(false)
    }
  }

  function pickerMode(open: boolean) {
    const label = open ? 'Back to chat' : 'Find a tag'
    find.innerHTML = lucideIcon(open ? 'chevron-left' : 'search', { size: '20' })
    find.append(label)
    find.title = label
    find.setAttribute('aria-label', label)
    find.setAttribute('aria-expanded', String(open))
    scroller.hidden = form.hidden = open
    clear.hidden = open || (!log.childElementCount && !input.value)
  }
  function showPicker(missing: boolean) {
    if (!tags) return
    reader.stop()
    if (picker.hidden) chatOffset = scroller.scrollTop
    pickerMode(true)
    tags.show(missing)
  }
  function hidePicker() {
    if (picker.hidden) return
    tags?.hide()
    pickerMode(false)
    scroller.scrollTop = chatOffset
  }
  function useTool(id: string) {
    if (!key || active || listening || panel.hidden || scope()?.key !== key) return
    // A card in chat or a row tapped between refreshes may name a removed tag.
    if (tags && walkLabels && id.startsWith('find:') && !walkLabels().includes(id.slice(5))) {
      showPicker(true)
      return
    }
    leave()
    onAction?.(id)
  }

  function update() {
    models.update(!!active || !!listening)
    updateGuideControl()
    showHold()
    tools.hidden = !key
    figureBox.hidden = !key || !figure?.available()
    shown?.thinking(!!active)
    find.disabled = guide.disabled = !!active || !!listening
    if (active || listening || !key) hidePicker()
    clear.hidden = !picker.hidden || (!log.childElementCount && !input.value)
    submit.disabled = !input.value.trim() || !key || !!listening
    submit.hidden = !!active
    stop.hidden = !active
    input.disabled = !key
    input.readOnly = !!active || !!listening
    mic.hidden = !dictation || !!active || !key
    mic.title = listening ? 'Cancel dictation' : 'Dictate on this device'
    mic.setAttribute('aria-label', mic.title)
    mic.setAttribute('aria-pressed', String(!!listening))
    log.inert = !!listening
    if (!reader.playing()) orb.dataset.state = active ? 'thinking' : listening || input.value ? 'listening' : 'idle'
    ideas.hidden = !key || !!log.childElementCount || !!status.textContent
    // Keep the checks accessible after the initial suggestions collapse.
    resumeChecks.hidden = !ideas.hidden || !key || !followUps?.available()
    resumeChecks.disabled = !!active || !!listening
  }
  function cancelDictation() {
    if (!listening) return
    listening.abort()
    listening = null
    status.textContent = ''
    update()
  }
  mic.onclick = event => {
    if (listening) return cancelDictation()
    if (!event.isTrusted || document.hidden || panel.hidden || !key || active || !dictation) return
    shown?.stop()
    reader.stop()
    const session = new AbortController()
    listening = session
    status.textContent = 'Listening on this device. Pause to finish or tap the mic to cancel.'
    update()
    scroller.scrollTop = scroller.scrollHeight
    dictation(session.signal, (text, error) => {
      if (listening !== session || session.signal.aborted) return
      cancelDictation()
      if (scope()?.key !== key) return refresh()
      if (panel.hidden || document.hidden) return
      const draft = input.value + (input.value && !/\s$/.test(input.value) ? ' ' : '') + text
      if (error) status.textContent = error
      else if (draft.length > input.maxLength) status.textContent = 'That phrase won’t fit. Shorten the draft and try again.'
      else {
        input.value = draft
        status.textContent = 'Review your question, then send it.'
      }
      update()
      scroller.scrollTop = scroller.scrollHeight
    })
  }
  followUps = surface === 'editor' && onSighting ? sceneHandoff({
    scope, log, inspect,
    enabled: () => !active && !listening && !panel.hidden && !document.hidden && !!key && key === scope()?.key,
    reveal(entry) {
      status.textContent = ''
      update()
      scroller.scrollTop += entry.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8
    },
  }) : null
  function reset() {
    followUps?.reset()
    models.reset()
    checking?.abort()
    xr?.reset()
    focus?.trackingLost()
    boundSelection = undefined
    hidePicker()
    forgetComparison()
    cancelDictation()
    reader.stop()
    shown?.stop()
    active?.abort()
    active = null
    pendingQuestion = ''
    input.value = ''
    history.length = 0
    log.replaceChildren()
    more.open = false
    status.textContent = ''
    // Clearing a walk or switching rooms can change the relevant examples
    // while this panel stays open. A closed panel rebuilds them in open().
    if (key && !panel.hidden && !lifetime.signal.aborted) suggest()
    update()
  }
  function refresh() {
    const current = scope()
    const sameWalk = walkKey && current?.walkKey === walkKey
    if (limitedMs !== current?.limitedMs) forgetComparison()
    limitedMs = current?.limitedMs
    const changed = key !== current?.key || walkKey !== current?.walkKey
    walkKey = current?.walkKey
    if (changed) {
      // A new coordinate frame invalidates answers and Find actions, but
      // the user's unsent text still belongs to this walk. Never replay it.
      const draft = sameWalk ? (active ? pendingQuestion : input.value) : ''
      key = current?.key
      reset()
      if (draft) {
        input.value = draft
        status.textContent = 'Tracking changed. Review your question before sending.'
      }
    }
    if (key) syncSelection()
    const label = current?.label ?? (surface === 'editor' ? 'No Place selected' : 'No active walk')
    if (title.textContent !== label) title.textContent = label
    // Some headset browsers keep the flat window visible during immersion.
    // Match the in-world panel without removing the way back from an open picker.
    const emptyPreview = !!current?.preview && !walkLabels?.().length
    if (!picker.hidden && emptyPreview) hidePicker()
    find.hidden = emptyPreview
    const previewChanged = !preview.hidden !== !!current?.preview
    if (!panel.hidden && (previewChanged || ideas.classList.contains('is-empty-preview') !== emptyPreview)) suggest()
    if (!key) status.textContent = surface === 'editor'
      ? 'Open a saved Place to ask about its rooms and objects.'
      : 'Start a walk to ask about what you’ve scanned.'
    update()
  }
  function prefill(text: string) {
    if (!active && !listening && key) {
      status.textContent = ''
      input.value = text.slice(0, input.maxLength)
      update()
      input.focus({ preventScroll: true })
    }
  }
  function addPrompt(icon: LucideName, name: string, question: string, extra: boolean) {
    const button = control(name, icon)
    button.append(name)
    button.onclick = () => prefill(question)
    if (extra) more.append(button)
    else more.before(button)
  }
  function suggest() {
    for (const button of ideas.querySelectorAll('button')) button.remove()
    const labels = new Set(key ? walkLabels?.() : [])
    preview.hidden = !scope()?.preview
    const empty = !preview.hidden && !labels.size
    ideas.classList.toggle('is-empty-preview', empty)
    preview.textContent = preview.hidden ? '' : empty
      ? 'No camera images or tags yet. Try the guide, or ask how to plan a scan.'
      : 'No camera images. Use Find to inspect the tags in this walk.'
    const score = (hints: string[]) => hints.filter(tag => labels.has(tag)).length
    const ranked = examples.slice().sort((a, b) => score(b[3]) - score(a[3]))
    let slots = 3
    const checks = followUps?.shortcut()
    if (checks) {
      more.before(checks)
      slots--
    }
    if (empty) {
      addPrompt('scan-line', 'Plan a room scan', PLAN_QUESTION, false)
      slots = 0
    } else if (surface === 'scanner') {
      if (guiding?.()) addPrompt('scan-line', 'Did you get it?', 'Did you get it?', false)
      else addPrompt('scan-line', 'What should I scan next?', GUIDE_QUESTION, false)
      if (labels.size && guiding) addPrompt('scan-line', 'Rescan this one', 'Rescan this one', true)
      if (labels.size) addPrompt('search', 'Check my tags', REVIEW_QUESTION, false)
      slots = labels.size ? 1 : 2
    } else if (scope()?.canCompare) addPrompt('layers', 'Compare these scans', 'What changed between these two scans?', false)
    if (surface === 'scanner') addPrompt('grid-2x2-check', 'Check before saving', FINISH_QUESTION, false)
    ranked.forEach(([icon, name, question], i) => addPrompt(icon, name, question, i >= slots))
  }
  if (surface === 'editor') {
    const hint = document.createElement('p')
    hint.textContent = 'Try “Show me the history of the desk”, “Has it moved?”, “Highlight desk” or “Undo rename”.'
    more.append(hint)
  }

  function cancel(immersive = false) {
    if (!active) return
    active.abort()
    active = null
    if (!immersive) input.value = pendingQuestion
    pendingQuestion = ''
    log.lastElementChild?.remove()
    status.textContent = immersive ? '' : 'Stopped. Edit your question or try again.'
    update()
  }

  async function inspect(entry: HTMLElement, citation: SightingCard, view: EvidenceView) {
    refresh()
    if (!onSighting || !log.contains(entry) || !key || active || listening || panel.hidden) return
    checking?.abort()
    const controller = new AbortController()
    checking = controller
    status.textContent = 'Checking saved sighting…'
    const ok = await onSighting(citation, view, controller.signal).catch(() => false)
    if (controller.signal.aborted || !log.contains(entry)) return
    checking = undefined
    status.textContent = ok ? '' : 'Sighting unavailable. Check your access and visible scans, then ask again.'
    if (ok) leave()
    else status.scrollIntoView({ block: 'nearest' })
  }
  function showReply(reply: SceneReply, canCompare: boolean) {
    const entry = document.createElement('article')
    const answer = document.createElement('p')
    answer.textContent = reply.answer
    entry.append(answer)
    if (surface === 'scanner' && saveShot && canCompare && reply.shots?.length) {
      const at = key
      entry.append(shotControls(document, reply.shots, () =>
        !document.hidden && !panel.hidden && !active && !listening && !!at && at === scope()?.key &&
          at === key && log.contains(entry), saveShot))
    }
    if (onSighting && reply.citations?.length) {
      const group = document.createElement('details')
      group.className = 'sc-sightings'
      group.open = true
      const title = document.createElement('summary')
      title.innerHTML = lucideIcon('chevron-down', { size: '16' })
      title.append('Saved sightings (' + reply.citations.length + ')')
      group.append(title)
      for (const citation of reply.citations) {
        const card = renderSighting(document, citation, view => void inspect(entry, citation, view))
        followUps?.add(card, citation.reference)
        group.append(card)
      }
      entry.append(group)
    }
    if (reply.evidence?.length || reply.proofs?.length) {
      const details = document.createElement('details')
      const summary = document.createElement('summary')
      summary.innerHTML = lucideIcon('chevron-down', { size: '16' })
      summary.append('Scene evidence (' + ((reply.evidence?.length ?? 0) + (reply.proofs?.length ?? 0)) + ')')
      details.append(summary)
      for (const proof of reply.proofs ?? []) {
        const button = control(proof.label, 'locate-fixed')
        button.className = 'sc-proof'
        button.append(proof.label)
        button.onclick = () => {
          refresh()
          if (log.contains(button) && key && !active) useTool(proof.id)
        }
        details.append(button)
      }
      const list = document.createElement('ul')
      for (const fact of reply.evidence ?? []) {
        const li = document.createElement('li')
        li.textContent = fact
        list.append(li)
      }
      if (list.childElementCount) details.append(list)
      entry.append(details)
    }
    if (onAction) for (const action of reply.actions ?? []) {
      if (tools.isConnected && action.id === 'guide') continue
      const button = control(action.label, action.icon ?? actionIcon(action.id))
      button.append(action.label)
      button.onclick = () => {
        refresh()
        if (!log.contains(button) || !key || active) return
        useTool(action.id)
      }
      if (surface === 'scanner' && (action.id.startsWith('find:') || action.id === 'show-selected')) {
        button.className = 'sc-highlight'
        answer.before(button)
      } else entry.append(button)
    }
    const source = document.createElement('footer')
    const name = document.createElement('span')
    name.textContent = reply.source ?? ''
    source.append(name)
    reader.attach(source, reply.answer)
    entry.append(source)
    log.append(entry)
    if (reply.local && reply.guidePrompt && guiding?.()) {
      const retry = reply.guidePrompt === 'retry'
      const label = retry ? 'Retry same target' : 'Help aiming'
      const follow = control(label, 'scan-line')
      follow.append(label)
      follow.className = 'sc-rescan-follow'
      follow.onclick = () => {
        refresh()
        if (!key || !log.contains(follow) || !guiding?.() || active || listening) return
        if (input.value.trim()) {
          status.textContent = 'Send or clear your draft before checking the guide.'
          return
        }
        prefill(retry ? 'Rescan it' : 'Rescan help')
      }
      entry.insertBefore(follow, source)
    } else if (canCompare) {
      const check = control('What changed?', 'scan-line')
      check.append('What changed?')
      check.onclick = () => prefill('What changed since my last question?')
      check.className = 'sc-compare'
      entry.insertBefore(check, source)
    }
    // Start at the beginning of a long response instead of jumping to its last line.
    scroller.scrollTop = entry.offsetTop
  }

  form.onsubmit = event => {
    event.preventDefault()
    shown?.stop()
    void submitQuestion(input.value.trim())
  }
  /** The answer shown, or nothing when the question was stopped, refused or lost its scene. */
  async function submitQuestion(question: string, immersive = false): Promise<string | undefined> {
    checking?.abort()
    const previousScope = key
    const previousSelection = boundSelection
    refresh()
    if (!key || key !== previousScope || !question || active || listening || document.hidden || (!immersive && panel.hidden)) return
    if (previousSelection !== boundSelection) {
      const message = 'Selection changed. Review your question before sending.'
      if (immersive) xr?.error(message)
      else status.textContent = message
      return
    }
    reader.stop()
    if (!immersive && followUps?.available() && asksForChecks(question)) {
      input.value = ''
      followUps.open()
      return
    }
    const request = new AbortController()
    active = request
    pendingQuestion = question
    if (surface === 'scanner') input.blur()
    if (!immersive) input.value = ''
    const row = document.createElement('p')
    row.className = 'sc-question'
    row.textContent = question
    log.append(row)
    status.textContent = 'Thinking…'
    update()
    scroller.scrollTop = scroller.scrollHeight
    // A stalled Hub or a bridge that ignores abort must not take the camera
    // controls hostage. The timer belongs to this turn, never to its successor.
    const waiting = window.setTimeout(() => {
      if (request !== active || request.signal.aborted) return
      status.textContent = 'Waiting for Companion. You can stop and keep scanning.'
      if (immersive) xr?.waiting()
    }, 5000)
    const timeout = window.setTimeout(() => {
      if (request !== active || request.signal.aborted) return
      cancel(immersive)
      reader.stop()
      const message = 'Answer timed out. Try a shorter question.'
      if (immersive) xr?.timeout(message)
      else status.textContent = message
    }, surface === 'scanner' ? 45_000 : 95_000)
    const finishTimers = () => {
      window.clearTimeout(waiting)
      window.clearTimeout(timeout)
    }
    request.signal.addEventListener('abort', finishTimers, { once: true })
    try {
      // Consume on submit. A stop, error, lost frame or local command must
      // never let a later network turn reach past this question.
      const prior = previous
      forgetComparison()
      const started = continuity
      const target = walkTarget?.()
      if (target && boundSelection && !target.focus)
        throw new SceneRequestError('Tracking changed. Select the tag again.')
      const difference = target && localWalkChange(question, prior?.summary, target)
      const reply: SceneReply = difference ? {
        answer: difference.answer, local: true, source: 'Current walk · On this device',
        actions: [...difference.matches.map(label => ({ id: 'find:' + label, label: 'Find ' + label })),
          { id: 'things', label: 'Show things' }],
      } : ask ? await ask(question, history.slice(), request.signal, models.selected())
        : await askScene(target!, question, history.slice(), request.signal, prior?.shared ? prior.summary : undefined, models.selected())
      if (request.signal.aborted) return
      refresh()
      if (request !== active) return
      if (!reply.answer?.trim()) throw new Error('Missing answer')
      if (reply.local && reply.applyGuide) {
        if (document.hidden || lifetime.signal.aborted) return
        if (reply.applyGuide()) reply.cameraAction = 'show-guide'
        else reply.answer = 'The view changed. Point at the target and ask again.'
        delete reply.applyGuide
      }
      status.textContent = ''
      const observed = target?.live.tracking && walkKey && started === continuity ? observationSummary(target.live) : undefined
      showReply(reply, !!observed)
      if (!reply.local) {
        const content = reply.comparedLive ? 'Live comparison details omitted.'
          : reply.savedEvidence ? 'Saved sightings shown in the editor.'
          : reply.answer.slice(0, 1000)
        history.push({ role: 'user', content: question }, { role: 'assistant', content })
        if (history.length > 4) history.splice(0, 2)
      }
      if (!immersive) input.value = ''
      xr?.show(reply)
      if (observed && started === continuity && request === active && !document.hidden)
        previous = { summary: observed, shared: !reply.local }
      if (surface === 'scanner' && onAction && reply.cameraAction && !document.hidden && !panel.hidden) {
        active = null
        pendingQuestion = ''
        update()
        useTool(reply.cameraAction)
      }
      return reply.answer
    } catch (error) {
      const message = error instanceof SceneRequestError ? error.message
        : await failureText(0, 'Companion couldn’t answer. Check your connection to the Hub and try again.')
      if (request.signal.aborted) return
      refresh()
      if (request !== active) return
      if (error instanceof SceneModelUnavailable) models.reject()
      row.remove()
      if (!immersive) input.value = question
      if (immersive) xr?.error(message)
      status.textContent = immersive ? '' : message
      scroller.scrollTop = scroller.scrollHeight
    } finally {
      finishTimers()
      if (request === active) {
        active = null
        pendingQuestion = ''
        update()
      }
    }
  }
  /** What it offered goes on in the scene: its window closes. A drawer beside the scene stays, with the conversation. */
  function leave() {
    if (drawer) drawer.letGo()
    else close()
  }
  /** The panel's own controls close it here, and so does the walk. Back closes it through `back`, which calls `hide`. */
  function close() {
    back.close()
  }
  function hide() {
    models.close()
    checking?.abort()
    if (panel.hidden) return
    forgetComparison()
    hidePicker()
    window.clearInterval(watch)
    cancelDictation()
    reader.stop()
    shown?.stop()
    cancel()
    if (panel.hasAttribute('popover')) panel.hidePopover()
    const held = !drawer || panel.contains(document.activeElement)
    panel.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (held) trigger.focus({ preventScroll: true })
  }
  function open(initialQuestion?: string) {
    if (lifetime.signal.aborted) return
    xr?.close()
    refresh()
    if (panel.hidden) {
      updateGuideControl()
      suggest()
      // WebXR DOM overlays show body content only. The browser's top layer disappears.
      panel.removeAttribute('popover')
      panel.hidden = false
      back.opened()
      showHold()
      if (!drawer && !overArSession(document) && typeof panel.showPopover === 'function') {
        panel.popover = 'manual'
        panel.showPopover()
      }
      trigger.setAttribute('aria-expanded', 'true')
      if (!drawer) panel.focus({ preventScroll: true })
      dictation = null
      mic.hidden = true
      void installedDictation().then(local => {
        if (panel.hidden || lifetime.signal.aborted) return
        dictation = local
        update()
      })
      // If a session changes outside the app's navigation handlers, retire its transcript too.
      watch = window.setInterval(() => {
        const current = scope()
        if (current?.key !== key || current?.limitedMs !== limitedMs || (current && current.label !== title.textContent)) refresh()
        tags?.refresh()
        syncSelection()
        updateGuideControl()
        showHold()
      }, 750)
    }
    if (initialQuestion) prefill(initialQuestion)
  }

  /** Puts the keyboard in the question, or on the panel where that would bring a phone's keyboard up unasked. */
  function focusPanel(typing: boolean) {
    ;(typing && !input.disabled ? input : panel).focus({ preventScroll: true })
  }

  trigger.onclick = () => drawer ? drawer.toggle() : panel.hidden ? open() : close()
  clear.onclick = reset
  dismiss.onclick = close
  stop.onclick = () => { shown?.stop(); cancel() }
  // Read aloud and the figure never speak over each other.
  log.addEventListener('click', () => shown?.stop(), { capture: true })
  input.oninput = () => {
    hidePicker()
    status.textContent = ''
    update()
  }
  // Check the active scope before any existing button, including an old read-aloud control.
  panel.addEventListener('click', event => {
    const current = scope()
    if (current?.key === key) return
    // Only the direct Guide button asks about the current view. Rebuild
    // context first, then let this tap through if tracking reset within
    // this same walk. Never replay an object, a reply or a previous walk.
    const resumeGuide = guideCaption.data === 'Guide rescan' && walkKey && current?.walkKey === walkKey && !active && !listening
      && event.target instanceof Node && guide.contains(event.target)
    refresh()
    if (resumeGuide) return
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true })
  panel.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape' && !picker.hidden) {
      event.preventDefault()
      hidePicker()
      find.focus({ preventScroll: true })
    } else if (event.key === 'Escape') leave()
    else if (event.target === input && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      form.requestSubmit()
    }
  }
  for (const el of [trigger, panel]) el.addEventListener('beforexrselect', event => event.preventDefault())
  // Abort pending questions and clear the transcript immediately, including
  // when a second tab ends a cookie session without reloading this page.
  window.addEventListener(PLACE_ACCESS_ENDED, refresh, { signal: lifetime.signal })
  // Only hides, and leaves the panel's entry: a step back in the history now could get in the way of the page leaving.
  // A page that loads onto that entry counts its layers from there (src/ui/fp/back-stack.ts).
  window.addEventListener('pagehide', () => { hide(); reset() }, { signal: lifetime.signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { checking?.abort(); xr?.close(); forgetComparison(); cancel(); cancelDictation(); reader.stop(); shown?.stop() }
  }, { signal: lifetime.signal })
  return {
    open, close, reset, refresh, hideFigure, focus: focusPanel, trackingLost,
    openTag(id: string) {
      refresh()
      if (!key || !focus || lifetime.signal.aborted || document.hidden) return false
      focus.select(id)
      if (!focus.snapshot().focus) return false
      open()
      scroller.scrollTop = 0
      return true
    },
    checkSelection() { if (boundSelection) syncSelection() },
    destroy() {
      hideFigure()
      window.clearInterval(watch)
      lifetime.abort()
      xr?.destroy()
      reset()
      trigger.remove()
      panel.remove()
    },
  }
}
