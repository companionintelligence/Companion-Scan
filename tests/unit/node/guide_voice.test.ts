import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createGuideVoice, type GuideAudio } from '../../../src/agents/guide-voice.ts'
import { speechGate, voicePCM } from '../../../src/agents/voice/capture.ts'
import { speechLines } from '../../../src/agents/voice/playback.ts'

function room(t: TestContext) {
  let voiceStops = 0
  let micStops = 0
  const lines: SpeechSynthesisUtterance[] = []
  const frames: (GuideAudio | undefined)[] = []
  const inputs: Mic[] = []
  const voices = [{ name: 'Remote', lang: 'en-GB', localService: false }]
  const document = Object.assign(new EventTarget(), { hidden: false })
  class Mic {
    static async available(options: unknown) {
      assert.deepEqual(options, { langs: ['en-US'], processLocally: true })
      return 'available'
    }
    get processLocally() {
      return this.local
    }
    set processLocally(value) {
      this.local = value
    }
    local = false
    onresult!: (event: unknown) => void
    start() {
      inputs.push(this)
    }
    abort() {
      micStops++
    }
    say(transcript: string, isFinal = true) {
      this.onresult({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] })
    }
  }
  const window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    SpeechRecognition: Mic,
    speechSynthesis: {
      getVoices: () => voices,
      speak: (line: SpeechSynthesisUtterance) => lines.push(line),
      cancel: () => voiceStops++,
    },
    SpeechSynthesisUtterance: class {
      text: string
      constructor(text: string) {
        this.text = text
      }
    },
  })
  const navigator = { language: 'en-US', vendor: '', userAgent: 'Test' }
  t.after(() => voice.dispose())
  for (const [key, value] of Object.entries({ window, document, navigator })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const voice = createGuideVoice({ frame: (f) => frames.push(f), status: () => {} })
  return { voice, document, window, inputs, lines, frames, voices, stops: () => [micStops, voiceStops] }
}

test('guide setup never listens, downloads or falls back to a network engine', async (t) => {
  const { voice, inputs, lines, window } = room(t)
  Object.defineProperty(window.SpeechRecognition, 'available', { value: async () => 'downloadable' })
  const { signal } = new AbortController()
  await voice.prepare()
  voice.useGuideVoices(true)
  voice.prime()
  assert.equal(voice.canListen(), false)
  assert.equal(voice.canSpeak(), false)
  assert.equal(voice.canDownload(), false)
  await assert.rejects(voice.download(signal))
  await assert.rejects(voice.speak('iris', 'Room detail', signal))
  await assert.rejects(voice.listen(signal))
  assert.equal(inputs.length, 0)
  assert.equal(lines.length, 0)
})

test('one local final transcript per turn, no callbacks after cancel, background or disposal', async (t) => {
  const { voice, inputs, document, stops } = room(t)
  const { signal } = new AbortController()
  await voice.prepare()
  assert.equal(inputs.length, 0)
  const first = voice.listen(signal)
  assert.equal(inputs[0]!.processLocally, true)
  inputs[0]!.say('partial', false)
  inputs[0]!.say('  What moved? ')
  assert.equal(await first, 'What moved?')
  const stale = voice.listen(signal)
  const next = voice.listen(signal)
  inputs[1]!.say('late')
  await assert.rejects(stale)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  await assert.rejects(next)
  await assert.rejects(voice.listen(signal))
  document.hidden = false
  voice.dispose()
  await assert.rejects(voice.listen(signal))
  assert.deepEqual(stops(), [3, 0])
})

test('the selected local voice drives frames only during playback and interruption clears the mouth', async (t) => {
  const { voice, lines, voices, frames, stops } = room(t)
  for (const name of ['Karen', 'Hazel', 'Daniel']) voices.push({ name, lang: 'en-GB', localService: true })
  const { signal } = new AbortController()
  for (const [index, guide] of (['june', 'iris', 'oscar'] as const).entries()) {
    const reply = voice.speak(guide, 'About 8.0 cm.', signal)
    const line = lines[index]!
    assert.equal(line.voice, voices[index + 1])
    assert.equal(frames.at(-1), undefined)
    line.onstart!.call(line, {} as SpeechSynthesisEvent)
    assert.equal(frames.at(-1)?.speech, 'About 8.0 centimeters.')
    line.onboundary!.call(line, { name: 'word', charIndex: 6 } as SpeechSynthesisEvent)
    assert.equal(frames.at(-1)?.word, 6)
    if (guide === 'oscar') {
      voice.stop()
      await assert.rejects(reply)
      assert.equal(line.onend, null)
    } else {
      line.onend!.call(line, {} as SpeechSynthesisEvent)
      await reply
    }
    assert.equal(frames.at(-1), undefined)
  }
  assert.deepEqual(stops(), [0, 1])
  assert.equal(speechLines('A <b>room</b> 2 m.').join(' ').includes('<'), false)
})

test('silence and clicks never trigger a turn, a quiet tail ends speech', () => {
  const gate = speechGate()
  const quiet = new Float32Array(512)
  const loud = new Float32Array(512).fill(0.08)
  for (let n = 0; n < 80; n++) assert.equal(gate(n % 8 === 0 ? loud : quiet), 'waiting')
  for (let n = 0; n < 3; n++) assert.equal(gate(loud), 'waiting')
  assert.equal(gate(loud), 'speaking')
  for (let n = 0; n < 14; n++) assert.equal(gate(quiet), 'speaking')
  assert.equal(gate(quiet), 'done')
})

test('phone and desktop PCM have the same 16 kHz clock and reject out-of-band audio', async () => {
  for (const rate of [16000, 44100, 48000]) {
    const tone = (hz: number) =>
      Float32Array.from({ length: rate / 4 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate))
    const pcm = new Float32Array(await voicePCM([tone(500), tone(500)], rate))
    assert.equal(pcm.length, 8000)
    assert.ok(Math.abs(pcm[200]!) > 0.99)
    if (rate === 16000) continue
    const high = new Float32Array(await voicePCM([tone(11000)], rate))
    assert.ok(high.slice(40, -40).every((sample) => Math.abs(sample) < 0.002))
  }
  await assert.rejects(voicePCM([new Float32Array(30)], 16000))
})
