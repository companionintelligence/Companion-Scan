/**
 * How the spec gates find and start their tools, and where they put their traces (spec/lib/gate.mjs), on every
 * platform the gates run on.
 *
 * On Linux and macOS a tool is its link in spec/node_modules/.bin. On Windows that folder holds a POSIX shell script
 * and a .cmd file, and spawnSync without a shell starts neither, so a tool is the script its package names in `bin`,
 * run by this Node. Both are checked against a spec/ folder laid out as `npm run spec:install` leaves it, and the
 * command resolved for this machine is started for real. With spec/node_modules installed, so are the pinned tools.
 *
 * Run: npm run test:spec:gate
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pickFixtures, REPO, run, scratchDir, SPEC, specTool } from '../../../spec/lib/gate.mjs'

/** A bin script that prints the arguments it was given, as one JSON array. */
const ECHO = '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n'

/** A spec/ folder as `npm run spec:install` leaves it, in a temporary directory, removed after `body`. */
function withSpecFolder(body: (spec: string) => void): void {
  const spec = mkdtempSync(join(tmpdir(), 'spec-gate-test-'))
  const write = (path: string, text: string, mode = 0o644) => {
    const file = join(spec, ...path.split('/'))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    chmodSync(file, mode)
  }
  write('package.json', JSON.stringify({ devDependencies: { '@informalsystems/quint': '0.34.0', lemmascript: '0.6.14', '@scope/solo': '1.0.0' } }))
  write('node_modules/@informalsystems/quint/package.json', JSON.stringify({ name: '@informalsystems/quint', bin: { quint: 'dist/src/cli.js' } }))
  write('node_modules/@informalsystems/quint/dist/src/cli.js', ECHO)
  // lemmascript-guard names a script that is not there.
  write('node_modules/lemmascript/package.json', JSON.stringify({ name: 'lemmascript', bin: { lsc: 'tools/dist/lsc.js', 'lemmascript-guard': 'tools/dist/guard.js' } }))
  write('node_modules/lemmascript/tools/dist/lsc.js', ECHO)
  // A bin that is a string is one command, named after the package without its scope.
  write('node_modules/@scope/solo/package.json', JSON.stringify({ name: '@scope/solo', bin: 'bin/solo.js' }))
  write('node_modules/@scope/solo/bin/solo.js', ECHO)
  // A dependency of a dependency: npm links its command into .bin too, but spec/package.json does not pin it.
  write('node_modules/claimcheck/package.json', JSON.stringify({ name: 'claimcheck', bin: { claimcheck: 'cli.js' } }))
  write('node_modules/claimcheck/cli.js', ECHO)
  // .bin: on Linux and macOS links to the bin scripts; on Windows a shell script and a .cmd beside each.
  write('node_modules/.bin/quint', ECHO, 0o755)
  write('node_modules/.bin/quint.cmd', '@ECHO off\r\n')
  write('node_modules/.bin/lsc', ECHO, 0o755)
  write('node_modules/.bin/claimcheck', ECHO, 0o755)
  try {
    body(spec)
  } finally {
    rmSync(spec, { recursive: true, force: true })
  }
}

test('on Linux and macOS a tool is its link in spec/node_modules/.bin, as before', () => {
  withSpecFolder((spec) => {
    for (const platform of ['linux', 'darwin']) {
      assert.deepEqual(specTool('quint', { platform, spec }), [join(spec, 'node_modules', '.bin', 'quint')])
      assert.deepEqual(specTool('lsc', { platform, spec }), [join(spec, 'node_modules', '.bin', 'lsc')])
      assert.equal(specTool('apalache-mc', { platform, spec }), null)
    }
  })
})

test('on Windows a tool is the script its package names in bin, under this Node, and never a .bin shim', () => {
  withSpecFolder((spec) => {
    const modules = join(spec, 'node_modules')
    assert.deepEqual(specTool('quint', { platform: 'win32', spec }), [process.execPath, join(modules, '@informalsystems', 'quint', 'dist', 'src', 'cli.js')])
    assert.deepEqual(specTool('lsc', { platform: 'win32', spec }), [process.execPath, join(modules, 'lemmascript', 'tools', 'dist', 'lsc.js')])
    assert.deepEqual(specTool('solo', { platform: 'win32', spec }), [process.execPath, join(modules, '@scope', 'solo', 'bin', 'solo.js')])
  })
})

