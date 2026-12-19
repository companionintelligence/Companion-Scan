import * as ort from 'onnxruntime-web/webgpu'
import { samMask, samPixels, samShape, SLIM_FILES, SLIM_ROOT, validGraph } from './slimsam.ts'

ort.env.wasm.wasmPaths = new URL('/ort/', self.location.origin).href
ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false

async function graph(name: keyof typeof SLIM_FILES) {
  const r = await fetch(SLIM_ROOT + name + '.onnx', { mode: 'same-origin', redirect: 'error' })
  if (!r.ok) throw new Error('Missing SlimSAM model')
  const bytes = await r.arrayBuffer()
  if (!await validGraph(name, bytes)) throw new Error('Invalid SlimSAM model')
  return new Uint8Array(bytes)
}

// Keep the image embeddings for a single verified frame. Closing the preview terminates this worker.
async function prepare(image: ImageData, useGpu: boolean) {
  const { width, height } = samShape(image.width, image.height)
  const source = new OffscreenCanvas(image.width, image.height)
  source.getContext('2d')!.putImageData(image, 0, 0)
  const ctx = new OffscreenCanvas(width, height).getContext('2d')!
  ctx.drawImage(source, 0, 0, width, height)
  const pixels = samPixels(ctx.getImageData(0, 0, width, height).data, width, height)
  const options = { executionProviders: useGpu ? ['webgpu', 'wasm'] : ['wasm'] }
  const encoder = await ort.InferenceSession.create(await graph('vision_encoder'), options)
  const embeddings = await encoder.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, 1024, 1024]) })
  await encoder.release()
  const decoder = await ort.InferenceSession.create(await graph('prompt_encoder_mask_decoder'), options)
  return async (x: number, y: number) => {
    const output = await decoder.run({
      ...embeddings,
      input_points: new ort.Tensor('float32', Float32Array.of(x * width, y * height, 0, 0), [1, 1, 2, 2]),
      input_labels: new ort.Tensor('int64', BigInt64Array.of(1n, -1n), [1, 1, 2]),
    })
    return samMask(output.pred_masks.data as Float32Array, output.iou_scores.data as Float32Array, image.width, image.height)
  }
}

let decode: Awaited<ReturnType<typeof prepare>> | undefined
self.onmessage = async ({ data }: MessageEvent<{ image?: ImageData; x: number; y: number; gpu: boolean }>) => {
  try {
    if (data.image) decode = await prepare(data.image, data.gpu)
    if (!decode) throw new Error('Frame required')
    const mask = await decode(data.x, data.y)
    self.postMessage({ mask }, { transfer: [mask.buffer] })
  } catch {
    self.postMessage({ failed: true })
  }
}
