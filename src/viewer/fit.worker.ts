import { evaluateFit } from '../shared/surface-fit.ts'

// A change in tolerance, selection or Place terminates this worker. No scan leaves the browser.
self.onmessage = ({ data }: MessageEvent<Parameters<typeof evaluateFit>[0]>) => {
  try { self.postMessage(evaluateFit(data)) }
  catch { self.postMessage(null) }
}
