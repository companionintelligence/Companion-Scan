#!/usr/bin/env node
/**
 * `node --test` for the npm scripts that find their tests by pattern. It fails when a pattern matches no file, and when a
 * file has not ended within --test-timeout.
 *
 *   node scripts/run-tests.mjs --test-concurrency=1 "tests/unit/server/*.test.ts"
 *
 * `node --test` itself says "tests 0" then and exits with 0, so a suite that never ran looks like one that passed. That
 * is what `npm run test:server` did on Windows, where its single quotes became part of the pattern.
 *
 * What starts with a dash goes to Node, in front of the patterns, where `node --test` reads its options. Node expands the
 * patterns on every system, so they stand in double quotes in package.json.
 */
import { globSync, statSync } from 'node:fs'
import { runInPlace } from './lib/programs.mjs'

const args = process.argv.slice(2)
const options = args.filter((arg) => arg.startsWith('-'))
const patterns = args.filter((arg) => !arg.startsWith('-'))
// A folder does not count: `node --test` runs nothing for one, and exits with 0.
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile()
const empty = patterns.filter((pattern) => !globSync(pattern).some(isFile))

if (patterns.length === 0 || empty.length > 0) {
  console.error(`[run-tests] No tests were run. ${empty.length > 0 ? `No file matches: ${empty.join(' ')}` : 'Name the test files.'}`)
  process.exitCode = 1
} else {
  // Set inside another test run. `node --test` runs nothing there either, and exits with 0.
  delete process.env.NODE_TEST_CONTEXT
  const fileLimit = new URL('./lib/test-file-limit.mjs', import.meta.url).href
  runInPlace(process.execPath, ['--import', fileLimit, ...options, '--test', ...patterns])
}
