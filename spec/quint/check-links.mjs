#!/usr/bin/env node
// The spec gate for Place links, their staleness and the answers through them (registry entry place-link-staleness):
// npm run spec:links.
//
//   node spec/quint/check-links.mjs          the fast gate
//   node spec/quint/check-links.mjs --deep   and bounded Apalache verification (needs Java 21)
//
// SPEC_SEED overrides the seed, and QUINT_SERVER_PORT the Apalache port (8846). Every step requires its exit code and
// its result line. Each planted bug must fail on the one property it breaks. The --mbt traces are written for the
// replays of tickets 0007 and 0008 (docs/factory/22-place-network/); until they land, the gate counts the traces.

import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { commit, declared, Gate, quintHome, QUINT_VERSION, REPO, scratchDir, specTool } from '../lib/gate.mjs'

const MODEL = 'spec/quint/placeLinks.qnt'
const TESTS = 'spec/quint/placeLinksTest.qnt'
const SEED = process.env.SPEC_SEED ?? '0x5ca1ab1e'
const PORT = process.env.QUINT_SERVER_PORT ?? '8846'
const RUN = { samples: 10000, steps: 40 }
const WITNESS = { samples: 100000, steps: 40 }
const TRACES = 300

/**
 * The model: its main module, the module its definitions live in, and its planted bugs, each run with --invariants
 * set to the one property it breaks. `depth` is the Apalache bound for --deep, measured on the first green --deep run
 * and written here, as check-world.mjs records its depths. None is recorded yet: the PC this gate was written on has
 * no Apalache in QUINT_HOME, so --deep stops until someone measures one (`quint verify --main placeLinks
 * spec/quint/placeLinks.qnt --max-steps <n>`, raising n while a run ends in minutes) and writes it here.
 */
const LINKS = {
  main: 'placeLinks',
  module: 'placeLinkModel',
  steps: 40,
  depth: null,
  bugs: [
    { main: 'placeLinksWithoutGenerationCheck', invariant: 'noAnswerThroughASupersededGeneration' },
    { main: 'placeLinksWithoutVersionCheck', invariant: 'aLinkWriteNeedsTheVersionItRead' },
    { main: 'placeLinksAppliedByTheJob', invariant: 'onlyPersonAcceptedLinksAreUsed' },
    { main: 'placeLinksStaleCache', invariant: 'noAnswerThroughASupersededGeneration' },
  ],
}

/** The test module. relinkAfterANewGenerationTest in it is the progress test: staleness is never a dead end. */
const TEST_MODULE = 'placeLinksTest'

const args = new Set(process.argv.slice(2))
for (const arg of args) if (!['--deep'].includes(arg)) {
  console.error(`unknown option ${arg}`)
  process.exit(2)
}
const deep = args.has('--deep')
const gate = new Gate('spec:links')

const quint = specTool('quint')
const home = quintHome({ needApalache: deep })
if (!gate.check('the pinned quint is installed (npm run spec:install)', quint !== null, 'spec/node_modules/.bin/quint is missing')) gate.finish()
if (!gate.check('QUINT_HOME holds the checked evaluator' + (deep ? ' and Apalache' : ''), !home.error, home.error)) gate.finish()
gate.step(`quint --version is ${QUINT_VERSION}`, quint, ['--version'], { code: 0, lines: [new RegExp(`^${QUINT_VERSION.replaceAll('.', '\\.')}\\s*$`, 'm')] })

gate.step('typecheck the model', quint, ['typecheck', MODEL], { code: 0, absent: [/error/i] })
gate.step('typecheck the tests', quint, ['typecheck', TESTS], { code: 0, absent: [/error/i] })

const names = declared(join(REPO, TESTS), 'run', TEST_MODULE)
gate.check(`${TEST_MODULE} declares tests`, names.length > 0)
gate.step(`quint test ${TEST_MODULE}: ${names.length} tests`, quint, [
  'test', '--main', TEST_MODULE, TESTS, '--seed', SEED, '--max-samples', '500', '--verbosity', '2',
], {
  code: 0, lines: [new RegExp(`\\b${names.length} passing\\b`), ...names.map((name) => new RegExp(`ok ${name} passed`))], absent: [/failing/, /\bfailed\b/],
})

