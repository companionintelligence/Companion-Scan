#!/usr/bin/env node
// Model-only gate for the planned tracking-epoch upload rule. This does not
// establish conformance with the capture, upload, or server implementation.

import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commit, Gate, quintHome, QUINT_VERSION, REPO, specTool } from '../lib/gate.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const filename = process.argv[2]
const steps = Number(process.argv[3] ?? 8)
const port = process.env.QUINT_SERVER_PORT ?? '8846'

if (!filename || !Number.isInteger(steps) || steps < 1) {
  console.error('usage: node spec/quint/check.mjs <model.qnt> [max-steps]')
  process.exit(2)
}

const model = resolve(dir, filename)
const pathFromGate = relative(dir, model)
if (pathFromGate.startsWith(`..${sep}`) || pathFromGate === '..') {
  console.error('model must be inside spec/quint')
  process.exit(2)
}

const quint = specTool('quint')
const home = quintHome({ needApalache: true })
const gate = new Gate('tracking-epoch-upload (model only)')

if (!gate.check('pinned Quint is installed (npm run spec:install)', quint !== null,
  'spec/node_modules/.bin/quint is missing')) gate.finish()
if (!gate.check('QUINT_HOME holds the checked evaluator and Apalache', !home.error, home.error)) gate.finish()

gate.step(`quint --version is ${QUINT_VERSION}`, quint, ['--version'], {
  code: 0,
  lines: [new RegExp(`^${QUINT_VERSION.replaceAll('.', '\\.')}\\s*$`, 'm')],
})

gate.step('typecheck the model', quint, ['typecheck', model], {
  code: 0,
  absent: [/error/i],
})

gate.step(`simulate the model and check its invariants to ${steps} steps`, quint, [
  'run', '--main', 'trackingEpoch', '--max-samples', '1000', '--max-steps', String(steps), '--seed', '1', model,
], {
  code: 0,
  lines: [/No violation found/, /Checked invariants: .*acceptedMatchesEpoch/, /onlyStaleUploadsAreDropped/],
  absent: [/\[violation\]/],
})

gate.step(`verify all invariants with Apalache to ${steps} steps`, quint, [
  'verify', '--main', 'trackingEpoch', '--max-steps', String(steps), `--server-endpoint=localhost:${port}`, '--verbosity', '1', model,
], {
  code: 0,
  lines: [/\[ok\] No violation found/],
  absent: [/\[violation\]/],
}, { timeoutMs: 180_000 })

gate.step('the stale-ack mutant violates acceptedMatchesEpoch', quint, [
  'run', '--main', 'trackingEpochWithoutAckCheck', '--invariants', 'acceptedMatchesEpoch',
  '--max-samples', '1000', '--max-steps', String(steps), '--seed', '1', model,
], {
  code: 1,
  lines: [/\[violation\]/, /❌ acceptedMatchesEpoch/],
})

gate.step('the current-upload-drop mutant violates onlyStaleUploadsAreDropped', quint, [
  'run', '--main', 'trackingEpochDroppingCurrentUpload', '--invariants', 'onlyStaleUploadsAreDropped',
  '--max-samples', '1000', '--max-steps', String(steps), '--seed', '1', model,
], {
  code: 1,
  lines: [/\[violation\]/, /❌ onlyStaleUploadsAreDropped/],
})

gate.finish([
  `verification: model-only, no implementation conformance evidence; ${commit()}; `
    + `quint ${QUINT_VERSION}, seed 1, bound ${steps}`,
])
