import { installedDictation } from '../agents/scene-dictation.ts'
import type { localReader } from '../agents/scene-orb.ts'
import type { SceneReply } from '../agents/scene-companion.ts'
import type { WalkFocus } from './walk-focus.ts'
import type { ChatAction, ConversationPage, Choice } from './xr-conversation-types.ts'
export type { ChatAction, ConversationPage } from './xr-conversation-types.ts'

interface Options {
  /** A saved place in the headset editor: no walk to check, nothing held and no rescan guide. */
  saved?: boolean
  /** Only the mounted scanner can authorize a turn. Never trigger a hidden form button. */
  available(): boolean
  ask(question: string): Promise<void>
  models?: {
    options(): Promise<{ ids?: string[]; selected?: string; error?: string }>
    choose(id: string): boolean
  }
  stop(): void
  clear(): void
  onGap?(): void
  selectionChanged?(): void
  showSelected?(): void
  guide(): void
  guiding?(): boolean
  labels(): string[]
  reader: ReturnType<typeof localReader>
  focus: WalkFocus
}

const sessions = new WeakMap<HTMLElement, ReturnType<typeof connectConversation>>()
export function conversation(hud: HTMLElement | null) {
  return hud ? sessions.get(hud) : undefined
}

// Keep every word of a transcript available for review, even with no whitespace.
export function conversationLines(text: string, fits: (line: string) => boolean) {
  const lines: string[] = []
  let line = ''
  for (const word of text.trim().split(/\s+/)) {
    if (line && !fits(line + ' ' + word)) { lines.push(line); line = '' }
    if (!line && !fits(word)) {
      for (const ch of word) {
        if (line && !fits(line + ch)) { lines.push(line); line = '' }
        line += ch
      }
    } else line = line ? line + ' ' + word : word
  }
  if (line) lines.push(line)
  return lines
}

/** A second presentation of the scanner conversation, with the same walk,
 * history and cancellation path. Never listen on entry or send a draft on silence. */
