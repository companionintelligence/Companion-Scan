import test from 'node:test'
import assert from 'node:assert/strict'
import {
  captureSetup, checkCaptureSetup, parseRoomReply, requestRoom, roomDestination, roomDigits, roomOrigin,
  roomResponseError, RoomError,
} from '../../../src/project/shared-room.ts'
import { rememberCaptureReturn, takeCaptureReturn } from '../../../src/ui/fp/shared-room.ts'
import type { Project } from '../../../src/world/types.ts'

const origin = 'https://qa.invalid'
const health = { status: 'ok', captureProtocol: { syncPointReceipt: 1, captureRooms: 1, receipt: 1 } }
const discovery = { links: { console: '/capture/console' } }
const status = { signedIn: true, roomInvites: true, receipt: true, retentionDays: 30, compute: { recognitionPool: true, solvePool: false } }
const identity = { account: 'QA' }
const room = { projectId: 'home', projectName: 'Home', areaId: 'k', areaName: 'Kitchen', sessionLabel: 'Kitchen' }
const place = { projectId: room.projectId, name: room.projectName, areas: [{ areaId: 'k', name: 'Kitchen', kind: 'room' }] } as Project
const start = { kind: 'start', projectId: 'home', areaId: 'k', sessionLabel: 'Kitchen' } as const
const join = { kind: 'join', code: '0012 3456' } as const
const invite = { ...room, code: '00123456', expiresAt: new Date(Date.now() + 600000).toISOString() }

test.before(() => { Object.defineProperty(globalThis, 'location', { value: new URL(origin), configurable: true }) })
test.after(() => { Reflect.deleteProperty(globalThis, 'location') })

test('accept exactly eight digits including leading zeros and normal entry grouping', () => {
  for (const value of ['00123456', ' 0012 3456 ', '0012-3456']) assert.equal(roomDigits(value), invite.code)
  for (const value of ['123', '123456789', '00 12 34 56', '1234/5678', '1234\n5678']) assert.equal(roomDigits(value), null)
})

test('room setup uses effective permissions, discloses pools only when signed in and never trusts a console redirect', () => {
  const setup = captureSetup(origin, identity, health, status, discovery)
  assert.equal(setup.rooms, true)
  assert.equal(setup.directionReceipt, true)
  assert.equal(setup.receipt, true)
  assert.equal(setup.console, origin + '/capture/console')
  assert.equal(setup.recognitionPool, true)
  assert.equal(setup.solvePool, false)
  assert.equal(setup.retentionDays, 30)
  for (const who of ['signed-out', 'off', null] as const) {
    const guest = captureSetup(origin, who, health, status, discovery)
    assert.equal(guest.rooms, false)
    assert.equal(guest.receipt, false)
    assert.equal(guest.console, null)
    assert.equal(guest.recognitionPool, null)
    assert.equal(guest.retentionDays, null)
  }
  assert.equal(captureSetup(origin, identity, health, {}, discovery).rooms, false)
  assert.equal(captureSetup(origin, identity, {}, status, discovery).rooms, false)
  assert.equal(captureSetup(origin, identity, health, status, { links: { console: '//elsewhere.invalid' } }).console, null)
})

test('setup detects an expired session without fetching authenticated capability details for a guest', async () => {
  let signed = false, asked = 0
  const send: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'error')
    const path = String(url)
    if (path === '/authenticate/whoami') return signed ? Response.json({ name: 'QA' }) : new Response('', { status: 401 })
    if (path === '/capture/status') { asked++; return new Response('', { status: 401 }) }
    return Response.json(path === '/health' ? health : discovery)
  }
  assert.equal(roomOrigin(), origin)
  assert.equal((await checkCaptureSetup(origin, AbortSignal.timeout(1000), send)).identity, 'signed-out')
  assert.equal(asked, 0)
  signed = true
  assert.equal((await checkCaptureSetup(origin, AbortSignal.timeout(1000), send)).identity, 'signed-out')
  assert.equal(asked, 1)
})

