// Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice.
import { CUT_OFF, deviceVoice } from './device.ts'

export type Guide = 'oscar' | 'june' | 'iris'
type VitsReply =
  | { id: number; audio: ArrayBuffer }
  | { id: number; progress: { loaded: number; total: number } }
  | { id: number; error: string }
const LOCAL_TTS_SILENCE_MS = 60_000

export type GuideAudio = {
  speech: string
  rate: number
  word?: number
  duration?: number
  energy?: () => number
  position?: () => number
}

type Playback = {
  signal: AbortSignal
  context?: AudioContext
  synthesis?: () => Worker
  frame: (audio?: GuideAudio) => void
  progress: (message: string) => void
}

const rates = { oscar: 0.96, june: 1, iris: 1.04 }
const speakers = {
  oscar: 'en_US-joe-medium',
  june: 'en_GB-cori-medium',
  iris: 'en_GB-alba-medium',
}

export function localVoices(): SpeechSynthesisVoice[] {
  try {
    if (!window.SpeechSynthesisUtterance) return []
    return window.speechSynthesis?.getVoices().filter((v) => v.localService && /^en(?:[-_]|$)/i.test(v.lang)) ?? []
  } catch {
    return []
  }
}

// On iOS the first call must be inside a tap. Prime only the chosen local engine.
export function primeVoice() {
  if (!navigator.vendor.startsWith('Apple') || (navigator.maxTouchPoints ?? 0) < 2) return
  const voice = localVoices()[0]
  const synth = window.speechSynthesis
  if (!voice || synth.speaking || synth.pending) return
  try {
    const line = new window.SpeechSynthesisUtterance('')
    line.voice = voice
    synth.speak(line)
    synth.cancel()
  } catch {
    // A blocked device will report failure when actually asked to speak.
  }
}

// Keep device utterances short (several engines stop mid-paragraph), while preserving decimals.
export function speechLines(answer: string) {
  const prose = answer
    .replace(/[<>]/g, ' ')
    .replace(/(\d)\s*cm\b/g, '$1 centimeters')
    .replace(/(\d)\s*m\b/g, '$1 meters')
    .replace(/[·—]/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
  const lines: string[] = []
  let line = ''
  for (const word of prose.split(' ')) {
    if (line && (line.length + word.length >= 158 || (line.length >= 65 && /[.?!]$/.test(line)))) {
      lines.push(line)
      line = ''
    }
    line = line ? line + ' ' + word : word
  }
  if (line) lines.push(line)
  return lines
}

let deviceReadyAt = 0

function deviceLine(guide: Guide, speech: string, { signal, frame }: Playback) {
  const voices = localVoices()
  const voice =
    deviceVoice(
      voices,
      guide === 'oscar' ? 'male' : 'female',
      guide === 'oscar' ? 'en-US' : 'en-GB',
      guide === 'iris',
    ) ?? voices[0]
  if (!voice) throw new Error('No local device voice')
  const synth = window.speechSynthesis
  if (synth.pending) throw new Error('Device voice in use')
  const line = new window.SpeechSynthesisUtterance(speech)
  const rate = rates[guide]
  line.voice = voice
  line.lang = voice.lang
  line.rate = rate
  line.pitch = { oscar: 0.94, june: 0.97, iris: 1.04 }[guide]

  return new Promise<void>((resolve, reject) => {
    let started = false
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      line.onstart = line.onboundary = line.onend = line.onerror = null
      signal.removeEventListener('abort', fail)
      frame()
      if (ok) resolve()
      else {
        deviceReadyAt = performance.now() + CUT_OFF
        reject(new Error('Device playback failed'))
        synth.cancel()
      }
    }
    const fail = () => finish(false)
    let timer = setTimeout(fail, 5000)
    signal.addEventListener('abort', fail, { once: true })
    line.onstart = () => {
      clearTimeout(timer)
      timer = setTimeout(fail, 30_000)
      started = true
      frame({ speech, rate })
    }
    line.onboundary = (event) => {
      if (started && event.name === 'word') frame({ speech, rate, word: event.charIndex })
    }
    line.onend = () => finish(started)
    line.onerror = fail
    try {
      synth.speak(line)
    } catch {
      fail()
    }
  })
}

