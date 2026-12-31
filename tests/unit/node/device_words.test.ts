/** The words and the clock that depend on what the app runs on (src/ui/fp/device-word.ts, src/ui/system-bar.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deviceWord, namingDevice } from '../../../src/ui/fp/device-word.ts'
import { barStyleOver } from '../../../src/ui/system-bar.ts'

const on = (userAgent: string, maxTouchPoints = 0) => ({ defaultView: { navigator: { userAgent, maxTouchPoints } } }) as unknown as Document

test('an iPad is named, also where it says it is a Mac, and a phone and a computer read as written', () => {
  assert.equal(deviceWord(on('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148', 5)), 'iPad')
  assert.equal(deviceWord(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)), 'iPad')
  assert.equal(deviceWord(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)), 'phone')
  assert.equal(deviceWord(on('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', 5)), 'phone')
  assert.equal(deviceWord(on('Mozilla/5.0 (Linux; Android 16; SM-X910) Safari/537.36', 5)), 'tablet')
  assert.equal(deviceWord(on('Mozilla/5.0 (Linux; Android 16; Pixel 9) Mobile Safari/537.36', 5)), 'phone')
})

test('only words about the device in hand change', () => {
  assert.equal(namingDevice('Hold your phone up', 'iPad'), 'Hold your iPad up')
  assert.equal(namingDevice("This phone can't scan as you walk", 'tablet'), "This tablet can't scan as you walk")
  assert.equal(namingDevice('Match phone', 'iPad'), 'Match iPad')
  assert.equal(namingDevice('Scan into Home from another phone', 'iPad'), 'Scan into Home from another phone')
  assert.equal(namingDevice('Hold your phone up', 'phone'), 'Hold your phone up')
})

test('the clock is dark over a light page and white over a dark one', () => {
  assert.equal(barStyleOver('rgb(244, 250, 248)'), 'LIGHT')
  assert.equal(barStyleOver('rgb(4, 22, 32)'), 'DARK')
  assert.equal(barStyleOver('rgba(0, 0, 0, 0)'), null, 'see-through says nothing')
  assert.equal(barStyleOver('rgba(4, 22, 32, 0.9)'), 'DARK')
  assert.equal(barStyleOver('color(srgb 1 1 1)'), null)
})
