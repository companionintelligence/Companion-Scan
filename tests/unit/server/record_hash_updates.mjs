/**
 * Preloaded only by scan_upload_stream.test.ts's server. Notes the size of every hash update over HASH_UPDATE_OVER
 * bytes in `hash-updates.txt` beside the scans folder: one update holds the server's one thread until it is done.
 */
import { Hash } from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'

const over = Number(process.env.HASH_UPDATE_OVER)
const record = join(process.env.SCANS_DIR, '..', 'hash-updates.txt')
const update = Hash.prototype.update
Hash.prototype.update = function (data, encoding) {
  const bytes = typeof data === 'string' ? Buffer.byteLength(data, encoding) : data.byteLength
  if (bytes > over) fs.appendFileSync(record, `${bytes}\n`)
  return update.call(this, data, encoding)
}