// A dedicated worker never shares replies with the normal assistant queue. Only fixed
// public voice files are fetched. Private text goes to the worker, never a voice API.
function renderLine(worker: Worker, guide: Guide, text: string, id: number, { signal, progress }: Playback) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    signal.throwIfAborted()
    const finish = (audio?: ArrayBuffer) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', fail)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      if (audio) resolve(audio)
      else reject(new Error('Voice generation failed'))
    }
    const fail = () => finish()
    let timer = setTimeout(fail, LOCAL_TTS_SILENCE_MS)
    signal.addEventListener('abort', fail, { once: true })
    worker.onerror = worker.onmessageerror = fail
    worker.onmessage = ({ data }: MessageEvent<VitsReply>) => {
      if (data.id !== id) return
      if ('progress' in data) {
        clearTimeout(timer)
        timer = setTimeout(fail, LOCAL_TTS_SILENCE_MS)
        const { loaded, total } = data.progress
        if (total > 0) progress('Loading voice… ' + Math.round((loaded / total) * 100) + '%')
      } else finish('audio' in data ? data.audio : undefined)
    }
    try {
      worker.postMessage({ id, text, voice: speakers[guide] })
    } catch {
      fail()
    }
  })
}

function playBuffer(buffer: AudioBuffer, speech: string, rate: number, { context, frame, signal }: Playback) {
  signal.throwIfAborted()
  if (!context || context.state !== 'running') throw new Error('Audio suspended')
  const source = context.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = rate
  source.connect(context.destination)
  const duration = buffer.duration / rate
  const pcm = buffer.getChannelData(0)
  const start = context.currentTime
  // Sample the actual output timeline. Silence closes the jaw even between words.
  const energy = () => {
    if (context.state !== 'running') return 0
    const offset = Math.floor((context.currentTime - start) * rate * buffer.sampleRate)
    let power = 0
    for (let i = offset; i < Math.min(offset + 512, pcm.length); i++) power += pcm[i] ** 2
    return Math.min(1, Math.sqrt(power / 512) * 8)
  }
  return new Promise<void>((resolve, reject) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', fail)
      source.onended = null
      source.disconnect()
      frame()
      if (ok) resolve()
      else {
        reject(new Error('Audio interrupted'))
        source.stop()
      }
    }
    const fail = () => finish(false)
    const timer = setTimeout(fail, duration * 1000 + 2000)
    signal.addEventListener('abort', fail, { once: true })
    source.onended = () => finish(true)
    source.start()
    frame({ speech, rate, duration, energy, position: () => context.currentTime - start })
  })
}

export async function playGuideReply(guide: Guide, answer: string, playback: Playback) {
  const lines = speechLines(answer)
  const { signal } = playback
  if (!lines.length) throw new Error('Empty answer')
  if (!playback.context) {
    const wait = deviceReadyAt - performance.now()
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    for (const line of lines) {
      signal.throwIfAborted()
      await deviceLine(guide, line, playback)
    }
    return
  }

  if (!playback.synthesis) throw new Error('Voice downloads unavailable')
  signal.throwIfAborted()
  const context = playback.context
  if (context.state !== 'running') throw new Error('Audio suspended')
  const worker = playback.synthesis()
  // Generate one sentence ahead while the previous one plays. Never leave an
  // unhandled rejection if playback is stopped while the worker is still busy.
  const generate = (i: number) =>
    renderLine(worker, guide, lines[i], i, playback)
      .then((wav) => context.decodeAudioData(wav))
      .catch(() => null)
  try {
    let next = generate(0)
    for (let i = 0; i < lines.length; i++) {
      const buffer = await next
      if (!buffer) throw new Error('Voice unavailable')
      signal.throwIfAborted()
      if (i + 1 < lines.length) next = generate(i + 1)
      await playBuffer(buffer, lines[i], rates[guide], playback)
    }
  } finally {
    worker.terminate()
  }
}
