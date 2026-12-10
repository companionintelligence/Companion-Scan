/**
 * The models a phone app keeps when it has no Scan server (src/ui/kept-models.ts), over a stand-in for the ScanAR
 * plugin that writes them (ScanARPlugin+Models.swift).
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { PART_BYTES, canKeepModels, keepModel, listKeptModels, roomFileName, shareKeptModel } from '../../../src/ui/kept-models.ts'
import type { RoomPlanRoom } from '../../../src/world/types.ts'

interface Part { name: string, data: string, index: number, last: boolean }

/** Runs `body` as a page in a Capacitor app with `plugin` as its ScanAR plugin, then puts the global back. */
async function inApp(plugin: Record<string, unknown>, body: () => Promise<void>): Promise<void> {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Capacitor')
  Object.defineProperty(globalThis, 'Capacitor', {
    value: { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { ScanAR: plugin } },
    configurable: true,
    writable: true,
  })
  try {
    await body()
  } finally {
    if (saved) Object.defineProperty(globalThis, 'Capacitor', saved)
    else delete (globalThis as unknown as Record<string, unknown>)['Capacitor']
  }
}

/** The file each name was given, from its parts, as the plugin puts them together. */
function filesFrom(parts: Part[]): Map<string, Buffer> {
  const files = new Map<string, Buffer[]>()
  for (const part of parts) {
    if (part.index === 0) files.set(part.name, [])
    files.get(part.name)!.push(Buffer.from(part.data, 'base64'))
  }
  return new Map([...files].map(([name, chunks]) => [name, Buffer.concat(chunks)]))
}

test('keepModel: the model goes over in parts, the room beside it, and only the last part of each says so', async () => {
  const glb = new Uint8Array(2 * PART_BYTES + 5).map((_, i) => (i * 7) % 251)
  const room = { frame: 'session', surfaces: [] } as unknown as RoomPlanRoom
  const parts: Part[] = []
  await inApp({ writeKeptFile: async (part: Part) => { parts.push(part) } }, async () => {
    assert.equal(canKeepModels(), true)
    await keepModel(glb.buffer, 'room-scan-1.glb', room)
  })
  assert.deepEqual(parts.map((p) => [p.name, p.index, p.last]), [
    ['room-scan-1.glb', 0, false],
    ['room-scan-1.glb', 1, false],
    ['room-scan-1.glb', 2, true],
    ['room-scan-1.roomplan.json', 0, true],
  ])
  const files = filesFrom(parts)
  assert.deepEqual(new Uint8Array(files.get('room-scan-1.glb')!), glb)
  assert.deepEqual(JSON.parse(files.get('room-scan-1.roomplan.json')!.toString()), room)
})

test('keepModel: without a room only the model is written, and a part that fails fails the whole', async () => {
  const names: string[] = []
  await inApp({ writeKeptFile: async (part: Part) => { names.push(part.name) } }, () => keepModel(new ArrayBuffer(3), 'a.glb', null))
  assert.deepEqual(names, ['a.glb'])
  await inApp({ writeKeptFile: async () => { throw new Error('no space') } }, async () => {
    await assert.rejects(keepModel(new ArrayBuffer(3), 'a.glb', null), /no space/)
  })
})

test('canKeepModels: a plugin without the method (Android) keeps nothing', async () => {
  await inApp({}, async () => {
    assert.equal(canKeepModels(), false)
    await assert.rejects(keepModel(new ArrayBuffer(3), 'a.glb', null))
    assert.deepEqual(await listKeptModels(), [])
  })
  assert.equal(canKeepModels(), false, 'a browser has no plugin')
})

test('listKeptModels: the models, newest first, and not the rooms beside them', async () => {
  const files = [
    { name: 'old.glb', bytes: 1, createdAt: '2026-01-01T00:00:00Z' },
    { name: 'old.roomplan.json', bytes: 1, createdAt: '2026-01-03T00:00:00Z' },
    { name: 'new.glb', bytes: 1, createdAt: '2026-01-02T00:00:00Z' },
  ]
  await inApp({ listKeptFiles: async () => ({ files }) }, async () => {
    assert.deepEqual((await listKeptModels()).map((f) => f.name), ['new.glb', 'old.glb'])
  })
})

test('shareKeptModel: the model and its room are offered together', async () => {
  const shared: string[][] = []
  await inApp({ shareKeptFiles: async ({ names }: { names: string[] }) => { shared.push(names) } }, () => shareKeptModel('a.glb'))
  assert.deepEqual(shared, [['a.glb', roomFileName('a.glb')]])
  assert.equal(roomFileName('a.glb'), 'a.roomplan.json')
})
