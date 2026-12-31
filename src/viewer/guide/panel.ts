import * as THREE from 'three'
import { createGuideVoice, type GuideAudio } from '../../agents/guide-voice.ts'
import { createGuideActor, type GuideActor } from '../guide-actor.ts'
import { canPlaceGuide, startGuideAR } from '../guide-ar.ts'
import { type Guide, type Turn, replyToGuide } from './guideDialogue.ts'
import type { VisitSelection } from './visitSelection.ts'
import type { Plans } from './guideChannel.ts'
import { thread } from './thread.ts'
import { button, el, labelled } from './dom.ts'

import type { flatView } from './flat.ts'
import type { GuideARRoom } from '../guide-ar-room.ts'
import type { createCapture } from './reconstruction.ts'
type Host = {
  room?: () => GuideARRoom | undefined
  roomAccess?: () => boolean
  roomWarning?: () => string | undefined
  roomActive?: (on: boolean) => void
  roomSupport?: (ok: boolean) => void
  portrait?: ReturnType<typeof flatView>['frame']
  panel: HTMLElement
  root: THREE.Group
  current(): boolean
  exit(): void
  selection?: VisitSelection
  designAnswer?(guide: Guide, question: string): string | undefined
  localAnswer?(question: string): string
  focus?(): { record: Turn['record']; objectId: string | null }
  saved?(plans: Plans | undefined, last: Turn | undefined, ready: boolean): void
}
const names = { oscar: 'Oscar', june: 'June', iris: 'Iris' }
const stopWords =
  /^(?:(?:hey )?(?:oscar|june|iris)[, ]+)?(?:please )?(?:stop(?: listening| voice chat)?|end voice chat|mute(?: microphone)?)[.!?]*$/i
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 350))