const m = LINKS
const invariants = declared(join(REPO, MODEL), 'invariant', m.module)
const observations = declared(join(REPO, MODEL), 'observation', m.module)
gate.check(`${m.main}: declares invariants (${invariants.length}) and witnesses (${observations.length})`, invariants.length > 0 && observations.length > 0)

const checked = gate.step(`${m.main}: quint run, every invariant, ${RUN.samples} traces of ${RUN.steps} steps`, quint, [
  'run', '--main', m.main, MODEL, '--seed', SEED, '--max-samples', String(RUN.samples), '--max-steps', String(RUN.steps), '--verbosity', '2',
], { code: 0, lines: [/No violation found/, /Checked invariants: /], absent: [/\[violation\]/] })
if (checked.ok) {
  const line = checked.out.split('\n').find((l) => l.startsWith('Checked invariants: ')) ?? ''
  const listed = new Set(line.slice('Checked invariants: '.length).split(',').map((name) => name.trim()))
  const missing = invariants.filter((name) => !listed.has(name))
  gate.check(`${m.main}: the run checked every declared invariant`, missing.length === 0, `not checked: ${missing.join(', ')}`)
}

for (const name of observations) {
  gate.step(`${m.main}: witness ${name}`, quint, [
    'run', '--main', m.main, MODEL, '--observation', name, '--seed', SEED, '--max-samples', String(WITNESS.samples), '--max-steps', String(WITNESS.steps), '--verbosity', '1',
  ], { code: 0, lines: [new RegExp(`\\[observed\\] Observed ${name}\\b`)] })
}

for (const bug of m.bugs) {
  gate.step(`${m.main}: the planted bug ${bug.main} is caught by ${bug.invariant}`, quint, [
    'run', '--main', bug.main, MODEL, '--invariants', bug.invariant,
    '--seed', SEED, '--max-samples', String(RUN.samples), '--max-steps', String(RUN.steps), '--verbosity', '1',
  ], { code: 1, lines: [/\[violation\]/, new RegExp(`❌ ${bug.invariant}\\b`)] })
}

// Seeded traces of the model, for the replays 0007 and 0008 add (tests/unit/server/place_links_trace.test.ts and
// tests/unit/server/place_network_trace.test.ts). Until then the gate requires that they are written, and counts them.
const traces = scratchDir(`${m.main}-itf`)
const mbt = gate.step(`${m.main}: quint run --mbt, ${TRACES} traces of ${m.steps} steps`, quint, [
  'run', '--main', m.main, MODEL, '--mbt', '--seed', SEED, '--max-samples', String(TRACES), '--n-traces', String(TRACES), '--max-steps', String(m.steps),
  '--out-itf', join(traces, 't_{seq}.itf.json'), '--verbosity', '1',
], { code: 0, lines: [/No violation found/] })
if (mbt.ok) {
  const written = readdirSync(traces).filter((name) => name.endsWith('.itf.json')).length
  gate.check(`${m.main}: ${TRACES} traces written`, written === TRACES, `${written} written`)
}
rmSync(traces, { recursive: true, force: true })

if (deep && gate.check(`${m.main}: an Apalache depth is recorded in this gate`, m.depth !== null, 'none measured yet: see LINKS.depth')) {
  // Apalache writes _apalache-out/ into its working directory, so it runs in a scratch one.
  const cwd = scratchDir('links-apalache')
  gate.step(`${m.main}: quint verify (Apalache), every invariant to depth ${m.depth}, port ${PORT}`, quint, [
    'verify', '--main', m.main, join(REPO, MODEL), '--max-steps', String(m.depth), `--server-endpoint=localhost:${PORT}`, '--verbosity', '1',
  ], { code: 0, lines: [/\[ok\] No violation found/] }, { cwd, timeoutMs: 900_000 })
  rmSync(cwd, { recursive: true, force: true })
}

gate.finish([
  `verification: place-link-staleness at ${commit()}; quint ${QUINT_VERSION}, rust backend, seed ${SEED}; `
    + `run ${RUN.samples} x ${RUN.steps} steps; witnesses up to ${WITNESS.samples} x ${WITNESS.steps}; `
    + `${TRACES} --mbt traces of ${m.steps} steps written, not yet replayed${deep ? `; Apalache depth ${m.depth}` : ''}`,
])
