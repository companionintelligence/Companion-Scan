// Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice.
// This module runs only after an explicit download. Runtime JS and WASM come
// from the app build. Only static model requests go to the model repository.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import wasm from 'scan-whisper/ort-wasm-simd-threaded.jsep.wasm?url'
import mjs from 'scan-whisper/ort-wasm-simd-threaded.jsep.mjs?url'

const model = 'onnx-community/whisper-tiny.en'
const revision = '794207fec2761281fe63a23a94b7e9f53a4efbc1'
const runtime = env.backends.onnx.wasm!
runtime.wasmPaths = {
  wasm: new URL(wasm, self.location.href).href,
  mjs: new URL(mjs, self.location.href).href,
}
runtime.proxy = false
runtime.numThreads = 1
env.allowLocalModels = false
let recognizer: AutomaticSpeechRecognitionPipeline | undefined

self.onmessage = async ({ data }: { data: { id: number; samples?: Float32Array } }) => {
  const { id, samples } = data
  try {
    if (!samples) {
      const received = new Map<string, number>()
      let last = -1
      recognizer = await pipeline<'automatic-speech-recognition'>('automatic-speech-recognition', model, {
        device: 'wasm',
        dtype: 'q8',
        revision,
        progress_callback: (event) => {
          if (event.status !== 'progress') return
          received.set(event.file, event.loaded)
          const progress = Math.min(99, Math.round([...received.values()].reduce((a, b) => a + b, 0) / 435350))
          if (progress > last) {
            last = progress
            self.postMessage({ id, progress })
          }
        },
      })
      self.postMessage({ id, text: 'ready' })
      return
    }
    if (!recognizer || !(samples instanceof Float32Array) || !samples.length || samples.length > 16_000 * 16)
      throw new Error()
    const answer = await recognizer(samples, {
      max_new_tokens: 72,
      do_sample: false,
    })
    self.postMessage({
      id,
      text: (Array.isArray(answer) ? answer[0] : answer).text,
    })
  } catch {
    self.postMessage({ id, failed: true })
  } finally {
    samples?.fill(0)
  }
}
