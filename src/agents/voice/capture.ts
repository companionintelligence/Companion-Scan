// Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice.
export const RATE = 16000
const loaded = new WeakMap<AudioContext, Promise<void>>()

export function loadMicrophone(context: AudioContext) {
  let ready = loaded.get(context)
  if (!ready) {
    ready = context.audioWorklet.addModule(new URL('./guide-mic.worklet.js?no-inline', import.meta.url))
    loaded.set(context, ready)
    ready.catch(() => loaded.delete(context))
  }
  return ready
}

// Common capture rates can go straight to Whisper without creating and
// scheduling a second Web Audio graph on the critical path after release.
// 7 kHz Blackman-windowed sinc. Each phase is normalized for unity DC gain.
const filters = new Map<number, Float32Array[]>()
const radius = 48
function kernels(rate: number) {
  let bank = filters.get(rate)
  if (!bank) {
    // 44,100 / 16,000 = 441 / 160. At 48 kHz every sample is on phase zero.
    const phases = rate === 44100 ? 160 : 1
    bank = Array.from({ length: phases }, (_, phase) => {
      const taps = new Float32Array(2 * radius + 1)
      let sum = 0
      for (let i = 0; i < taps.length; i++) {
        const x = i - radius - phase / phases
        const t = (Math.PI * x) / radius
        const window = Math.abs(x) > radius ? 0 : 0.42 + 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t)
        const angle = (2 * Math.PI * 7000 * x) / rate
        sum += taps[i] = window * (angle === 0 ? 1 : Math.sin(angle) / angle)
      }
      for (let i = 0; i < taps.length; i++) taps[i] /= sum
      return taps
    })
    filters.set(rate, bank)
  }
  return bank
}

function downsample(frames: Float32Array[], count: number, rate: number) {
  const bank = kernels(rate)
  const source = new Float32Array(count + 2 * radius)
  let index = radius
  for (const frame of frames) {
    source.set(frame, index)
    index += frame.length
  }
  const step = rate === 44100 ? 441 : 3
  const out = new Float32Array(Math.round((count * RATE) / rate))
  for (let i = 0; i < out.length; i++) {
    const pos = i * step
    const offset = Math.floor(pos / bank.length)
    const taps = bank[pos % bank.length]
    let sum = 0
    for (let j = 0; j < taps.length; j++) sum += source[offset + j] * taps[j]
    out[i] = sum
  }
  return out.buffer
}

export async function voicePCM(frames: Float32Array[], rate: number): Promise<ArrayBuffer> {
  const count = frames.reduce((n, frame) => n + frame.length, 0)
  if (count < rate / 8) throw new Error('Please speak a little longer')
  // Some mobile capture paths already provide the exact rate Whisper accepts.
  // Preserve channel samples in a new buffer without a second audio graph.
  if (rate === RATE) {
    const pcm = new Float32Array(count)
    let pos = 0
    for (const frame of frames) {
      pcm.set(frame, pos)
      pos += frame.length
    }
    return pcm.buffer
  }
  if (rate === 48000 || rate === 44100) return downsample(frames, count, rate)
  const converter = new OfflineAudioContext(1, Math.round((count * RATE) / rate), RATE)
  const source = converter.createBufferSource()
  source.buffer = converter.createBuffer(1, count, rate)
  const mono = source.buffer.getChannelData(0)
  let offset = 0
  for (const frame of frames) {
    mono.set(frame, offset)
    offset += frame.length
  }
  source.connect(converter.destination)
  source.start()
  const result = await converter.startRendering()
  return result.getChannelData(0).slice().buffer
}

// A quiet tail ends one turn. Never send silence to the recognizer: a speech
// model may produce plausible words even for an empty clip.
export function speechGate() {
  let voiced = 0
  let quiet = 0
  let started = false
  return (frame: Float32Array) => {
    let power = 0
    for (const sample of frame) power += sample * sample
    const audible = Math.sqrt(power / frame.length) > 0.009
    if (audible) {
      quiet = 0
      voiced++
      if (voiced >= 4) started = true
    } else {
      quiet++
      if (!started && quiet > 2) voiced = 0
    }
    return !started ? 'waiting' : quiet >= 15 ? 'done' : 'speaking'
  }
}

function stopTracks(stream: MediaStream) {
  stream.getTracks().forEach((t) => t.stop())
}

/** Collect short PCM frames without recording a media file. Stop before inference. */
export async function capturePhrase(audio: AudioContext, signal: AbortSignal): Promise<Float32Array> {
  const failed = () => new Error('No speech captured')
  if (signal.aborted) throw failed()
  const rate = audio.sampleRate
  const frames = await new Promise<Float32Array[]>((resolve, reject) => {
    let done = false
    let stream: MediaStream | undefined
    let source: MediaStreamAudioSourceNode | undefined
    let worklet: AudioWorkletNode | undefined
    const chunks: Float32Array[] = []
    let timeout = setTimeout(abort, 30000)
    function finish(saved = false) {
      if (done) return
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      if (stream) stopTracks(stream)
      if (worklet) {
        worklet.port.onmessage = null
        worklet.port.close()
        worklet.disconnect()
      }
      source?.disconnect()
      if (saved) resolve(chunks)
      else reject(failed())
    }
    function abort() {
      finish()
    }
    signal.addEventListener('abort', abort, { once: true })
    async function begin() {
      await loadMicrophone(audio)
      if (done) return
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        video: false,
      })
      if (done) return stopTracks(input)
      stream = input
      source = audio.createMediaStreamSource(input)
      worklet = new AudioWorkletNode(audio, 'guide-microphone')
      const test = speechGate()
      let window = new Float32Array(Math.round(rate / 20))
      let offset = 0
      let spoken = false
      let elapsed = 0
      clearTimeout(timeout)
      timeout = setTimeout(abort, 16_000)
      worklet.onprocessorerror = abort
      input.getTracks().forEach((track) => track.addEventListener('ended', abort, { once: true }))
      worklet.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (done) return
        for (const sample of data) {
          window[offset++] = sample
          if (offset < window.length) continue
          const stage = test(window)
          chunks.push(window)
          elapsed++
          if (stage === 'done') return finish(true)
          if (stage === 'speaking') spoken = true
          // Retain a short pre-roll. Avoid decoding a long silence or
          // submitting a clipped sentence when a noisy room never settles.
          if (!spoken && chunks.length > 12) chunks.shift()
          if ((!spoken && elapsed >= 190) || elapsed >= 290) return abort()
          window = new Float32Array(window.length)
          offset = 0
        }
      }
      source.connect(worklet)
      // The processor copies no input to its output. Keep the graph pulling on WebKit.
      worklet.connect(audio.destination)
    }
    void begin().catch(abort)
  })
  if (signal.aborted) throw failed()
  const pcm = await voicePCM(frames, rate)
  if (signal.aborted) throw failed()
  return new Float32Array(pcm)
}
