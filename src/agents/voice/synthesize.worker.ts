// Dedicated to a single reply. Only fixed public model files and integrity-checked
// speech tools can be fetched. Never log the input or relay synthesis errors.
import { PATH_MAP, predict, type VoiceId } from '@diffusionstudio/vits-web'

const voices = [
  'en_US-joe-medium',
  'en_GB-cori-medium',
  'en_GB-alba-medium',
] as const satisfies readonly VoiceId[]
const hub = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/'
const revision = '840e38a7e26d813bd6221b78cfbaefa3585b3f71'
const files = new Set(voices.flatMap((voice) => [PATH_MAP[voice], PATH_MAP[voice] + '.json']))
const piper = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize'
const ort = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/ort-wasm-simd'
const tools = new Map([
  [piper + '.wasm', 'sha384-p7p53pHMdJ/Czq5r8i0cXWVgLA+CeXEeki1NGyNN0BKfNFLIdxeg0R0+5SzNSop3'],
  [piper + '.data', 'sha384-6Xh3BfiH+X7e4My11k66vDp7WUWQmn5Ifmsx4ZB1wg8vA9+lmOUucunqJpNsNUuf'],
  [ort + '.wasm', 'sha384-fRaLGPIzvF2phGW4iOtonTas/h/+gi5pnuRbYIFDHMAY6wl8PjBiOd42lVUpDaNd'],
  [ort + '-threaded.wasm', 'sha384-PDR5UdG3Qo9wR+YKECrs/I6pC48xG7POH47GGaqkOcJseFjrGTzCchicQMzgflnN'],
])
const retrieve = self.fetch.bind(self)
const cached = new Map<string, Response>()
self.fetch = async (request) => {
  const url = request instanceof Request ? request.url : String(request)
  const file = url.slice((hub + 'main/').length)
  const model = url.startsWith(hub + 'main/') && files.has(file)
  const integrity = tools.get(url)
  if (!integrity && !model) throw new Error('Unexpected voice resource')
  const stored = cached.get(url)
  if (stored) return stored.clone()
  const result = await retrieve(model ? hub + revision + '/' + file : url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    integrity,
  })
  if (!result.ok) throw new Error('Voice resource unavailable')
  // WebKit private windows may lack the storage used by Piper. Keep the
  // public files for the rest of this reply to avoid a download per line.
  if (!model || !navigator.storage?.getDirectory) cached.set(url, result.clone())
  return result
}

self.onmessage = async ({ data }) => {
  const { text, voice, id } = data
  try {
    if (!voices.includes(voice) || typeof text !== 'string' || !text.trim() || text.length > 2000)
      throw new Error()
    let last = -1
    const wav = await predict({ text, voiceId: voice }, ({ loaded, total }) => {
      const percent = total > 0 ? Math.floor((loaded * 100) / total) : 0
      if (percent <= last) return
      last = percent
      self.postMessage({ id, progress: { loaded, total } })
    })
    const audio = await wav.arrayBuffer()
    self.postMessage({ id, audio }, { transfer: [audio] })
  } catch {
    self.postMessage({ id, error: 'Could not generate local speech' })
  }
}
