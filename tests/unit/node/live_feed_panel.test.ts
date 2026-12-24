/**
 * The editor's Live view panel (src/viewer/livefeed.ts). Watch a scan live opens the panel and connects it without a
 * press of its Connect button, which used to keep saying Connect: its first press disconnected the panel. And the room
 * it waits in follows the Place the editor shows, never the room of a live connection (tests/unit/node/live_room.test.ts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveFeed } from '../../../src/viewer/livefeed.ts'
import { installRtcPage, until } from '../../support/rtc-page.ts'

test('a panel connected without its button says Disconnect, and Connect again once disconnected', async () => {
  const page = installRtcPage()
  try {
    const feed = new LiveFeed('project-proj-1798042000000')
    // What Watch a scan live does.
    feed.connect()
    assert.equal(page.connectButton.textContent, 'Disconnect')
    feed.disconnect()
    assert.equal(page.connectButton.textContent, 'Connect')
    // Disconnected before its signal URL was ready, so it opened nothing.
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(page.sockets, [])
  } finally {
    page.restore()
  }
})

test('the panel waits in the room it is given until it connects, and a live connection keeps its room', async () => {
  const page = installRtcPage()
  try {
    const feed = new LiveFeed('default')
    // The editor switched to a Place before the panel was opened.
    feed.setRoom('project-proj-1798042000000')
    feed.connect()
    await until(() => page.sockets.length === 1)
    assert.deepEqual(page.sockets, ['wss://scan.example/rtc-signal?role=viewer&room=project-proj-1798042000000'])
    feed.setRoom('another-room')
    feed.disconnect()
    feed.connect()
    await until(() => page.sockets.length === 2)
    assert.equal(page.sockets[1], 'wss://scan.example/rtc-signal?role=viewer&room=project-proj-1798042000000')
    feed.disconnect()
  } finally {
    page.restore()
  }
})
