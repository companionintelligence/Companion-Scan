#!/usr/bin/env node
/**
 * Runs Python 3 for the npm scripts, whichever name it has here: `python3` on macOS and Linux, mostly `python` on Windows.
 *
 *   node scripts/python.mjs -I -B -m unittest discover -s tests/unit/python -p test_torch_device.py
 */
import { findPython, pythonNames, runInPlace } from './lib/programs.mjs'

const python = findPython()
if (python) {
  runInPlace(python[0], [...python.slice(1), ...process.argv.slice(2)])
} else {
  console.error(`[python] This needs Python 3, and none was found (tried: ${pythonNames().map((name) => name.join(' ')).join(', ')}). ` +
    'Install Python 3.12, or activate the virtual environment that has it.')
  process.exitCode = 1
}
