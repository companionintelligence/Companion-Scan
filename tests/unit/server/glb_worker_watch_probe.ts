/**
 * Run by tests/unit/server/glb_worker.test.ts under `node --watch`, as `npm run server` runs the server. Asks each task of
 * server/glb_worker.ts for its answer and prints them on one line: `GLB_WORKER_ANSWERS <json>`.
 */
import { optimizeScanOnWorker, tagFramesOnWorker } from '../../../server/glb_worker.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'

const answers: Record<string, string> = {}
const reason = (error: unknown) => `rejected: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`
try {
  const chunk = new TextEncoder().encode(JSON.stringify({ scenes: [{ nodes: [0] }], nodes: [{ name: 'Lamp_003', extras: { label: 'lamp' } }] }))
  answers['tagFrames'] = [...(await tagFramesOnWorker(chunk)).keys()].join(',')
} catch (error) {
  answers['tagFrames'] = reason(error)
}
try {
  const result = await optimizeScanOnWorker(await pointCloudGlb([0, 0, 0, 1, 0, 0, 0, 1, 0]), {})
  answers['optimize'] = result.optimized.quantized ? 'quantized' : 'not quantized'
} catch (error) {
  answers['optimize'] = reason(error)
}
console.log(`GLB_WORKER_ANSWERS ${JSON.stringify(answers)}`)
