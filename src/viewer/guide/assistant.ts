import * as THREE from 'three'
import type { SceneFigure, SceneFigureHost } from '../../agents/scene-companion.ts'
import { createGuideVoice, type GuideAudio } from '../../agents/guide-voice.ts'
import { canPlaceGuide, startGuideAR } from '../guide-ar.ts'
import { createGuideActor, type GuideActor, type GuideName } from '../guide-actor.ts'
import { button, el, labelled } from './dom.ts'

interface Editor {
  current(): boolean
  camera: THREE.Camera
  target(): THREE.Vector3
  updateCamera(): void
  exit(): void
}

const names: Record<GuideName, string> = { oscar: 'Oscar', june: 'June', iris: 'Iris' }
const stopWords =
  /^(?:(?:hey )?(?:oscar|june|iris)[, ]+)?(?:please )?(?:stop(?: listening| talking)?|mute(?: microphone)?)[.!?]*$/i
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 350))

/**
 * The assistant's figure in the editor's scene: one of three guides, drawn beside what the camera looks at. It has no
 * conversation of its own. What it hears is asked in the assistant's panel, as if typed there, and it speaks the answer
 * the panel shows.
 *
 * A transient scene object. Only attach during the interactive render pass so it never appears in a project export,
 * picking pass, save, or measured bounds.
 */
