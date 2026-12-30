#!/usr/bin/env node
/**
 * logs-watch.mjs — stream remote client logs from the dev server.
 *
 * Connects to the server's /events WebSocket (via the Vite proxy) and
 * pretty-prints { type: 'client-log' } messages as they arrive from
 * phones that loaded the app with ?debug=remote.
 *
 * Usage:
 *   node scripts/logs-watch.mjs [wss://host:5173/events]
 *   VITE_URL=https://host:5173 node scripts/logs-watch.mjs
 *
 * If the WebSocket fails, falls back to tailing scans/client-logs.jsonl.
 *
 * The level and message are the phone's own text, so their control characters are printed as escapes. One entry is
 * one line that cannot move the cursor or recolour this terminal.
 */

import fs from 'node:fs'
import { WebSocket } from 'ws'
import { escapeControlChars } from '../server/wp-a-log.ts'

const VITE_PORT = process.env.VITE_PORT ?? 5173
const raw = process.argv[2] ?? process.env.VITE_URL ?? `wss://localhost:${VITE_PORT}/events`
const WS_URL = raw.replace(/^http/, 'ws').replace(/\/$/, '') + (raw.includes('/events') ? '' : '/events')
const JSONL_PATH = 'scans/client-logs.jsonl'
const COLORS = { warn: '\x1b[33m', error: '\x1b[31m', reset: '\x1b[0m' }

/**
 * The time of day an entry is printed under. A phone may send any finite number as its `ts`. One past what a Date holds
 * (1e20) makes toISOString throw, which would end this script, so such an entry gets the time it arrived.
 */
function timeOf(e) {
  const sent = new Date(e.ts ?? e.at ?? Date.now())
  return (Number.isNaN(sent.getTime()) ? new Date() : sent).toISOString().slice(11, 19)
}

function printEntry(e) {
  const time = timeOf(e)
  // Own keys only: a level such as `constructor` is the phone's text, not a colour.
  const color = Object.hasOwn(COLORS, e.level) ? COLORS[e.level] : ''
  const text = [e.ip ?? '?', e.level ?? 'log', e.msg ?? ''].map(escapeControlChars).join(' ')
  process.stdout.write(`${color}[${time}] ${text}${COLORS.reset}\n`)
}

let fellBack = false
function tailJsonl() {
  if (fellBack) return
  fellBack = true
  if (!fs.existsSync(JSONL_PATH)) {
    console.error(`WebSocket unavailable and no ${JSONL_PATH} to tail — exiting`)
    process.exit(1)
  }
  let previous = fs.statSync(JSONL_PATH)
  let pos = previous.size
  // macOS can coalesce file notifications. Poll the size even when the
  // first append follows the readiness message immediately. The offset is
  // in bytes, not JS characters. Keep an incomplete line for the next read.
  const read = () => {
    const info = fs.statSync(JSONL_PATH, { throwIfNoEntry: false })
    if (!info) return
    if (info.ino !== previous.ino || info.size < previous.size) pos = 0
    else if (info.size === previous.size) return
    previous = info
    if (info.size === pos) return
    let bytes
    try {
      bytes = fs.readFileSync(JSONL_PATH).subarray(pos)
    } catch (error) {
      if (error.code === 'ENOENT') return // rotated between stat and read
      throw error
    }
    const complete = bytes.lastIndexOf(10) + 1
    pos += complete
    for (const line of bytes.toString('utf8', 0, complete).split('\n')) {
      if (!line.trim()) continue
      try { printEntry(JSON.parse(line)) } catch { /* malformed line */ }
    }
  }
  setInterval(read, 500)
  console.log(`Falling back to tailing ${JSONL_PATH}`)
}

console.log(`Connecting to ${WS_URL}`)
const ws = new WebSocket(WS_URL, { rejectUnauthorized: false })

ws.on('open', () => console.log('Connected — waiting for client logs\n'))
ws.on('message', (data) => {
  /**
   * `EventPayload` (docs/factory/02-typed-event-payloads/0001) is the source
   * of truth for every `/events` message shape. This plain `.mjs` script has
   * no build step, so it isn't converted to a real `import` of that union —
   * this JSDoc `@type` reference is a type-check-free stand-in that still
   * gives an editor drift detection (hover types, the `'client-log'` literal
   * below) if `src/shared/events.ts` changes shape.
   * @type {import('../src/shared/events.ts').EventPayload}
   */
  let msg
  try { msg = JSON.parse(data.toString()) } catch { return }
  // 'client-log' is the wire value of EVENT.CLIENT_LOG in src/shared/events.ts.
  if (msg.type !== 'client-log') return
  // Server may broadcast one message per entry or a batch in `entries`.
  for (const entry of msg.entries ?? [msg]) printEntry({ ip: msg.ip, ...entry })
})
ws.on('error', (e) => { console.error('WS error:', e.message); tailJsonl() })
ws.on('close', () => tailJsonl())
process.on('SIGINT', () => { ws.close(); process.exit(0) })