test('create and join issue one direct POST, never put a code in the URL and never carry it into capture', async () => {
  const calls: string[] = []
  const send: typeof fetch = async (url, init) => {
    calls.push(String(url))
    assert.equal(init?.method, 'POST')
    assert.equal(init?.cache, 'no-store')
    assert.equal(init?.redirect, 'error')
    assert.deepEqual(JSON.parse(String(init?.body)), calls.length === 1
      ? { projectId: 'home', areaId: 'k', sessionLabel: 'Kitchen' } : { code: invite.code })
    return Response.json(invite, { status: calls.length === 1 ? 201 : 200 })
  }
  const signal = AbortSignal.timeout(2000)
  assert.deepEqual(await requestRoom(start, origin, signal, send), invite)
  assert.deepEqual(await requestRoom(join, origin, signal, send), room)
  assert.deepEqual(calls, ['/capture/rooms', '/capture/rooms/join'])
  assert.deepEqual(parseRoomReply(invite), room)
  assert.equal(roomDestination(room, [place]), place)
  assert.throws(() => roomDestination(room, []), RoomError)
  assert.throws(() => roomDestination(room, [{ ...place, areas: [] }]), RoomError)
  assert.throws(() => roomDestination(room, [{ ...place, access: { owned: false, role: 'viewer' } } as Project]), RoomError)
})

test('fail closed on server change, account mismatch, expired code, or malformed replies', async () => {
  const signal = AbortSignal.timeout(1000)
  let calls = 0
  const reply = (r: unknown) => async () => { calls++; return Response.json(r, { status: 201 }) }
  await assert.rejects(requestRoom(join, 'https://wrong.invalid', signal, reply(invite)), { reason: 'changed' })
  await assert.rejects(requestRoom({ kind: 'join', code: 'abc' }, origin, signal, reply(invite)), { reason: 'invalid' })
  assert.equal(calls, 0)
  await assert.rejects(requestRoom(start, origin, signal, reply({ ...invite, areaId: 'other' })), { reason: 'changed' })
  await assert.rejects(requestRoom(start, origin, signal, reply({ ...invite, expiresAt: '2020-01-01' })), { reason: 'expired' })
  await assert.rejects(requestRoom(start, origin, signal, reply({ ...invite, code: 12345678 })), { reason: 'reply' })
  await assert.rejects(requestRoom(join, origin, signal, async () => new Response('', { status: 401 })), { reason: 'sign-in' })
  assert.equal(roomResponseError(404, {}), 'unsupported')
  assert.equal(roomResponseError(404, { code: 'missing' }), 'missing')
  assert.equal(roomResponseError(410, {}), 'expired')
  assert.equal(roomResponseError(403, {}), 'forbidden')
  assert.equal(roomResponseError(429, {}), 'rate-limit')
})

test('a used code reads as used and a removed Place does not read as a code problem', async () => {
  const signal = AbortSignal.timeout(1000)
  // server/capture_rooms.ts deletes a code at its first join, so a second join gets the 404 an unknown code gets.
  const used = async () => Response.json({ code: 'missing', error: 'Check the code, server and account.' }, { status: 404 })
  await assert.rejects(requestRoom(join, origin, signal, used), (error: RoomError) => {
    assert.equal(error.reason, 'missing')
    assert.match(error.message, /already used/)
    assert.match(error.message, /start a new room on the first device/i)
    return true
  })
  const gone = async () => Response.json({ code: 'missing', error: 'The selected Place or area no longer exists.' }, { status: 404 })
  await assert.rejects(requestRoom(start, origin, signal, gone), { reason: 'changed' })
})

test('resume setup once on this server, keeping no invitation or private information through sign-in', () => {
  let value = ''
  const storage = {
    setItem: (_key: string, text: string) => { value = text },
    getItem: () => value,
    removeItem: () => { value = '' },
  }
  rememberCaptureReturn('room', origin, storage)
  assert.deepEqual(Object.keys(JSON.parse(value)).sort(), ['mode', 'origin', 'until'])
  assert.equal(takeCaptureReturn(origin, storage), 'room')
  assert.equal(takeCaptureReturn(origin, storage), null)
  rememberCaptureReturn('setup', origin, storage)
  assert.equal(takeCaptureReturn('https://other.invalid', storage), null)
  value = JSON.stringify({ mode: 'room', origin, until: Date.now() - 1 })
  assert.equal(takeCaptureReturn(origin, storage), null)
})