export function openAssistantFigure(editor: Editor, host: SceneFigureHost): SceneFigure & { draw(scene: THREE.Scene, now: number): void; after(): void } {
  const life = new AbortController()
  const current = () => !life.signal.aborted && editor.current()
  const mount = new THREE.Group()
  const body = new THREE.Group()
  mount.add(body)
  let guide: GuideName = 'oscar'
  let actor: GuideActor | undefined
  let version = 0
  let audio: GuideAudio | undefined
  let talk: AbortController | undefined
  let phase: 'idle' | 'listening' | 'thinking' | 'speaking' = 'idle'
  let waiting = false
  let session: XRSession | undefined
  let placing = false

  const note = el('p', 'sc-figure-note')
  note.setAttribute('role', 'status')
  const overlay = el('div', 'sg-overlay')
  overlay.hidden = true
  const xrStatus = el('span')
  const xrTalk = button('Talk', () => toggleTalk())
  overlay.append(xrStatus, xrTalk, button('Exit AR', () => void session?.end()))
  document.body.append(overlay)
  const say = (message: string) => {
    note.textContent = message
    note.hidden = !message
    xrStatus.textContent = message || names[guide]
  }
  const voice = createGuideVoice({
    frame: (frame) => {
      if (current()) audio = frame
    },
    status: (message) => {
      if (current()) say(message)
    },
  })

  const choices = el('div', 'sc-figure-row')
  choices.setAttribute('role', 'group')
  choices.setAttribute('aria-label', 'Choose a guide')
  const radios = (Object.keys(names) as GuideName[]).map((name) => {
    const b = button(names[name], () => {
      stop()
      choose(name)
    })
    choices.append(b)
    return { name, b }
  })

  const place = () => {
    const target = editor.target()
    const radius = editor.camera.position.distanceTo(target)
    const left = new THREE.Vector3(-1, 0, 0).applyQuaternion(editor.camera.quaternion)
    left.y = 0
    mount.position.copy(target).addScaledVector(left.normalize(), Math.min(1.2, radius * 0.21))
    mount.position.y -= 0.82
  }
  place()
  let returnView: { eye: THREE.Vector3; target: THREE.Vector3 } | undefined
  const face = button('Face guide', () => {
    if (!current()) return
    const eye = editor.camera.position
    const target = editor.target()
    if (returnView) {
      eye.copy(returnView.eye)
      target.copy(returnView.target)
      returnView = undefined
      face.textContent = 'Face guide'
    } else {
      returnView = { eye: eye.clone(), target: target.clone() }
      const direction = eye.clone().sub(mount.position)
      direction.y = 0
      if (direction.lengthSq() < 1e-6) direction.z = 1
      target.copy(mount.position).y += 1.32
      eye.copy(target).addScaledVector(direction.normalize(), 1.65).y += 0.12
      face.textContent = 'Back to scan'
    }
    editor.updateCamera()
  })
  const talkButton = button('Talk', () => {
    if (talk) return stop()
    setup.hidden = !setup.hidden
    update()
  })
  const ar = button('Place in my room', enterAR)
  ar.hidden = true
  const tools = el('div', 'sc-figure-row')
  tools.append(talkButton, face, button('Move here', place), ar)

  // What talking does, said once before the microphone opens.
  const setup = el('div', 'sc-figure-setup')
  setup.hidden = true
  const start = button('Start talking', () => toggleTalk())
  const hint = el('p')
  const download = button('Download speech recognition', () => void fetchRecognition())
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
  setup.append(
    el('p', '', 'The microphone opens again after each answer. Audio stays on this device. Your words are asked as if you had typed them. Say “stop listening” to end.'),
    hint,
    models,
    start,
  )
  host.slot.replaceChildren(choices, tools, note, setup)
  say('')

  function update() {
    talkButton.textContent = talk ? 'Stop talking' : 'Talk'
    xrTalk.textContent = talk ? 'Stop' : 'Talk'
    if (talk) setup.hidden = true
    talkButton.setAttribute('aria-expanded', String(!setup.hidden))
    hint.textContent = !voice.canListen()
      ? 'No speech recognition on this device yet. Download it below if offered, or type.'
      : !voice.canSpeak()
        ? 'Choose a local English voice or turn on downloadable voices.'
        : ''
    hint.hidden = !hint.textContent
    if (!voice.canListen() || !voice.canSpeak()) models.open = true
    start.disabled = !!talk || !voice.canListen() || !voice.canSpeak()
    for (const { name, b } of radios) b.setAttribute('aria-pressed', String(name === guide))
  }
  function choose(next: GuideName) {
    if (!current() || (guide === next && actor)) return
    guide = next
    const mine = ++version
    actor?.root.removeFromParent()
    actor?.dispose()
    actor = undefined
    update()
    void createGuideActor(next)
      .then((a) => {
        if (mine !== version || !current()) return a.dispose()
        actor = a
        body.add(a.root)
      })
      .catch(() => {
        if (mine === version && current()) say('The guide could not load. Choose it again, or keep typing.')
      })
  }
  function stop() {
    talk?.abort()
    talk = undefined
    voice.stop()
    audio = undefined
    phase = 'idle'
    say('')
    update()
  }
  async function fetchRecognition() {
    stop()
    const job = new AbortController()
    talk = job
    let done = 'On-device recognition ready.'
    update()
    try {
      await voice.download(job.signal)
    } catch {
      done = 'Could not load on-device recognition. Try Wi-Fi or type instead.'
    }
    if (talk !== job) return
    stop()
    say(done)
    setup.hidden = false
    update()
  }
  function toggleTalk() {
    if (talk) return stop()
    if (start.disabled) {
      setup.hidden = false
      update()
      return say('Set up speech first, or type your question.')
    }
    void converse()
  }
  async function converse() {
    if (!current() || document.hidden) return
    host.quiet()
    stop()
    const job = new AbortController()
    const alive = () => !job.signal.aborted && !document.hidden && current()
    talk = job
    update()
    let failure = ''
    try {
      voice.prime()
      while (alive()) {
        phase = 'listening'
        say('Listening…')
        failure = 'Nothing heard. Check microphone access, then try again or type.'
        const words = (await voice.listen(job.signal)).trim()
        if (!alive()) return
        if (!words) throw new Error('No words')
        if (stopWords.test(words)) {
          failure = ''
          return
        }
        const called = /^(?:(?:hey|hi|hello)[, ]+)?(oscar|june|iris)\b/i.exec(words)?.[1]?.toLowerCase() as GuideName | undefined
        if (called) choose(called)
        phase = 'thinking'
        say('')
        failure = 'No answer yet. See the conversation, then try again.'
        const answer = await host.ask(words)
        if (!alive()) return
        if (!answer) throw new Error('No answer')
        phase = 'speaking'
        failure = 'The answer is in the conversation. Check voice options to hear the next one.'
        await voice.speak(guide, answer, job.signal)
        audio = undefined
        phase = 'idle'
        failure = ''
        await pause()
      }
    } catch {
      if (!alive()) failure = ''
    } finally {
      if (talk === job) {
        stop()
        say(failure)
      }
    }
  }
  function pose(now: number, dt: number) {
    actor?.update(now, dt, { listening: phase === 'listening', thinking: waiting || phase === 'thinking', audio })
  }
  function exitAR() {
    if (!placing) return
    session = undefined
    placing = false
    overlay.hidden = true
    ar.disabled = false
    stop()
  }
  function enterAR() {
    if (placing || !current()) return
    if (!actor) return say('Wait for the guide to load, then try again.')
    stop()
    placing = true
    ar.disabled = true
    say('Check the headset for a permission request.')
    void startGuideAR({
      actor: body,
      update: pose,
      current,
      overlay,
      onReady: (s) => {
        session = s
        if (!current()) return void s.end()
        say('')
        overlay.hidden = false
      },
      onEnd: exitAR,
      onTalk: toggleTalk,
      onStop: stop,
      status: () => note.textContent || names[guide],
    }).catch(() => {
      exitAR()
      if (current()) say('Could not start AR. Check headset permissions and floor tracking.')
    })
  }

  const { signal } = life
  window.speechSynthesis?.addEventListener?.('voiceschanged', update, { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop() }, { signal })
  choose(guide)
  void voice.prepare().then(() => { if (current()) update() }).catch(() => {})
  void canPlaceGuide().catch(() => false).then((ok) => { if (current()) ar.hidden = !ok })

  let previous = performance.now()
  return {
    draw(scene, now) {
      if (!current()) return editor.exit()
      if (session) return
      const p = mount.position
      const c = editor.camera.position
      mount.rotation.y = Math.atan2(c.x - p.x, c.z - p.z)
      pose(now, Math.min(0.1, (now - previous) / 1000))
      previous = now
      scene.add(mount)
    },
    after() {
      mount.removeFromParent()
    },
    thinking(on) {
      waiting = on
    },
    stop,
    dispose() {
      if (signal.aborted) return
      void session?.end().catch(() => {})
      stop()
      life.abort()
      voice.dispose()
      actor?.dispose()
      mount.removeFromParent()
      overlay.remove()
      host.slot.replaceChildren()
    },
  }
}
