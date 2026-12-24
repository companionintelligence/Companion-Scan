/**
 * The live feed room (src/rtc/live-room.ts): a phone walking a Place and the editor showing that Place must name the
 * same room, or the editor stays on "Waiting for phone…" with no error. The phone used to stream to the page's
 * `?world=` or `default`, while the editor of a Place waits in `project-<projectId>`. The editor's panel is
 * tests/unit/node/live_feed_panel.test.ts; the browser specs of the live preview are tests/mock-rtc-room.spec.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { RtcBroadcaster } from '../../../src/rtc/broadcaster.ts'
import { editorLiveRoom, walkLiveRoom } from '../../../src/rtc/live-room.ts'
import { worldSlugFrom } from '../../../src/viewer/world-rules.ts'
import { installRtcPage, until } from '../../support/rtc-page.ts'

const PLACE = 'proj-1798042000000'

test('a phone walking a Place streams into the room the editor of that Place waits in', () => {
  const room = walkLiveRoom('?mock=xr8', PLACE)
  assert.equal(room, `project-${PLACE}`)
  // The editor opened on the Place from its rooms list or a link (`?project=`) ...
  assert.equal(room, worldSlugFrom(`?project=${PLACE}`))
  assert.equal(room, editorLiveRoom(`?project=${PLACE}`, `project-${PLACE}`))
  // ... and the Mac app's start page, which names no world and opens on the Place with the newest scan.
  assert.equal(room, editorLiveRoom('', `project-${PLACE}`))
})

test('a page that names a world keeps its room on both sides, and a walk with no Place streams to the default world', () => {
  assert.equal(walkLiveRoom('?world=rtc-rendezvous-test', PLACE), 'rtc-rendezvous-test')
  assert.equal(editorLiveRoom('?world=rtc-rendezvous-test', `project-${PLACE}`), 'rtc-rendezvous-test')
  assert.equal(walkLiveRoom('', null), 'default')
  assert.equal(walkLiveRoom('?project=proj-other', PLACE), `project-${PLACE}`, 'the Place the walk files into, not one an old link named')
  // An editor whose world hasn't loaded waits where its address says.
  assert.equal(editorLiveRoom(`?project=${PLACE}`, null), `project-${PLACE}`)
  assert.equal(editorLiveRoom('', undefined), 'default')
})

/** A canvas the phone streams from: its capture is a stream with no tracks. */
const canvas = { captureStream: () => ({ getTracks: () => [] }) } as unknown as HTMLCanvasElement

test('the phone reads its room when it connects, so a Place chosen after the page loaded is the one it streams to', async () => {
  const page = installRtcPage()
  try {
    let place: string | null = null
    const broadcaster = new RtcBroadcaster(() => walkLiveRoom(location.search, place))
    place = PLACE
    await broadcaster.start(canvas)
    await until(() => page.sockets.length === 1)
    assert.deepEqual(page.sockets, [`wss://scan.example/rtc-signal?role=phone&room=project-${PLACE}`])
    broadcaster.stop()
  } finally {
    page.restore()
  }
})
