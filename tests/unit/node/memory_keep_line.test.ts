/** The line under Share's switch for scans that go to Companion Memory by themselves (src/ui/fp/memory-keep.ts). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryKeepLine, type MemoryKeepState } from '../../../src/ui/fp/memory-keep.ts'

test('with only saves from the middle of a walk in the place, the line says what will go, not that Memory has all 0 scans', () => {
  assert.equal(memoryKeepLine('Home', { on: true, sent: 0, scans: 0 } as MemoryKeepState), 'Each scan of Home goes there by itself.')
})

test('a temporary file failure stays separate from sent scans', () => {
  const keep = { on: true, again: null, sent: 0, incomplete: 1, scans: 1, others: 0 }
  assert.match(memoryKeepLine('Home', { ...keep, retrying: 1 }), /Scan will retry missing files for 1 scan\./)
  assert.doesNotMatch(memoryKeepLine('Home', keep), /retry/)
})
