import { readMesh, type Mesh } from './reconstruction-geometry.ts'
import { importRoom } from './reconstruction-import.ts'
import { prepareReconstruction } from './reconstruction-simplify.ts'

/** Process a single local Build room file away from the render loop. The
 * first ready message prevents detaching the input if this offline browser
 * has no worker chunk. In that case, only permit a small local fallback. */
export async function importRoomAsync(bytes: ArrayBuffer): Promise<Mesh> {
  if (!bytes.byteLength || bytes.byteLength > 96 * 1024 * 1024) throw Error('Choose a room up to 96 MB.')
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    worker = new Worker(new URL('./reconstruction.worker.ts', import.meta.url), { type: 'module' })
    const active = worker
    return await new Promise<Mesh>((resolve, reject) => {
      const fail = () => reject(Error('Room processing did not finish.'))
      timer = setTimeout(fail, 30_000)
      active.onerror = fail
      active.onmessageerror = fail
      active.onmessage = ({ data }) => {
        try {
          if (data === 'ready') active.postMessage(bytes, [bytes])
          else resolve(readMesh(data))
        } catch {
          fail()
        }
      }
    })
  } catch {
    if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024) throw Error('Cannot open this room.')
    await prepareReconstruction()
    return importRoom(bytes)
  } finally {
    clearTimeout(timer)
    worker?.terminate()
  }
}
