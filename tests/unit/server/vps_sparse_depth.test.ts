import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sparseDepthEnabled } from '../../../server/vps/rgbd.ts'

test('registered sparse recovery is automatic and can be explicitly disabled', () => {
  const before = process.env.SCAN_VPS_SPARSE_DEPTH
  try {
    delete process.env.SCAN_VPS_SPARSE_DEPTH
    assert.equal(sparseDepthEnabled(), true)
    process.env.SCAN_VPS_SPARSE_DEPTH = '1'
    assert.equal(sparseDepthEnabled(), true)
    process.env.SCAN_VPS_SPARSE_DEPTH = '0'
    assert.equal(sparseDepthEnabled(), false)
    process.env.SCAN_VPS_SPARSE_DEPTH = 'invalid'
    assert.equal(sparseDepthEnabled(), false)
  } finally {
    if (before === undefined) delete process.env.SCAN_VPS_SPARSE_DEPTH
    else process.env.SCAN_VPS_SPARSE_DEPTH = before
  }
})
