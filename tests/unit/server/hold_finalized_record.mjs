/**
 * Loaded into a test's server with `--import`: holds back the write of a finalized session's record for two seconds. By then
 * the capture is registered as a scan and its record does not say so, which is when the withdrawal that gives up on a
 * finalize in flight reaches the server (KeyframeUploader.withdraw). Without this the two meet in a few milliseconds, or not.
 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const writeFile = fs.promises.writeFile
fs.promises.writeFile = async (path, data, options) => {
  if (String(path).endsWith('session.json') && String(data).includes('"finalizedAt"')) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  return await writeFile(path, data, options)
}
syncBuiltinESMExports()
