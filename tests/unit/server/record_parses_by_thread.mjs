/**
 * Loaded into a test's server with `--import`, which Node runs on the server's thread and in every worker it starts:
 * writes down the length of every text longer than LONG_PARSE_OVER characters that JSON.parse is given, one line each,
 * `main <length>` for the server's own thread and `worker <length>` for a worker, in parses-by-thread.txt beside the
 * server's scans folder. The parse goes on as before. Used by tests/unit/server/optimize_off_thread.test.ts.
 */
import fs from 'node:fs'
import { join } from 'node:path'
import { isMainThread } from 'node:worker_threads'

const file = join(process.env.SCANS_DIR, '..', 'parses-by-thread.txt')
const over = Number(process.env.LONG_PARSE_OVER)
const thread = isMainThread ? 'main' : 'worker'
const parse = JSON.parse
JSON.parse = function (text, reviver) {
  if (typeof text === 'string' && text.length > over) fs.appendFileSync(file, `${thread} ${text.length}\n`)
  return parse.call(this, text, reviver)
}
