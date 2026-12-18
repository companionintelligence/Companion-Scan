/**
 * GET /health names the server's version, from its package.json. The phone shows it under Settings > Your server >
 * Details (docs/factory/29-footprint-redesign/0005).
 */
import { assertEquals } from './assert.ts'
import { startServer } from './server_core_harness.ts'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('GET /health names the version in package.json', async () => {
  const expected = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version
  const server = await startServer()
  try {
    const health = (await server.get('/health')).json<{ version?: unknown }>()
    assertEquals(health.version, expected)
    assertEquals('captureProtocol' in health && health.captureProtocol,
      { syncPointReceipt: 1, questRoom: 'companion-scan-room-v1', captureRooms: 1, receipt: 1, discovery: '/api/scan/v1' })
  } finally {
    await server.stop()
  }
})
