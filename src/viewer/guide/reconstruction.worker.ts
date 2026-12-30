import { importRoom } from './reconstruction-import.ts'
import { prepareReconstruction } from './reconstruction-simplify.ts'

// One transfer per worker. Never echo an arbitrary parser message or file data.
self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    await prepareReconstruction()
    self.postMessage(importRoom(data))
  } catch {
    self.postMessage(null)
  }
}
self.postMessage('ready')
