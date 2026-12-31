/**
 * The models a phone app keeps when it has no Scan server (src/ui/kept-models.ts), over a stand-in for the ScanAR
 * plugin that writes them (ScanARPlugin+Models.swift).
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { PART_BYTES, canKeepModels, deleteKeptModel, keepModel, keptModelTitle, listKeptModels, roomFileName, shareKeptModel } from '../../../src/ui/kept-models.ts'
import type { RoomPlanRoom } from '../../../src/world/types.ts'

interface Part { name: string, data: string, index: number, last: boolean, paired?: boolean }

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
  assert.ok(parts.every((p) => p.paired === true))
  assert.deepEqual(parts.map((p) => [p.name, p.index, p.last]), [
    ['room-scan-1.roomplan.json', 0, true],
    ['room-scan-1.glb', 0, false],
    ['room-scan-1.glb', 1, false],
    ['room-scan-1.glb', 2, true],
  ])
  const files = filesFrom(parts)
  assert.deepEqual(new Uint8Array(files.get('room-scan-1.glb')!), glb)
  assert.deepEqual(JSON.parse(files.get('room-scan-1.roomplan.json')!.toString()), room)
})

test('a failed RoomPlan write never publishes a model, even with a bridge that commits each file separately', async () => {
  const room = { frame: 'session', surfaces: [], detail: 'a'.repeat(PART_BYTES) } as unknown as RoomPlanRoom
  const committed: string[] = ['previous.glb']
  const calls: string[] = []
  await inApp({
    writeKeptFile: async ({ name, last }: Part) => {
      calls.push(name)
      if (!last) return
      if (name.endsWith('.roomplan.json')) throw new Error('no space')
      committed.push(name)
    },
    listKeptFiles: async () => ({ files: committed.map((name) => ({ name, bytes: 1, createdAt: '2026-01-01' })) }),
  }, async () => {
    await assert.rejects(keepModel(new ArrayBuffer(3), 'retry.glb', room), /no space/)
    assert.deepEqual((await listKeptModels()).map((f) => f.name), ['previous.glb'])
    assert.deepEqual(calls, ['retry.roomplan.json', 'retry.roomplan.json'])
  })
})

test('keepModel: without a room only the model is written, and a part that fails fails the whole', async () => {
  const names: string[] = []
  await inApp({ writeKeptFile: async (part: Part) => { names.push(part.name) } }, () => keepModel(new ArrayBuffer(3), 'a.glb', null))
  assert.deepEqual(names, ['a.glb'])
  await inApp({ writeKeptFile: async () => { throw new Error('no space') } }, async () => {
    await assert.rejects(keepModel(new ArrayBuffer(3), 'a.glb', null), /no space/)
  })
})

test('canKeepModels: a plugin without the method (older builds) keeps nothing', async () => {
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

test('deleteKeptModel: a model goes with its room, and no other does', async () => {
  const deleted: string[][] = []
  await inApp({ deleteKeptFiles: async ({ names }: { names: string[] }) => { deleted.push(names) } }, () => deleteKeptModel('a.glb'))
  assert.deepEqual(deleted, [['a.glb', 'a.roomplan.json']])
})

test('a kept model has the name its scan was saved under, until it is deleted', async (t) => {
  const kept = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } },
    configurable: true, writable: true,
  })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage })
  await inApp({ writeKeptFile: async () => {}, deleteKeptFiles: async () => {} }, async () => {
    await keepModel(new ArrayBuffer(3), 'a.glb', null, 'Office · Home')
    await keepModel(new ArrayBuffer(3), 'b.glb', null, 'Bedroom')
    await keepModel(new ArrayBuffer(3), 'c.glb', null)
    assert.deepEqual(['a.glb', 'b.glb', 'c.glb', 'toString'].map(keptModelTitle), ['Office · Home', 'Bedroom', null, null])
    await deleteKeptModel('a.glb')
    assert.deepEqual(['a.glb', 'b.glb'].map(keptModelTitle), [null, 'Bedroom'])
  })
  await inApp({ writeKeptFile: async () => { throw new Error('no space') } }, async () => {
    await assert.rejects(keepModel(new ArrayBuffer(3), 'd.glb', null, 'Kitchen'), /no space/)
    assert.equal(keptModelTitle('d.glb'), null)
  })
  kept.set([...kept.keys()][0]!, 'not json')
  assert.equal(keptModelTitle('b.glb'), null)
})

test('the Android ScanAR plugin implements the complete kept-model bridge with read-only sharing', () => {
  const plugin = readFileSync(new URL('../../../mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java', import.meta.url), 'utf8')
  for (const method of ['writeKeptFile', 'listKeptFiles', 'shareKeptFiles', 'deleteKeptFiles']) {
    assert.match(plugin, new RegExp('@PluginMethod\\s+public void ' + method + '\\(PluginCall call\\)'))
  }
  assert.match(plugin, /getFilesDir\(\)/)
  assert.match(plugin, /FileProvider\.getUriForFile/)
  assert.match(plugin, /FLAG_GRANT_READ_URI_PERMISSION/)
  assert.doesNotMatch(plugin, /FLAG_GRANT_WRITE_URI_PERMISSION/)
  const paths = readFileSync(new URL('../../../mobile/android/app/src/main/res/xml/file_paths.xml', import.meta.url), 'utf8')
  assert.match(paths, /<files-path name="kept_models" path="scans\/"\s*\/>/)
})

test('saved file sizes distinguish small previews and scans recorded in the same minute', async () => {
  const { formatKeptBytes } = await import('../../../src/ui/kept-models.ts')
  assert.equal(formatKeptBytes(0), '0 B')
  assert.equal(formatKeptBytes(3944), '3.9 KiB')
  assert.equal(formatKeptBytes(6372), '6.2 KiB')
  assert.equal(formatKeptBytes(21500), '21.0 KiB')
  assert.equal(formatKeptBytes(24752), '24.2 KiB')
  assert.equal(formatKeptBytes(2 ** 21), '2.0 MiB')
  assert.equal(formatKeptBytes(NaN), 'Size unavailable')
})

test('local names preserve partial status and separate same-second scans and their RoomPlan files', async () => {
  const { keptModelPrefix } = await import('../../../src/ui/kept-models.ts')
  for (const partial of [true, false]) {
    const name = () => `${keptModelPrefix(partial)}-20261226-234501.glb`
    const first = name(), second = name()
    assert.equal(first.startsWith('room-scan-partial-'), partial)
    assert.notEqual(first, second)
    assert.notEqual(roomFileName(first), roomFileName(second))
    assert.match(roomFileName(first), /^[A-Za-z0-9_-]{1,180}\.roomplan\.json$/)
  }
})

test('local room quality ignores a collapsed cloud, invalid points and tracking resets', async () => {
  const { partialRoom } = await import('../../../src/ui/kept-models.ts')
  const { PointCloud } = await import('../../../src/scene/pointcloud.ts')
  const { LidarCloud } = await import('../../../src/scene/lidar-cloud.ts')
  const cloud = new PointCloud()
  const lidar = new LidarCloud()
  const depth = (z: number, epoch: number) =>
    lidar.add({ xyz: new Float32Array([0, 0, z]), rgb: new Uint8Array(3), confidence: new Uint8Array(1) }, epoch)
  assert.equal(partialRoom('room', cloud, lidar, 0), true)
  assert.equal(partialRoom('room', cloud, lidar, 1), false)
  assert.equal(partialRoom('object', cloud, lidar, 0), false)
  cloud.add([{ x: 0, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, { x: NaN, y: 2, z: 0 }])
  cloud.add([{ x: 2, y: 0, z: 0 }], 1)
  assert.equal(partialRoom('whole-home', cloud, lidar, 0), true)
  depth(0, 0)
  depth(3, 1)
  depth(3.125, 1)
  assert.equal(partialRoom('room', cloud, lidar, 0), true)
  depth(3.25, 1)
  assert.equal(partialRoom('room', new PointCloud(), lidar, 0), false)
  cloud.add([{ x: 2, y: -0.25, z: 0 }], 1)
  assert.equal(partialRoom('room', cloud, new LidarCloud(), 0), false)
})
