import { lucideIcon, type LucideName } from '../ui/icons.ts'
import { publishVisibleViewport } from '../ui/keyboard.ts'
import { overArSession } from '../ui/top-layer.ts'
import { makeOrb, localReader } from './scene-orb.ts'
import { installedDictation } from './scene-dictation.ts'
import { SceneRequestError } from './scene-client.ts'
import './scene-companion.css'

export interface SceneTurn { role: 'user' | 'assistant'; content: string }
export interface SceneReply {
  answer: string
  /** Only set by local commands. Keep both sides of the turn off the Hub. */
  local?: boolean
  source?: string
  evidence?: string[]
  actions?: Array<{ id: string; label: string }>
}

export interface SceneCompanionOptions {
  host: HTMLElement
  surface: 'editor' | 'scanner'
  /** Change the key when the conversation would refer to another Place, visit, walk or account. */
  scope: () => { key: string; label: string } | null
  ask: (question: string, history: readonly SceneTurn[], signal: AbortSignal) => Promise<SceneReply>
  onAction?: (id: string) => void
}

const examples: Array<[LucideName, string, string]> = [
  ['box', 'Inventory my office', 'Make an office inventory. Group similar items and flag possible duplicates.'],
  ['move', 'Make space for a party', 'What furniture could I move for a party? Keep the exits clear and flag measurements to check.'],
  ['house', 'Cook with what I have', 'What could I cook with the ingredients here? Ask about anything you can’t identify.'],
  ['pencil', 'Write a garden poem', 'Write a short poem about my garden using details from this scan.'],
  ['layers', 'Build a pillow fort', 'How could we build a pillow fort with the cushions and blankets here?'],
  ['triangle-alert', 'Review workshop hazards', 'Which possible fire hazards in my workshop should I inspect in person? What can’t the scan tell us?'],
  ['ruler', 'Plan a remodel', 'What should I measure or photograph before remodeling this space?'],
]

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
export function mountSceneCompanion({ host, surface, scope, ask, onAction }: SceneCompanionOptions) {
  const panel = document.createElement('section')
  panel.id = 'scene-companion-' + ++nextId
  panel.className = 'scene-companion'
  panel.dataset.surface = surface
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', 'Ask Companion')
  panel.tabIndex = -1
  panel.innerHTML = `
    <header>
      <div class="sc-title"><h2>Ask Companion</h2><p></p></div>
    </header>
    <div class="sc-scroll">
      <div class="sc-ideas">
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
  const log = panel.querySelector<HTMLElement>('.sc-log')!
  const ideas = panel.querySelector<HTMLElement>('.sc-ideas')!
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
  const clear = control('Clear conversation', 'trash-2')
  const dismiss = control('Close companion', 'x')
  const orb = makeOrb()
  header.prepend(orb)
  header.append(clear, dismiss)
  const reader = localReader(orb)
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.title = 'Ask Companion'
  trigger.className = 'scene-companion-trigger'
  trigger.setAttribute('aria-label', trigger.title)
  trigger.setAttribute('aria-controls', panel.id)
  trigger.setAttribute('aria-expanded', 'false')
  trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.append(makeOrb())
  host.append(trigger)
  document.body.append(panel)
  publishVisibleViewport()

  let key: string | undefined
  let active: AbortController | null = null
  let dictation: Awaited<ReturnType<typeof installedDictation>> = null
  let listening: AbortController | null = null
  let watch: number | undefined
  const history: SceneTurn[] = []
  const lifetime = new AbortController()

  function update() {
    clear.hidden = !log.childElementCount && !input.value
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
  function reset() {
    cancelDictation()
    reader.stop()
    active?.abort()
    active = null
    input.value = ''
    history.length = 0
    log.replaceChildren()
    more.open = false
    status.textContent = ''
    update()
  }
  function refresh() {
    const current = scope()
    if (key !== current?.key) {
      key = current?.key
      reset()
    }
    const label = current?.label ?? (surface === 'editor' ? 'No Place selected' : 'No active walk')
    if (title.textContent !== label) title.textContent = label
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
  if (surface === 'scanner') addPrompt('scan-line', 'What should I scan next?', 'What should I scan next? What detail is missing from my walk?', false)
  examples.forEach(([icon, name, question], i) => addPrompt(icon, name, question, i >= (surface === 'scanner' ? 2 : 3)))
  if (surface === 'editor') {
    const hint = document.createElement('p')
    hint.textContent = 'Try “Highlight desk”, “Rename desk to workbench” or “Undo rename”.'
    more.append(hint)
  }

  function cancel() {
    if (!active) return
    active.abort()
    active = null
    input.value = log.lastElementChild?.textContent ?? ''
    log.lastElementChild?.remove()
    status.textContent = 'Stopped. Edit your question or try again.'
    update()
  }

  function showReply(reply: SceneReply) {
    const entry = document.createElement('article')
    const answer = document.createElement('p')
    answer.textContent = reply.answer
    entry.append(answer)
    if (reply.evidence?.length) {
      const details = document.createElement('details')
      const summary = document.createElement('summary')
      summary.innerHTML = lucideIcon('chevron-down', { size: '16' })
      summary.append('Scene evidence (' + reply.evidence.length + ')')
      details.append(summary)
      const list = document.createElement('ul')
      for (const fact of reply.evidence) {
        const li = document.createElement('li')
        li.textContent = fact
        list.append(li)
      }
      details.append(list)
      entry.append(details)
    }
    if (onAction) for (const action of reply.actions ?? []) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = action.label
      button.onclick = () => {
        refresh()
        if (!log.contains(button) || !key || active) return
        close()
        onAction(action.id)
      }
      entry.append(button)
    }
    const source = document.createElement('footer')
    const name = document.createElement('span')
    name.textContent = reply.source ?? ''
    source.append(name)
    reader.attach(source, reply.answer)
    entry.append(source)
    log.append(entry)
    // Start at the beginning of a long response instead of jumping to its last line.
    scroller.scrollTop = entry.offsetTop
  }

  form.onsubmit = async event => {
    event.preventDefault()
    refresh()
    const question = input.value.trim()
    if (!key || !question || active || listening) return
    reader.stop()
    const request = new AbortController()
    active = request
    input.value = ''
    const row = document.createElement('p')
    row.className = 'sc-question'
    row.textContent = question
    log.append(row)
    status.textContent = 'Thinking…'
    update()
    scroller.scrollTop = scroller.scrollHeight
    try {
      const reply = await ask(question, history.slice(), request.signal)
      if (request.signal.aborted) return
      refresh()
      if (request !== active) return
      if (!reply.answer?.trim()) throw new Error('Missing answer')
      status.textContent = ''
      showReply(reply)
      if (!reply.local) {
        history.push({ role: 'user', content: question }, { role: 'assistant', content: reply.answer.slice(0, 1000) })
        if (history.length > 4) history.splice(0, 2)
      }
      input.value = ''
    } catch (error) {
      if (request.signal.aborted) return
      refresh()
      if (request !== active) return
      row.remove()
      input.value = question
      status.textContent = error instanceof SceneRequestError ? error.message
        : 'Companion couldn’t answer. Check your connection to the Hub and try again.'
      scroller.scrollTop = scroller.scrollHeight
    } finally {
      if (request === active) {
        active = null
        update()
      }
    }
  }
  function close() {
    if (panel.hidden) return
    window.clearInterval(watch)
    cancelDictation()
    reader.stop()
    cancel()
    if (panel.hasAttribute('popover')) panel.hidePopover()
    panel.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    trigger.focus({ preventScroll: true })
  }
  function open(initialQuestion?: string) {
    if (lifetime.signal.aborted) return
    refresh()
    if (panel.hidden) {
      // WebXR DOM overlays show body content only. The browser's top layer disappears.
      panel.removeAttribute('popover')
      panel.hidden = false
      if (!overArSession(document) && typeof panel.showPopover === 'function') {
        panel.popover = 'manual'
        panel.showPopover()
      }
      trigger.setAttribute('aria-expanded', 'true')
      panel.focus({ preventScroll: true })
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
        if (current?.key !== key || (current && current.label !== title.textContent)) refresh()
      }, 750)
    }
    if (initialQuestion) prefill(initialQuestion)
  }

  trigger.onclick = () => panel.hidden ? open() : close()
  clear.onclick = reset
  dismiss.onclick = close
  stop.onclick = cancel
  input.oninput = () => {
    status.textContent = ''
    update()
  }
  // Check the active scope before any existing button, including an old read-aloud control.
  panel.addEventListener('click', event => {
    if (scope()?.key !== key) {
      event.preventDefault()
      event.stopPropagation()
      refresh()
    }
  }, { capture: true })
  panel.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') close()
    else if (event.target === input && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      form.requestSubmit()
    }
  }
  for (const el of [trigger, panel]) el.addEventListener('beforexrselect', event => event.preventDefault())
  window.addEventListener('pagehide', () => { close(); reset() }, { signal: lifetime.signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelDictation(); reader.stop() }
  }, { signal: lifetime.signal })
  return {
    open, close, reset, refresh,
    destroy() {
      window.clearInterval(watch)
      lifetime.abort()
      reset()
      trigger.remove()
      panel.remove()
    },
  }
}
