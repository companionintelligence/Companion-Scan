/** The line under Share's switch for scans that go to Companion Memory by themselves (src/ui/fp/memory-keep.ts). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryKeepLine, type MemoryKeepState } from '../../../src/ui/fp/memory-keep.ts'

test('with only saves from the middle of a walk in the place, the line says what will go, not that Memory has all 0 scans', () => {
  assert.equal(memoryKeepLine('Home', { on: true, sent: 0, scans: 0 } as MemoryKeepState), 'Each scan of Home goes there by itself.')
})
