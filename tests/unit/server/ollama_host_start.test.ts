/**
 * The server starts with an OLLAMA_HOST that names no address, as it starts with an Ollama that is not there: its log says
 * which setting is wrong in one line, with no stack trace, and the capability report says it on the Ollama row.
 *
 *   node --test tests/unit/server/ollama_host_start.test.ts
 */
import { assert, assertStringIncludes } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { test } from 'node:test'

async function engineFailed(server: RunningServer): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await server.get('/health')).json<{ engineLoadState?: string }>().engineLoadState === 'failed') return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`the engine never failed to load\n${server.log()}`)
}

test('an OLLAMA_HOST that is no address: the server starts, its log names the setting, and so does the report', async () => {
  const server = await startServer({ INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'not a url' })
  try {
    await engineFailed(server)
    const log = server.log()
    assertStringIncludes(log, '[server] Model load failed: OLLAMA_HOST must be a URL or host:port, received "not a url"')
    assert(!/^\s+at /m.test(log), `no stack trace:\n${log}`)
    const report = await server.get('/capabilities?versions=0&format=text')
    assertStringIncludes(report.text, 'fix: OLLAMA_HOST is not a usable address. Set it to host:port or a URL.')
  } finally {
    await server.stop()
  }
})
