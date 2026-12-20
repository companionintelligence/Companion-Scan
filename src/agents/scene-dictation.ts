/** The experimental API isn't in lib.dom yet. Don't accept a remote-only implementation. */
interface Recognition {
  lang: string
  processLocally: boolean
  continuous: boolean
  interimResults: boolean
  onresult: (event: SpeechRecognitionEvent) => void
  onerror: (event: SpeechRecognitionErrorEvent) => void
  onend: () => void
  start(): void
  abort(): void
}

interface Engine {
  new(): Recognition
  available(options: { langs: string[]; processLocally: true }): Promise<string>
}

interface LocalDictation {
  available(): Promise<{ available: boolean }>
  listen(): Promise<{ text?: string; enabled?: boolean }>
  cancel(): Promise<void>
}

const failure = 'Dictation didn’t work. Try again or type your question.'

async function nativeDictation(plugin: LocalDictation) {
  try {
    if ((await plugin.available()).available !== true) return null
  } catch { return null }
  return (signal: AbortSignal, finish: (text: string, error?: string) => void) => {
    if (signal.aborted) return
    const cancel = () => { void plugin.cancel().catch(() => {}) }
    signal.addEventListener('abort', cancel, { once: true })
    const done = (text: string, error = failure) => {
      signal.removeEventListener('abort', cancel)
      if (!signal.aborted) finish(text, text ? undefined : error)
    }
    void plugin.listen().then(result => {
      if (result?.enabled) return done('', 'Microphone enabled. Tap the mic again to dictate.')
      done(typeof result?.text === 'string' ? result.text.trim() : '')
    }, () => done(''))
  }
}

/** Probe an installed language only. Never install a pack or switch to network speech. */
export async function installedDictation() {
  const native = (globalThis as { Capacitor?: { Plugins?: { ScanDictation?: LocalDictation } } }).Capacitor?.Plugins?.ScanDictation
  if (native) return nativeDictation(native)
  // Headless Chromium 147 exposes the API but crashes its renderer on available().
  // A device preset can replace the UA string while keeping the headless client hint.
  const hints = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData
  if (navigator.userAgent.includes('HeadlessChrome') || hints?.brands?.some(b => b.brand === 'HeadlessChrome')) return null
  const browser = window as Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine }
  const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  const lang = navigator.language
  try {
    if (!lang || typeof Speech?.available !== 'function' || !('processLocally' in Speech.prototype)) return null
    if (await Speech.available({ langs: [lang], processLocally: true }) !== 'available') return null
  } catch { return null }

  // Called synchronously from a tap. One final phrase per tap, with an upper bound even
  // if the browser's permission prompt stalls or recognition never signals silence.
  return (signal: AbortSignal, finish: (text: string, error?: string) => void) => {
    try {
      const speech = new Speech()
      speech.lang = lang
      speech.continuous = false
      speech.interimResults = false
      speech.processLocally = true
      if (speech.processLocally !== true) return finish('', failure)
      const timeout = window.setTimeout(() => finish('', failure), 30_000)
      signal.addEventListener('abort', () => {
        window.clearTimeout(timeout)
        try { speech.abort() } catch { /* Already stopped. */ }
      }, { once: true })
      speech.onresult = event => {
        if (signal.aborted) return
        const result = event.results[event.resultIndex]
        if (!result?.isFinal) return
        const text = result[0]?.transcript.trim()
        if (text) finish(text)
      }
      speech.onerror = event => {
        if (!signal.aborted) finish('', event.error === 'not-allowed'
          ? 'Allow microphone access to dictate, or type your question.' : failure)
      }
      speech.onend = () => { if (!signal.aborted) finish('', 'No speech detected. Try again or type your question.') }
      speech.start()
    } catch { finish('', failure) }
  }
}