test('on Windows a tool is missing unless a package spec/package.json pins has its script', () => {
  withSpecFolder((spec) => {
    assert.equal(specTool('lemmascript-guard', { platform: 'win32', spec }), null, 'named in bin, script missing')
    assert.equal(specTool('claimcheck', { platform: 'win32', spec }), null, 'only a dependency of a dependency has it')
    assert.equal(specTool('apalache-mc', { platform: 'win32', spec }), null, 'no package has it')
  })
  const empty = mkdtempSync(join(tmpdir(), 'spec-gate-test-'))
  try {
    assert.equal(specTool('quint', { platform: 'win32', spec: empty }), null, 'npm run spec:install has not been run')
    assert.equal(specTool('quint', { platform: 'linux', spec: empty }), null, 'npm run spec:install has not been run')
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('the command resolved for this machine starts without a shell and gets its arguments unchanged', () => {
  withSpecFolder((spec) => {
    // A path with a space and braces, as --out-itf takes, and what cmd.exe would expand.
    const args = ['--out-itf', join(tmpdir(), 'a folder', 't_{seq}.itf.json'), '%PATH%']
    for (const name of ['quint', 'lsc']) {
      const r = run(specTool(name, { spec }), args)
      assert.equal(r.error, undefined, `${name}: ${r.error}`)
      assert.equal(r.code, 0, `${name}: ${r.out}`)
      assert.deepEqual(JSON.parse(r.out), args)
    }
  })
})

const installed = existsSync(join(SPEC, 'node_modules'))
test('the pinned quint and lsc start from spec/node_modules', { skip: !installed && 'npm run spec:install has not been run' }, () => {
  const pins = JSON.parse(readFileSync(join(SPEC, 'package.json'), 'utf8')).devDependencies
  const quint = run(specTool('quint'), ['--version'])
  assert.equal(quint.code, 0, quint.error ?? quint.out)
  assert.equal(quint.out.trim(), pins['@informalsystems/quint'])
  const lsc = run(specTool('lsc'), ['version'])
  assert.equal(lsc.code, 0, lsc.error ?? lsc.out)
  assert.equal(lsc.out.trim(), pins.lemmascript)
})

test('.gitattributes keeps spec/lemmascript LF on every checkout, as LemmaScript compares its proofs byte for byte', () => {
  const git = (args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim().split(/\r?\n/)
  const files = git(['ls-files', '--', 'spec/lemmascript'])
  assert.ok(files.includes('spec/lemmascript/proofs/controlSign.dfy.gen'), files.join(', '))
  const lines = git(['check-attr', 'eol', '--', ...files])
  assert.equal(lines.length, files.length)
  for (const line of lines) assert.match(line, /: eol: lf$/, line)
})

test('scratchDir makes a new, empty directory under the OS temporary directory', () => {
  const dirs = [scratchDir('spec-gate-test'), scratchDir('spec-gate-test')]
  try {
    assert.notEqual(dirs[0], dirs[1])
    for (const dir of dirs) {
      assert.equal(dirname(dir), tmpdir())
      assert.match(basename(dir), /^spec-gate-test-/)
      assert.deepEqual(readdirSync(dir), [])
    }
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  }
})

test('pickFixtures takes its prefixes from the traces the run wrote, whatever the path separator', () => {
  const traces = scratchDir('spec-gate-test-traces')
  const fixtures = scratchDir('spec-gate-test-fixtures')
  try {
    const trace = { vars: ['x'], states: [0, 1, 2, 3, 4].map((x) => ({ x })) }
    for (const name of ['t_0.itf.json', 't_1.itf.json']) writeFileSync(join(traces, name), JSON.stringify(trace))
    const tally = join(traces, 'tally.json')
    writeFileSync(tally, JSON.stringify({
      coverage: ['a', 'b'],
      perTrace: [
        { file: join(traces, 't_0.itf.json'), firstSeen: { a: 1 } },
        { file: join(traces, 't_1.itf.json'), firstSeen: { a: 3, b: 2 } },
        // A committed fixture the replay also read is never a source.
        { file: join(fixtures, 'committed.itf.json'), firstSeen: { a: 0, b: 0 } },
      ],
    }))
    assert.deepEqual(pickFixtures(tally, traces, fixtures, '0x1'), { written: 1, uncovered: [] })
    assert.deepEqual(readdirSync(fixtures), ['seed-0x1-01.itf.json'])
    // t_1 reaches both cases by its fourth state.
    assert.equal(JSON.parse(readFileSync(join(fixtures, 'seed-0x1-01.itf.json'), 'utf8')).states.length, 4)
  } finally {
    for (const dir of [traces, fixtures]) rmSync(dir, { recursive: true, force: true })
  }
})
