import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installedDictation } from '../../../src/agents/scene-dictation.ts'

test('a native microphone only runs on request and late results cannot fill another scene', async t => {
  const calls: string[] = []
  let supported = false
  let resolve!: (value: { text: string }) => void
  const plugin = {
    available: async () => ({ available: supported }),
    listen: () => {
      calls.push('listen')
      return new Promise<{ text: string }>(r => { resolve = r })
    },
    cancel: async () => { calls.push('cancel') },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Capacitor')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Capacitor', original)
    else Reflect.deleteProperty(globalThis, 'Capacitor')
  })
  Object.defineProperty(globalThis, 'Capacitor', { configurable: true, value: { Plugins: { ScanDictation: plugin } } })
  assert.equal(await installedDictation(), null)
  supported = true
  const start = await installedDictation()
  assert.ok(start)
  assert.equal(calls.length, 0)
  const first = new AbortController()
  start(first.signal, text => calls.push(text))
  first.abort()
  resolve({ text: 'stale' })
  await Promise.resolve()
  const second = new AbortController()
  start(second.signal, text => calls.push(text))
  resolve({ text: '  highlight desk  ' })
  await Promise.resolve()
  second.abort()
  assert.deepEqual(calls, ['listen', 'cancel', 'listen', 'highlight desk'])
})
