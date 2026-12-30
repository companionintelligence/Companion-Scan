/**
 * Loaded into a test's server with `--import`: writes down the length of every text longer than LONG_PARSE_OVER characters
 * that JSON.parse is given, one line each, in long-parses.txt beside the server's scans folder. The parse goes on as before.
 * The line is written before the parse starts, so a parse that runs before a reply is written down before the reply is sent.
 * Used by tests/unit/server/upload_metadata_bound.test.ts.
 */
import fs from 'node:fs'
import { join } from 'node:path'

const file = join(process.env.SCANS_DIR, '..', 'long-parses.txt')
const over = Number(process.env.LONG_PARSE_OVER)
const parse = JSON.parse
JSON.parse = function (text, reviver) {
  if (typeof text === 'string' && text.length > over) fs.appendFileSync(file, `${text.length}\n`)
  return parse.call(this, text, reviver)
}
