import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { localReader } from '../../../src/agents/scene-orb.ts'

/** Exercise the speech boundary without a browser service, a microphone or any audible speech. */
function setup(t: TestContext) {
  const lines: SpeechSynthesisUtterance[] = []
  const buttons: HTMLButtonElement[] = []
  const voices = [{ localService: false, lang: 'en-US' }, { localService: true, lang: 'fr' }]
  const orb = { dataset: { state: 'idle' } } as HTMLElement
  let cancellations = 0
  const synth = {
    getVoices: () => voices, speaking: false, pending: false,
    cancel() { cancellations++ },
    speak(line: SpeechSynthesisUtterance) { lines.push(line) },
  }
  class Utterance {
    text: string
    constructor(text: string) { this.text = text }
  }
  const host = { append: (button: HTMLButtonElement) => buttons.push(button) } as unknown as HTMLElement
  const stubs = {
    window: { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance },
    document: { documentElement: { lang: 'en' }, createElement: () => ({ remove() { buttons.pop() } }) },
  }
  for (const [name, value] of Object.entries(stubs)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  return { reader: localReader(orb), lines, voices, buttons, host, synth, orb, cancelled: () => cancellations }
}

test('a remote voice or the disappearance of the local voice never causes a remote fallback', t => {
  const { reader, lines, voices, buttons, host } = setup(t)
  reader.attach(host, 'private scene')
  assert.equal(buttons.length, 0)
  voices.push({ localService: true, lang: 'en-GB' })
  reader.attach(host, 'private scene')
  assert.equal(buttons.length, 1)
  voices.pop()
  buttons[0]!.onclick!.call(buttons[0]!, new Event('click') as PointerEvent)
  assert.equal(lines.length, 0)
  assert.equal(buttons.length, 0)
})

test('speech is opt-in and plain text, only our current utterance drives the orb', t => {
  const { reader, lines, voices, buttons, host, synth, orb, cancelled } = setup(t)
  voices.push({ localService: true, lang: 'en_US' })
  reader.attach(host, '<speak>one</speak>')
  reader.attach(host, 'two')
  assert.equal(lines.length, 0)
  const press = (i: number) => buttons[i]!.onclick!.call(buttons[i]!, new Event('click') as PointerEvent)
  synth.speaking = true
  press(0)
  assert.equal(lines.length, 0)
  assert.equal(cancelled(), 0)
  synth.speaking = false
  press(0)
  assert.equal(orb.dataset.state, 'speaking')
  assert.equal(lines[0]!.voice, voices[2])
  assert.doesNotMatch(lines[0]!.text, /[<>]/)
  press(1)
  assert.equal(cancelled(), 1)
  lines[0]!.onend!.call(lines[0]!, new Event('end') as SpeechSynthesisEvent)
  assert.equal(reader.playing(), true)
  press(1)
  assert.equal(cancelled(), 2)
  assert.equal(orb.dataset.state, 'idle')
  assert.equal(reader.playing(), false)
  reader.stop()
  assert.equal(cancelled(), 2)
})
