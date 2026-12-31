/**
 * Git for Windows writes text files with CRLF on checkout by default (core.autocrlf=true). Tests, the release check
 * (scripts/release/rehearse.mjs) and the builds read files as the repository stores them, so .gitattributes has a rule for
 * every file and leaves none to that setting.
 *
 * Run: npm run test:node
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const GIT_CHECKOUT = spawnSync('git', ['-C', ROOT, 'rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0

test('no file in the repository is left for a checkout to convert', { skip: !GIT_CHECKOUT && 'not a git checkout' }, () => {
  const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: ROOT, input, encoding: 'utf8', maxBuffer: 1 << 26 })
  // Three fields for each file and attribute: the path, the attribute and its value.
  const fields = git(['check-attr', '-z', '--stdin', 'text', 'eol'], git(['ls-files', '-z'])).split('\0')
  const rules = new Map<string, Record<string, string>>()
  for (let at = 0; at + 3 <= fields.length; at += 3) {
    const [path, attribute, value] = fields.slice(at, at + 3) as [string, string, string]
    rules.set(path, { ...rules.get(path), [attribute]: value })
  }
  assert.ok(rules.size > 1000, `${rules.size} files`)
  const converted = [...rules].filter(([, { text, eol }]) => text !== 'unset' && eol !== 'lf').map(([path]) => path)
  assert.equal(converted.length, 0, `${converted.length} files, among them ${converted.slice(0, 5).join(', ')}`)
})
