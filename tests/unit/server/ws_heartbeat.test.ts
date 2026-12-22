/**
 * The WebSocket keepalive (server/ws_heartbeat.ts): Deno's idleTimeout rule, which `ws` does not have. A socket that
 * answers each ping stays; one that misses one is closed at the next tick; the keepalive stops when told.
 *
 * Run: node --test tests/unit/server/ws_heartbeat.test.ts
 */
import { assertEquals } from './assert.ts'
import { test } from 'node:test'
import { startWsHeartbeat, WS_IDLE_TIMEOUT_MS } from '../../../server/ws_heartbeat.ts'

class FakeSocket {
  pings = 0
  terminated = false
  private pong: (() => void) | null = null
  readonly answers: boolean
  constructor(answers: boolean) {
    this.answers = answers
  }
  ping(): void {
    this.pings += 1
    if (this.answers) queueMicrotask(() => this.pong?.())
  }
  terminate(): void {
    this.terminated = true
  }
  on(_event: 'pong', listener: () => void): void {
    this.pong = listener
  }
}

class FakeServer {
  clients = new Set<FakeSocket>()
  private connected: ((socket: FakeSocket) => void) | null = null
  on(_event: 'connection', listener: (socket: FakeSocket) => void): void {
    this.connected = listener
  }
  connect(socket: FakeSocket): void {
    this.clients.add(socket)
    this.connected?.(socket)
  }
}

test('ws heartbeat: the interval is the 30 s idleTimeout the server ran with under Deno', () => {
  assertEquals(WS_IDLE_TIMEOUT_MS, 30_000)
})

test('ws heartbeat: a socket that answers stays open; one that misses a ping is closed at the next tick', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const server = new FakeServer()
  const alive = new FakeSocket(true)
  const asleep = new FakeSocket(false)
  const stop = startWsHeartbeat(server)
  server.connect(alive)
  server.connect(asleep)
  try {
    // A busy host can deliver fewer intervals than a wall-clock sleep suggests.
    // Advance one interval at a time, giving each queued pong time to arrive.
    for (let tick = 1; tick <= 5; tick++) {
      t.mock.timers.tick(WS_IDLE_TIMEOUT_MS)
      await Promise.resolve()
      assertEquals(alive.pings, tick)
      assertEquals(alive.terminated, false, 'a socket that answers every ping is kept')
      assertEquals(asleep.pings, 1)
      assertEquals(asleep.terminated, tick >= 2, 'close on the first missed reply, never before')
      if (asleep.terminated) server.clients.delete(asleep)
    }
  } finally {
    stop()
  }
})

test('ws heartbeat: a socket that was open before it started is watched from the first tick, not closed', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const server = new FakeServer()
  const stop = startWsHeartbeat(server, 20)
  const late = new FakeSocket(true)
  server.clients.add(late) // no connection event: it was there first
  try {
    t.mock.timers.tick(20)
    assertEquals(late.pings, 1)
    await Promise.resolve()
    t.mock.timers.tick(20)
    assertEquals(late.pings, 2)
    assertEquals(late.terminated, false)
  } finally {
    stop()
  }
})

test('ws heartbeat: stopping it stops the pings', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const server = new FakeServer()
  const socket = new FakeSocket(true)
  server.connect(socket)
  const stop = startWsHeartbeat(server, 10)
  t.mock.timers.tick(10)
  assertEquals(socket.pings, 1)
  await Promise.resolve()
  stop()
  t.mock.timers.tick(40)
  assertEquals(socket.pings, 1, 'no ping after stop')
})
