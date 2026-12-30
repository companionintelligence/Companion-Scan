// This module is loaded only after an explicit web model opt-in. The native
// applications have installed speech only and do not import either worker.
export const recognition = () => new Worker(new URL('./recognize.worker.ts', import.meta.url), { type: 'module' })
export const synthesis = () => new Worker(new URL('./synthesize.worker.ts', import.meta.url), { type: 'module' })
export { capturePhrase } from './capture.ts'
