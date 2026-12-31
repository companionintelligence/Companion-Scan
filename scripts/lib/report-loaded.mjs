/**
 * Preloaded by scripts/node-watch.mjs: tells it each file of this repository that the program and its workers load, and
 * each that is not there when it is imported, so that making it starts the program again.
 */
import { registerHooks } from 'node:module'
import { isMainThread, receiveMessageOnPort } from 'node:worker_threads'

/** A worker has no channel to node-watch.mjs, so what it loads goes through the main thread. */
const workers = new BroadcastChannel('node-watch')
// Not once node-watch.mjs has gone.
const send = (url) => { if (process.connected) process.send({ loaded: url }) }
if (isMainThread) {
  workers.onmessage = ({ data }) => send(data)
  // What a worker sent just before its error ended the program is still waiting here.
  process.on('exit', () => { for (let left; (left = receiveMessageOnPort(workers));) send(left.message) })
}
workers.unref() // it keeps neither the program nor a worker running

function report(url) {
  if (!url?.startsWith('file:') || url.includes('/node_modules/')) return
  if (isMainThread) send(url)
  else workers.postMessage(url)
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND') report(error.url)
      throw error
    }
  },
  load(url, context, nextLoad) {
    report(url)
    return nextLoad(url, context)
  },
})
