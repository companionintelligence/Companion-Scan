/**
 * What a shell or a container build reads is checked out with LF on every system (.gitattributes). Git for Windows converts
 * text files to CRLF by default, and a Linux shell takes the carriage return for part of the command, so in such a checkout
 * the scripts failed in WSL and in a container, the container's entrypoint among them.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/shell_line_endings.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const git = (args: string[]): string[] => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 }).split(/\r?\n/).filter(Boolean)

/** A script with no extension is known by its first line. The others with one are read by Node or Python, which take either ending. */
function readByAShell(file: string): boolean {
  const name = basename(file)
  if (name.endsWith('.sh') || name.startsWith('Dockerfile')) return true
  return extname(name) === '' && readFileSync(`${REPO}/${file}`).subarray(0, 2).toString() === '#!'
}

test('every shell script and Dockerfile is checked out with LF, whatever the checkout converts', () => {
  const files = git(['-c', 'core.quotePath=false', 'ls-files']).filter(readByAShell)
  for (const known of ['scripts/docker-entrypoint.sh', '.githooks/pre-push', 'mobile/android/gradlew', 'Dockerfile']) assert.ok(files.includes(known), known)
  assert.deepEqual(git(['check-attr', 'eol', '--', ...files]).filter((line) => !line.endsWith(': eol: lf')), [])
})
