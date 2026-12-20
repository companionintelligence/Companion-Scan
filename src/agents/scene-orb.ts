/**
 * Companion Avatar's orb:green in a small overlay. Same palette and conversation cues as
 * packages/core/src/components/scene/avatar/orb. Static filaments and CSS transforms spare the
 * camera and editor a second WebGL context, full-screen effects and a second JS frame loop.
 */
export function makeOrb(): HTMLSpanElement {
  const orb = document.createElement('span')
  orb.setAttribute('aria-hidden', 'true')
  orb.className = 'sc-orb'
  orb.dataset.state = 'idle'
  const arcs = Array.from({ length: 6 }, (_, i) =>
    `<g transform="rotate(${i * 60} 48 48)">
      <path d="M48 48 Q41 45 50 28 T48 48 M48 48 Q63 37 56 27 M48 48 Q62 52 68 35" />
      <circle cx="56" cy="27" r="1"/><circle cx="50" cy="18" r="1.1"/><circle cx="70" cy="19" r=".8"/>
      <circle cx="65" cy="26" r=".75"/><circle cx="47" cy="8" r=".85"/>
    </g>`).join('')
  orb.innerHTML = `<svg viewBox="0 0 96 96" focusable="false" fill="none" stroke="currentColor" stroke-width=".95">${arcs}</svg>`
  return orb
}

/** Reading aloud requires a user gesture and a device voice. Dictation is a separate opt-in. */
export function localReader(orb: HTMLElement) {
  const synth = window.speechSynthesis
  let active: { line: SpeechSynthesisUtterance; button?: HTMLButtonElement } | null = null
  function finish() {
    if (!active) return
    if (active.button) active.button.textContent = 'Read aloud'
    active = null
    orb.dataset.state = 'idle'
  }
  function stop() {
    if (!active) return
    finish()
    synth.cancel()
  }
  function localVoice() {
    if (!synth || !window.SpeechSynthesisUtterance) return
    const lang = (document.documentElement.lang || navigator.language).split('-')[0]
    return synth.getVoices().find(v => v.localService && v.lang.split(/[-_]/)[0] === lang)
  }
  function read(text: string, button?: HTMLButtonElement) {
    const same = active && active.button === button
    stop()
    const voice = localVoice()
    if (!voice) { button?.remove(); return }
    if (same || synth.pending || synth.speaking) return
    // Never pass SSML through from model output.
    const line = new window.SpeechSynthesisUtterance(text.replace(/[<>]/g, ' '))
    line.voice = voice
    line.lang = voice.lang
    line.onend = line.onerror = () => { if (active?.line === line) finish() }
    active = { line, button }
    if (button) button.textContent = 'Stop reading'
    orb.dataset.state = 'speaking'
    try { synth.speak(line) } catch { finish() }
  }
  function attach(host: HTMLElement, text: string) {
    if (!localVoice()) return
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Read aloud'
    button.title = 'Read aloud on this device'
    button.onclick = () => read(text, button)
    host.append(button)
  }
  return { attach, read, available: () => !!localVoice(), stop, playing: () => !!active }
}
