import { installedDictation } from './scene-dictation.ts'
import { localVoices, playGuideReply, primeVoice, type Guide, type GuideAudio } from './voice/playback.ts'

export type { GuideAudio } from './voice/playback.ts'

type Dictation = NonNullable<Awaited<ReturnType<typeof installedDictation>>>
type VoiceEvents = { frame(audio?: GuideAudio): void; status(message: string): void }

function onePhrase(dictate: Dictation, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const cancel = () => reject(new Error('Stopped listening'))
    signal.addEventListener('abort', cancel, { once: true })
    dictate(signal, (words, error) => {
      signal.removeEventListener('abort', cancel)
      if (!signal.aborted && !error && words.trim()) resolve(words.trim())
      else reject(new Error(error || 'No local transcript'))
    })
  })
}

// This worker is exclusively for microphone input. It receives only raw PCM
// and a sequence number. Cancellation drops late results, including during a
// headset interruption, and a hung model is discarded after a bounded wait.
function transcription(
  worker: Worker,
  id: number,
  signal: AbortSignal,
  status: VoiceEvents['status'],
  samples?: Float32Array,
) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(fail, samples ? 30_000 : 180_000)
    function clear() {
      clearTimeout(timer)
      signal.removeEventListener('abort', fail)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    function fail() {
      clear()
      reject(new Error('Local transcription unavailable'))
    }
    signal.addEventListener('abort', fail, { once: true })
    worker.onerror = worker.onmessageerror = fail
    worker.onmessage = ({ data }) => {
      if (data?.id !== id) return
      if (typeof data.progress === 'number') {
        status('Loading speech recognition… ' + data.progress + '%')
        return
      }
      if (typeof data.text !== 'string' || (!samples && data.text !== 'ready')) return fail()
      clear()
      resolve(data.text.trim())
    }
    try {
      worker.postMessage({ id, samples }, samples ? [samples.buffer] : [])
    } catch {
      fail()
    }
  })
}

/**
 * Per-room local speech. The UI controls the turn sequence and decides whether
 * final transcripts are drafts or confirmed questions. No Memory, account or
 * Scan data is passed to downloadable recognition, and no remote speech API
 * is ever a fallback for either engine.
 */
export function createGuideVoice({ frame, status }: VoiceEvents) {
  let installed: Dictation | null = null
  let recognizer: Worker | undefined
  let audio: AudioContext | undefined
  let current: AbortController | undefined
  let sequence = 0
  let downloadable = false
  let disposed = false

  function stop() {
    current?.abort()
    current = undefined
  }
  function hide() {
    if (document.hidden) stop()
  }
  document.addEventListener('visibilitychange', hide)
  window.addEventListener('pagehide', stop)

  function dispose() {
    if (disposed) return
    disposed = true
    stop()
    recognizer?.terminate()
    recognizer = undefined
    if (audio) void audio.close().catch(() => {})
    document.removeEventListener('visibilitychange', hide)
    window.removeEventListener('pagehide', stop)
  }

  async function run<T>(signal: AbortSignal, work: (local: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    if (disposed || document.hidden) throw new Error('Guide inactive')
    stop()
    const job = new AbortController()
    current = job
    const abort = () => job.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const result = await work(job.signal)
      job.signal.throwIfAborted()
      return result
    } finally {
      signal.removeEventListener('abort', abort)
      job.abort()
      if (current === job) current = undefined
    }
  }

  function canDownload() {
    return (
      !disposed &&
      !import.meta.env?.VITE_DISABLE_PWA &&
      globalThis.isSecureContext === true &&
      typeof Worker !== 'undefined' &&
      typeof WebAssembly !== 'undefined' &&
      typeof AudioContext !== 'undefined' &&
      typeof AudioWorkletNode !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    )
  }

  async function prepare() {
    if (disposed) return
    localVoices() // Some engines populate their voice list only after the first call.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const local = await Promise.race([
        installedDictation(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 2500)
        }),
      ])
      if (!disposed) installed = local
    } finally {
      clearTimeout(timer)
    }
  }

  async function download(signal: AbortSignal) {
    if (!canDownload()) throw new Error('Speech downloads unavailable')
    if (recognizer) return
    await run(signal, async (local) => {
      status('Preparing local speech recognition…')
      const { recognition } = await import('./voice/models.ts')
      local.throwIfAborted()
      const worker = recognition()
      try {
        await transcription(worker, ++sequence, local, status)
        local.throwIfAborted()
        recognizer = worker
        status('On-device recognition ready.')
      } catch (error) {
        worker.terminate()
        throw error
      }
    })
  }

  // Called synchronously inside a tap or controller press. No mic is opened.
  function prime() {
    if (disposed || document.hidden) return
    if (downloadable || recognizer) {
      if (!audio || audio.state === 'closed') audio = new AudioContext()
      if (audio.state !== 'running') void audio.resume().catch(() => {})
    }
    if (!downloadable) primeVoice()
  }

  async function listen(signal: AbortSignal) {
    return run(signal, async (local) => {
      const worker = recognizer
      let words: string
      if (worker && audio) {
        const { capturePhrase } = await import('./voice/models.ts')
        local.throwIfAborted()
        const pcm = await capturePhrase(audio, local)
        local.throwIfAborted()
        status('Transcribing on this device…')
        try {
          words = await transcription(worker, ++sequence, local, status, pcm)
        } catch (error) {
          if (!local.aborted) {
            worker.terminate()
            recognizer = undefined
          }
          throw error
        }
      } else if (installed && !worker) {
        words = await onePhrase(installed, local)
      } else throw new Error('Local recognition unavailable')
      if (!words || words.length > 500) throw new Error('Try a shorter question')
      return words
    })
  }

  async function speak(guide: Guide, text: string, signal: AbortSignal) {
    return run(signal, async (local) => {
      if (downloadable && !audio) throw new Error('Start audio from a tap')
      const synthesis = downloadable ? (await import('./voice/models.ts')).synthesis : undefined
      local.throwIfAborted()
      await playGuideReply(guide, text, {
        signal: local,
        synthesis,
        context: synthesis ? audio : undefined,
        frame,
        progress: status,
      })
    })
  }

  return {
    prepare,
    prime,
    listen,
    speak,
    stop,
    dispose,
    download,
    canDownload,
    canListen: () => !disposed && !!(recognizer || installed),
    canSpeak: () => !disposed && (downloadable || !!localVoices().length),
    useGuideVoices(enabled: boolean) {
      stop()
      downloadable = enabled && canDownload()
    },
  }
}