/** Editor tools never parent the guide to a mesh or an exported project. */
export function mountGuide(host: Host) {
  const { selection, panel } = host
  const life = new AbortController()
  const current = () => !life.signal.aborted && host.current()
  const body = new THREE.Group()
  host.root.add(body)
  let guide: Guide = selection?.dialogue?.guide ?? 'oscar'
  let actor: GuideActor | undefined
  let audio: GuideAudio | undefined
  let active: AbortController | undefined
  let generation = 0
  let mode: 'idle' | 'chat' | 'reading' | 'dictate' | 'download' = 'idle'
  let phase: 'idle' | 'listening' | 'thinking' | 'speaking' = 'idle'
  let session: XRSession | undefined,
    placing = false
  const title = el('h2')
  const choices = el('div', 'sg-row sg-guides')
  choices.setAttribute('role', 'group')
  choices.setAttribute('aria-label', 'Choose a guide')
  const status = el('div', 'sg-status')
  status.setAttribute('role', 'status')
  const note = el('div', 'sg-status')
  note.setAttribute('role', 'status')
  const proposal = el('div', 'sg-design-reply')
  proposal.hidden = true
  proposal.setAttribute('aria-live', 'polite')
  const log = el('div', 'sg-log')
  log.setAttribute('role', 'log')
  log.setAttribute('aria-label', 'Conversation')
  const overlay = el('div', 'sg-overlay')
  overlay.hidden = true
  const xrStatus = el('span')
  const xrExit = button('Exit AR', () => void session?.end())
  const xrTalk = button('Talk', toggleChat)
  const xrStop = button('Stop', stop)
  overlay.append(xrStatus, xrTalk, xrStop, xrExit)
  document.body.append(overlay)
  const say = (message: string) => {
    note.textContent = message
    xrStatus.textContent = message
  }
  const voice = createGuideVoice({
    frame: (frame) => {
      if (!current()) return
      audio = frame
      if (audio) say('Speaking…')
    },
    status: say,
  })
  const convo = thread(selection?.dialogue, current, render)
  const refresh = button('Refresh conversation', () => void convo.read(true))
  refresh.hidden = !selection?.dialogue
  const head = el('div', 'sg-head')
  head.append(title)
  if (!selection) head.append(button('Close guide', host.exit))
  const form = el('form', 'sg-row')
  const input = el('input')
  input.type = 'text'
  input.maxLength = 500
  input.autocomplete = 'off'
  input.spellcheck = false
  input.setAttribute('autocorrect', 'off')
  input.setAttribute('aria-label', 'Message your guide')
  const send = el('button', 'sg-fill', 'Send')
  send.setAttribute('aria-label', 'Send message')
  send.type = 'submit'
  form.onsubmit = (event) => {
    event.preventDefault()
    if (!convo.blocked() && mode === 'idle') void ask(input.value)
  }
  form.append(input, send)
  // Jump between the question and the layout without remounting either form.
  const askDesign = button('Ask guide', () => {
    input.focus({ preventScroll: true })
    form.scrollIntoView({ block: 'center' })
  })
  const backToDesign = button('Back to design', () => {
    askDesign.focus({ preventScroll: true })
    head.scrollIntoView({ block: 'start' })
  })
  askDesign.hidden = backToDesign.hidden = true
  head.append(askDesign)
  const tools = el('div', 'sg-row')
  const talk = button('Voice chat', () => {
    setup.hidden = !setup.hidden
    update()
    if (!setup.hidden) setup.scrollIntoView({ block: 'nearest' })
  })
  const dictate = button('Dictate', () => void run('dictate'))
  const interrupt = button('Interrupt and listen', toggleChat)
  const end = button('Stop voice chat', stop)
  const ar = button('Place in my room', () => enterAR())
  ar.disabled = true
  const arHint = el('p', 'sg-helper', 'Checking headset support…')
  const arRow = el('div', 'sg-row')
  arRow.append(ar, arHint)
  tools.append(talk, dictate, interrupt, end, backToDesign)
  const setup = el('div', 'sg-setup')
  setup.hidden = true
  const start = button('Start voice chat', toggleChat)
  start.className = 'sg-fill'
  const permit = el('input')
  permit.type = 'checkbox'
  permit.onchange = () => {
    if (!permit.checked) stop()
    update()
  }
  const download = button('Download speech recognition', () => void run('download'))
  const useVoice = el('input')
  useVoice.type = 'checkbox'
  useVoice.onchange = () => {
    stop()
    voice.useGuideVoices(useVoice.checked)
    update()
  }
  const models = el('details')
  models.append(
    el('summary', '', 'On-device speech options'),
    el('p', '', 'Optional English recognition downloads about 65 MB from Scan and Hugging Face.'),
    download,
    el(
      'p',
      '',
      'Optional voices fetch about 30 MB of tools from jsDelivr and cdnjs and 63 MB per guide from Hugging Face. Downloads may repeat.',
    ),
    labelled('Use downloadable voices', useVoice),
  )
  models.hidden = !voice.canDownload()
  const hint = el('p')
  const notice = selection?.dialogue
    ? 'Save each final transcript and reply in Memory'
    : 'Add each final transcript and reply to this tab'
  const consentLabel = labelled(notice, permit)
  setup.append(
    el(
      'p',
      '',
      'The mic reopens after each reply. Audio stays here. Use Dictate to check words before sending. Say “stop listening” or use Stop.',
    ),
    consentLabel,
    hint,
    models,
    start,
  )
  const sync = el('div', 'sg-row')
  sync.append(status, refresh)
  panel.classList.add('sg-panel')
  panel.replaceChildren(head, choices, arRow, sync, log, proposal, form, tools, note, setup)
  const radios = (Object.keys(names) as Guide[]).map((g) => {
    const b = button(names[g], () => {
      stop()
      choose(g)
    })
    b.style.setProperty('--portrait', 'url("/guides/' + g + '.webp")')
    choices.append(b)
    return { g, b }
  })
  function update() {
    const busy = convo.writing() || mode !== 'idle'
    input.disabled = busy
    send.disabled = busy || convo.blocked() || !input.value.trim()
    refresh.disabled = busy
    const live = mode === 'chat'
    talk.hidden = busy
    end.hidden = !busy || mode === 'idle'
    end.textContent = live
      ? 'Stop voice chat'
      : mode === 'download'
        ? 'Cancel download'
        : mode === 'reading'
          ? 'Stop speaking'
          : 'Stop listening'
    interrupt.hidden = !live || phase !== 'speaking'
    dictate.hidden = !voice.canListen() || busy
    dictate.disabled = convo.blocked() || !!input.value
    if (busy && mode !== 'download') setup.hidden = true
    download.disabled = busy
    useVoice.disabled = busy
    permit.disabled = busy
    hint.textContent = !voice.canListen()
      ? 'Local recognition unavailable. Download it if offered, or type.'
      : !voice.canSpeak()
        ? 'Choose a local English voice or enable downloadable voices.'
        : 'On-device speech ready.'
    if (!busy && (!voice.canListen() || !voice.canSpeak())) models.open = true
    start.disabled =
      busy || convo.blocked() || !!input.value || !permit.checked || !voice.canListen() || !voice.canSpeak()
    xrTalk.textContent = live && phase === 'speaking' ? 'Interrupt' : live ? 'Stop' : 'Talk'
    for (const { g, b } of radios) {
      b.setAttribute('aria-pressed', String(g === guide))
      b.disabled = convo.writing()
    }
  }
  function choose(next: Guide) {
    if (!current()) return
    title.textContent = 'Talk with ' + names[next]
    input.placeholder = proposal.hidden ? 'Ask ' + names[next] + ' about this room' : 'Ask about your layout'
    if (guide === next && actor) {
      update()
      return
    }
    guide = next
    const version = ++generation
    actor?.root.removeFromParent()
    actor?.dispose()
    actor = undefined
    update()
    if (host.portrait) return
    void createGuideActor(guide)
      .then((a) => {
        if (version !== generation || !current()) return a.dispose()
        actor = a
        body.add(a.root)
      })
      .catch(() => {
        if (version === generation && current())
          say('The guide could not load. Try the guide button again or use text.')
      })
  }
  function render(confirmed?: Turn) {
    if (!current()) return
    if (convo.failure()) stop()
    if (confirmed && confirmed.question === input.value) input.value = ''
    status.textContent = convo.status()
    const { turns, plans } = convo.state()
    const last = turns.at(-1)
    host.saved?.(plans, last, !convo.blocked())
    const greeting = selection
      ? 'Ask what changed, where a landmark was or how far apart two points are.'
      : 'Ask which scans are visible or what you can do with this room.'
    if (log.dataset.version !== String(convo.state().version)) {
      log.dataset.version = String(convo.state().version)
      log.replaceChildren()
      if (!last) log.append(el('p', 'sg-helper', greeting))
      for (const turn of turns) {
        const item = el('article')
        const read = button('Read ' + names[turn.guide] + ' reply', () => {
          choose(turn.guide)
          void run('reading', turn)
        })
        item.append(
          el('p', 'sg-me', turn.question),
          el('strong', '', names[turn.guide]),
          el('p', '', turn.answer),
          read,
        )
        log.append(item)
      }
      log.scrollTop = log.scrollHeight
    }
    update()
  }
  function stop() {
    active?.abort()
    active = undefined
    voice.stop()
    audio = undefined
    mode = 'idle'
    phase = 'idle'
    say('')
    update()
  }
  async function ask(raw: string) {
    const question = raw.trim()
    if (
      !current() ||
      convo.blocked() ||
      !question ||
      question.length > 500 ||
      /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(question)
    )
      return
    const name = /^(?:(?:hey|hi|hello)[, ]+)?(oscar|june|iris)\b/i.exec(question)?.[1].toLowerCase() as
      | Guide
      | undefined
    if (name && name !== guide) choose(name)
    const design = host.designAnswer?.(guide, question)
    if (design !== undefined) {
      const turn: Turn = {
        guide,
        record: host.focus?.().record ?? 'a',
        objectId: null,
        id: crypto.randomUUID(),
        question,
        answer: design,
      }
      input.value = ''
      proposal.replaceChildren(
        el('strong', '', names[guide] + ' · What if'),
        el('p', '', turn.answer),
        button('Read design reply', () => {
          choose(turn.guide)
          void run('reading', turn)
        }),
      )
      update()
      proposal.scrollIntoView({ block: 'nearest' })
      return turn
    }
    input.value = question
    const result = selection
      ? replyToGuide(selection.pair, guide, question, convo.state().turns, host.focus?.())
      : { record: 'a' as const, objectId: null, answer: host.localAnswer!(question) }
    const turn: Turn = {
      id: crypto.randomUUID(),
      question,
      guide,
      answer: result.answer.length > 2000 ? 'Choose one landmark to discuss.' : result.answer,
      objectId: result.objectId,
      record: result.record,
    }
    if (await convo.append(turn)) return turn
  }
  function toggleChat() {
    if (mode === 'chat' && phase !== 'speaking') {
      stop()
      return
    }
    if (mode !== 'chat' && start.disabled) {
      setup.hidden = false
      say('Set up voice chat and confirm your choice in the editor first.')
      return
    }
    void run('chat', undefined, mode === 'chat')
  }
  async function run(next: Exclude<typeof mode, 'idle'>, turn?: Turn, interrupted = false) {
    if (!current() || document.hidden || convo.writing()) return
    stop()
    const job = new AbortController()
    const alive = () => !job.signal.aborted && !document.hidden && current()
    active = job
    mode = next
    update()
    let failure = 'Check your audio settings and try again.'
    let notice = ''
    try {
      if (next === 'download') {
        failure = 'Could not load on-device recognition. Try Wi-Fi or type instead.'
        await voice.download(job.signal)
        notice = 'On-device recognition ready.'
        return
      }
      voice.prime()
      if (interrupted) await pause()
      do {
        if (!alive()) return
        if (next !== 'reading') {
          phase = 'listening'
          say('Listening…')
          update()
          failure = 'No local transcript. Check microphone access, then try again or type.'
          const words = (await voice.listen(job.signal)).trim()
          if (!alive()) return
          if (next === 'dictate') {
            input.value = words
            return
          }
          if (stopWords.test(words)) {
            notice = 'Voice chat stopped.'
            return
          }
          phase = 'thinking'
          say('Preparing reply…')
          update()
          turn = await ask(words)
        }
        if (!turn || !alive()) return
        phase = 'speaking'
        say('Preparing voice…')
        update()
        failure = 'The reply is in the conversation. Check voice options, then press Read to try again.'
        await voice.speak(turn.guide, turn.answer, job.signal)
        if (!alive()) return
        if (next === 'chat') {
          phase = 'idle'
          say('Your turn…')
          update()
          await pause()
        }
      } while (next === 'chat' && alive())
    } catch {
      if (alive()) notice = failure
    } finally {
      if (active === job) {
        stop()
        say(notice)
        if (notice === failure) setup.hidden = false
      }
    }
  }
  function frame(now: number, dt: number) {
    if (!current()) return
    const pose = { listening: phase === 'listening', thinking: phase === 'thinking', audio }
    host.portrait?.(guide, now, pose)
    actor?.update(now, dt, pose)
  }
  let afterCapture: (() => void) | undefined
  function exitAR() {
    if (!placing) return
    session = undefined
    placing = false
    host.roomActive?.(false)
    overlay.hidden = true
    stop()
    ar.disabled = false
    const finish = afterCapture
    afterCapture = undefined
    finish?.()
  }
  function enterAR(capture?: ReturnType<typeof createCapture>, finish?: () => void) {
    if (placing || !current() || ar.disabled) return false
    if (!capture && host.roomAccess && !host.roomAccess()) {
      say(host.roomWarning?.() || 'Finish room setup or reload the room before entering AR.')
      return false
    }
    if (!actor) {
      say('Wait for the guide to load, then try again.')
      return false
    }
    const room = capture ? undefined : host.room?.()
    stop()
    xrTalk.hidden = xrStop.hidden = !!capture
    afterCapture = finish
    placing = true
    host.roomActive?.(true)
    say('Check the headset for a permission request.')
    ar.disabled = true
    void startGuideAR({
      actor: body,
      room,
      capture: capture?.frame,
      captureLost: capture?.lost,
      update: frame,
      current,
      overlay,
      onReady: (s) => {
        session = s
        if (!current()) {
          void s.end()
          return
        }
        stop()
        overlay.hidden = false
      },
      onEnd: exitAR,
      onTalk: toggleChat,
      onStop: stop,
      status: () => note.textContent || names[guide],
    }).catch(() => {
      capture?.lost()
      exitAR()
      if (current()) say('Could not start AR. Check headset permissions and floor tracking.')
    })
    return true
  }
  input.oninput = update
  const { signal } = life
  const online = () => void convo.read()
  const timer = selection?.dialogue ? window.setInterval(online, 15000) : undefined
  window.addEventListener('online', online, { signal })
  window.speechSynthesis?.addEventListener?.('voiceschanged', update, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) stop()
    },
    { signal },
  )
  choose(guide)
  render()
  void convo.read()
  void voice
    .prepare()
    .then(() => {
      if (current()) update()
    })
    .catch(() => {})
  let supported = false
  function placementHint() {
    if (!supported) return
    arHint.textContent = !proposal.hidden
      ? host.roomAccess
        ? 'Check floor points to see this saved option in your room.'
        : 'Guide only. Enable room access in Memory to place furniture.'
      : host.roomAccess
        ? 'Match the numbered floor points for a saved spot. With no marks, placement is temporary.'
        : 'Aim at the floor to place your guide. This does not align the scan.'
  }
  void canPlaceGuide()
    .catch(() => false)
    .then((ok) => {
      if (!current()) return
      ar.disabled = !ok || !!host.portrait
      host.roomSupport?.(!ar.disabled)
      supported = !ar.disabled
      if (supported) placementHint()
      else arHint.textContent = 'Real-world placement needs an AR-capable browser.'
    })
  function clearDesignAnswer() {
    if (proposal.querySelector('button')) stop()
    proposal.replaceChildren(
      el('p', 'sg-helper', 'Ask about a gap or compare options. Design replies stay in this tab.'),
    )
  }
  return {
    clearDesignAnswer,
    designing(on: boolean) {
      stop()
      input.value = ''
      log.hidden = sync.hidden = on
      // Permission for a local design question must never arm the saved conversation.
      permit.checked = false
      consentLabel.replaceChildren(permit, on ? 'Keep design questions and replies in this tab' : notice)
      proposal.hidden = askDesign.hidden = backToDesign.hidden = !on
      placementHint()
      clearDesignAnswer()
      input.placeholder = on ? 'Ask about your layout' : 'Ask about this room'
      update()
    },
    frame,
    immersive: () => !!session,
    capture: enterAR,
    arPending: () => placing,
    dispose() {
      if (signal.aborted) return
      life.abort()
      window.clearInterval(timer)
      void session?.end().catch(() => {})
      stop()
      voice.dispose()
      actor?.dispose()
      body.removeFromParent()
      overlay.remove()
      panel.remove()
    },
  }
}
