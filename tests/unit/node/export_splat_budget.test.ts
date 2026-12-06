/**
 * The splat budget of a whole-Place export (server/layers/export_layers.ts `EXPORT_SPLAT_BUDGET`) is the desktop's splat
 * budget (src/viewer/splat-budget.ts `SPLAT_BUDGETS.desktop`). The server keeps its own copy because it cannot import the
 * viewer's module, so this holds the two equal: a change to the desktop's budget changes what an export may hold. So is
 * a splat sent from a device to be its scan's layer (server/layers/device_splat.ts `DEVICE_SPLAT_BUDGET`).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/export_splat_budget.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXPORT_SPLAT_BUDGET } from '../../../server/layers/export_layers.ts'
import { DEVICE_SPLAT_BUDGET } from '../../../server/layers/device_splat.ts'
import { SPLAT_BUDGETS } from '../../../src/viewer/splat-budget.ts'

test('a whole-Place export holds at most what a desktop may download and draw of one splat artifact', () => {
  assert.deepEqual({ ...EXPORT_SPLAT_BUDGET }, { ...SPLAT_BUDGETS.desktop })
})

test('a splat sent from a device is held to the same budget: its layer is one splat artifact an editor draws', () => {
  assert.deepEqual({ ...DEVICE_SPLAT_BUDGET }, { ...SPLAT_BUDGETS.desktop })
})