export function connectConversation(host: HTMLElement, opts: Options) {
  let active = false
  let listening: AbortController | undefined
  let dictate: Awaited<ReturnType<typeof installedDictation>> = null
  let pending = ''
  let waiting = false
  let draft = ''
  let notice = ''
  let reply: SceneReply | undefined
  let mode: 'menu' | 'focus' | 'reply' | 'model' = 'menu'
  let models: string[] = []
  let modelIndex = 0
  let modelStatus = ''
  let modelConfirmation = ''
  let page = 0
  let revision = 0
  let cached = ''
  let lines: string[] = []
  let selectedKey: string | undefined
  let find: string | undefined
  let camera: ((id: string) => void) | undefined
  let generation = 0

  function stop() {
    generation++
    listening?.abort()
    listening = undefined
    opts.reader.stop()
    if (pending) opts.stop()
    pending = ''
  }
  function close() {
    if (!active) return
    active = false
    if (mode === 'model') mode = 'menu'
    models = []
    modelConfirmation = ''
    opts.onGap?.()
    stop()
    camera = undefined
    cached = draft = notice = ''
    lines = []
    page = 0
    revision++
  }
  function reset() {
    close()
    opts.focus.release()
    reply = undefined
    mode = 'menu'
    selectedKey = find = undefined
    revision++
  }
  function open(onCamera: (id: string) => void) {
    if (!opts.available()) return
    active = true
    camera = id => {
      if (id === 'show-selected') {
        if (!opts.focus.snapshot().focus || !opts.showSelected) return
        opts.showSelected()
        return onCamera('show-guide')
      }
      if (id === 'guide') opts.guide()
      onCamera(id)
    }
    const session = camera
    dictate = null
    void installedDictation().then(local => {
      if (active && camera === session) dictate = local
    })
  }
  function listen() {
    if (!dictate || document.hidden) return
    const session = new AbortController()
    listening = session
    dictate(session.signal, (text, error) => {
      if (session.signal.aborted || !opts.available() || !active) return
      session.abort()
      listening = undefined
      if (document.hidden) return close()
      if (error || !text || text.length > 1000) notice = error || 'Try a shorter question.'
      else draft = text
      revision++
    })
  }
  function show(result: SceneReply) {
    reply = result
    mode = 'reply'
    page = 0
    revision++
    if (active && result.cameraAction && !document.hidden) camera?.(result.cameraAction)
  }
  async function send(question: string) {
    pending = question
    waiting = false
    draft = ''
    const request = ++generation
    try { await opts.ask(question) } finally {
      if (request === generation) pending = ''
    }
  }
  function press(action: ChatAction) {
    if (!opts.available() || !active) return
    revision++
    notice = ''
    modelConfirmation = ''
    if (action === 'chat-next') { page++; return }
    page = 0
    if (action === 'chat-stop') { stop(); return }
    opts.reader.stop()
    switch (action) {
      case 'chat-model': {
        if (!opts.models || pending || listening || draft || mode !== 'menu') return
        mode = 'model'
        models = []
        modelStatus = 'Checking Hub models…'
        const turn = revision
        void opts.models.options().then(result => {
          if (turn !== revision || mode !== 'model' || !active || !opts.available()) return
          revision++
          if (!result.ids) { modelStatus = result.error || 'Reopen to check models.'; return }
          models = ['', ...result.ids]
          modelIndex = Math.max(0, models.indexOf(result.selected ?? ''))
        })
        return
      }
      case 'chat-prev-model':
      case 'chat-next-model':
        if (mode === 'model' && models.length)
          modelIndex = (modelIndex + models.length + (action === 'chat-next-model' ? 1 : -1)) % models.length
        return
      case 'chat-use-model':
        if (mode !== 'model' || !models.length) return
        if (opts.models?.choose(models[modelIndex]!)) {
          const name = models[modelIndex] || 'Server default'
          modelConfirmation = 'AI model set to ' + (name.length > 36 ? name.slice(0, 35) + '…' : name) + '. '
          mode = 'menu'
        } else {
          models = []
          modelStatus = 'Model selection changed. Reopen to check models.'
        }
        return
      case 'chat-mic': return listen()
      case 'chat-send': if (draft) void send(draft); return
      case 'chat-discard': draft = ''; return
      case 'chat-clear': opts.clear(); return
      case 'chat-again': mode = 'menu'; return
      case 'chat-focus': mode = 'focus'; return
      case 'chat-hold': if (selectedKey) opts.focus.hold(selectedKey); return
      case 'chat-release': opts.focus.release(); return
      case 'chat-read': if (reply) opts.reader.read(reply.answer); return
      case 'chat-find':
        if (reply?.actions?.some(a => a.id === 'show-selected')) camera?.('show-selected')
        else if (find && opts.labels().includes(find)) camera?.('find:' + find)
        return
      case 'chat-guide': return camera?.('guide')
      case 'chat-rescan': return void send('Rescan this one')
      case 'chat-check': return void send('Did you get it?')
      case 'chat-retry-pin':
      case 'chat-aim-help':
        if (mode === 'reply' && reply?.local && opts.guiding?.() && !pending && !listening && !draft) {
          if (action === 'chat-retry-pin' && reply.guidePrompt === 'retry') void send('Rescan it')
          if (action === 'chat-aim-help' && reply.guidePrompt === 'help') void send('Rescan help')
        }
        return
      case 'chat-ready': return void send('Am I ready to save?')
      case 'chat-change': return void send('What changed since my last question?')
      case 'chat-overview': return void send('What can you tell me about this space from my scan? What should I check next?')
      case 'chat-follow': return void send('Tell me more about your last answer. What should I verify in this space?')
      case 'chat-things': return void send('What things are here, and which room is each one in?')
      case 'chat-scan-next': return void send('What should I scan next to fill in what is missing here?')
      case 'chat-look': return void send('What am I looking at?')
      case 'chat-selected': return void send('What have I selected?')
      case 'chat-held': return void send('What am I holding?')
    }
  }

  function read(ctx: CanvasRenderingContext2D | null): ConversationPage | undefined {
    if (!opts.available() || !active) return
    const choices: Choice[] = []
    const tools: Choice[] = []
    let title = opts.saved ? 'This place' : 'Current walk'
    let text = ''
    const mic = { action: 'chat-mic', label: 'Dictate' } as const
    const more = { action: 'chat-again', label: 'Questions' } as const
    if (listening || pending) {
      title = listening ? 'Listening on this device' : waiting ? 'Waiting for Companion…' : 'Thinking…'
      text = pending || 'Pause when you’re done. Review your words before sending.'
      choices.push({ action: 'chat-stop', label: listening ? 'Cancel dictation' : 'Stop response' })
    } else if (draft) {
      title = 'Review before sending · Text only'
      text = draft
      choices.push({ action: 'chat-discard', label: 'Discard' }, { action: 'chat-send', label: 'Send question' })
    } else if (notice) {
      title = 'Try again'
      text = notice
      choices.push(more)
      if (dictate) choices.push(mic)
    } else if (mode === 'model') {
      title = 'AI model for this conversation'
      text = modelStatus
      if (models.length) {
        text = (modelIndex + 1) + ' of ' + models.length + ' · ' + (models[modelIndex] || 'Server default')
        if (models.length > 1) {
          choices.push({ action: 'chat-prev-model', label: 'Previous' }, { action: 'chat-next-model', label: 'Next' })
        } else text = 'Model list unavailable. Use the server default or go back and try again.'
        choices.push({ action: 'chat-use-model', label: models.length > 1 ? 'Use model' : 'Use default' })
      }
      tools.push(more)
    } else if (mode === 'focus') {
      const state = opts.focus.snapshot()
      const target = state.selectedKey ?? state.suggestedKey
      if (selectedKey !== target) revision++
      selectedKey = target
      const { selected, held, lookingAt } = state.spatial
      title = 'My view · On this device'
      text = 'Near center: ' + (lookingAt || 'no clear tag') + '. ' +
        (selected ? 'Selected: ' + selected + (state.focus ? ' tag ' + state.focus.ordinal : '') + '. ' : state.suggestedName
          ? 'Near your pinch: ' + state.suggestedName + '. ' : 'Pinch a room tag to select it. ') +
        (held ? 'You marked ' + held + ' as held.' : 'Only mark what you are holding.')
      choices.push({ action: 'chat-look', label: 'In front' })
      if (selected) choices.push({ action: 'chat-selected', label: 'Selected' })
      if (held) choices.push({ action: 'chat-held', label: 'Held' })
      tools.push(more)
      if (opts.guiding && (selected || lookingAt)) tools.push({ action: 'chat-rescan', label: 'Rescan' })
      if (held) tools.push({ action: 'chat-release', label: 'Release' })
      else if (target) tools.push({ action: 'chat-hold', label: 'I’m holding it' })
    } else if (mode === 'reply' && reply) {
      title = reply.source || 'Companion'
      text = reply.answer
      const label = reply.actions?.find(a => a.id.startsWith('find:'))?.id.slice(5)
      const target = label && opts.labels().includes(label) ? label : undefined
      if (target !== find) revision++
      find = target
      if (reply.actions?.some(a => a.id === 'show-selected')) choices.push({ action: 'chat-find', label: 'Show selected' })
      else if (target) choices.push({ action: 'chat-find', label: 'Find ' + target })
      else if (reply.actions?.some(a => a.id === 'guide')) choices.push({ action: 'chat-guide', label: 'Guide rescan' })
      if (!reply.local) choices.push({ action: 'chat-follow', label: 'More detail' })
      else if (reply.guidePrompt && opts.guiding?.()) choices.push(reply.guidePrompt === 'retry'
        ? { action: 'chat-retry-pin', label: 'Rescan it' } : { action: 'chat-aim-help', label: 'Help aiming' })
      if (opts.reader.playing()) choices.push({ action: 'chat-stop', label: 'Stop reading' })
      else if (opts.reader.available()) choices.push({ action: 'chat-read', label: 'Read aloud' })
      tools.push(more)
      if (dictate) tools.push(mic)
    } else {
      title = dictate ? 'Dictation on device · Review before sending' : 'Choose a question'
      text = modelConfirmation + 'Hub questions include recent chat and a scan summary. No photos or audio go with your question.'
      choices.push({ action: 'chat-overview', label: 'Overview' })
      if (opts.saved) choices.push({ action: 'chat-things', label: 'My things' }, { action: 'chat-scan-next', label: 'Scan next' })
      else choices.push({ action: 'chat-focus', label: 'My view' }, opts.guiding?.() ? { action: 'chat-check', label: 'Got it?' } : { action: 'chat-ready', label: 'Check scan' })
      if (opts.models) choices.push({ action: 'chat-model', label: 'AI model' })
      if (reply && !opts.saved) tools.push({ action: 'chat-change', label: 'What changed?' })
      if (dictate) tools.push(mic)
      if (reply) tools.push({ action: 'chat-clear', label: 'Clear chat' })
    }
    if (text !== cached) {
      cached = text
      if (ctx) ctx.font = '600 30px Manrope, system-ui, sans-serif'
      lines = conversationLines(text, s => ctx ? ctx.measureText(s).width <= 792 : s.length <= 44)
    }
    const pages = Math.max(1, Math.ceil(lines.length / 5))
    page %= pages
    if (pages > 1) {
      title = (page + 1) + '/' + pages + ' · ' + title
      if (draft && page + 1 < pages) choices.pop() // Require the last page of a long transcript before Send.
      choices.push({ action: 'chat-next', label: page + 1 === pages ? 'First page' : 'Next page' })
    }
    return { title, lines: lines.slice(page * 5, page * 5 + 5), choices, tools, revision }
  }
  const binding = {
    open, close, reset, press, read, show, available: opts.available,
    select(key?: string) { opts.focus.select(key); opts.selectionChanged?.() },
    observeHands: opts.focus.observeHands,
    trackingLost() {
      if (opts.focus.trackingLost()) opts.selectionChanged?.()
      opts.onGap?.()
    },
    retireAnswer() {
      stop()
      reply = undefined
      find = undefined
      notice = ''
      if (mode === 'reply') mode = 'menu'
      revision++
    },
    waiting() { if (active && pending) { waiting = true; revision++ } },
    timeout(message: string) {
      if (!active || !pending) return
      generation++
      pending = ''
      notice = message
      revision++
    },
    error(message: string) { notice = message },
    destroy() { reset(); if (sessions.get(host) === binding) sessions.delete(host) },
  }
  sessions.set(host, binding)
  return binding
}
