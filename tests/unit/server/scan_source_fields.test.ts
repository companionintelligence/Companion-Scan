/**
 * scan_source_fields.test.ts: how a scan was made, from its upload to the row the phone reads
 * (docs/factory/29-footprint-redesign/0014). The phone's Room page shows a room made only from a video, photos or a tripod
 * with no distance as "Shape only, size not measured.", so the world's rows have to say which those are.
 * Run: node --test tests/unit/server/scan_source_fields.test.ts
 *
 * The reader is held over hand-written sidecars. The second test boots the real server (server/main.ts exports nothing), sends
 * it photos and a measured tripod and reads the world back, then puts a 3D file beside a scan, as a finished job does and
 * reads it again: the refresh lays the sidecar's row over the stored one and must keep what it says.
 */
import sharp from 'sharp'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { assert, assertEquals } from './assert.ts'
import { emptyGlb, readWorld, startServer, writeScan, type RunningServer } from './georef_server_support.ts'
import { scanSourceChanged, scanSourceFromMeta } from '../../../server/scan_source_fields.ts'
import { viewpointId } from '../../../src/capture/station-upload.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

test("a sidecar's source, pictures and blurry photos reach the row and a walk's counts don't", () => {
  assertEquals(scanSourceFromMeta({ source: 'photo-ingest', keyframeCount: 32, droppedBlurry: 3 }), { source: 'photo-ingest', keyframeCount: 32, droppedBlurry: 3 })
  assertEquals(scanSourceFromMeta({ source: 'video-ingest', keyframeCount: 48 }), { source: 'video-ingest', keyframeCount: 48 })
  assertEquals(scanSourceFromMeta({ source: 'session-stream', keyframeCount: 90 }), { source: 'session-stream' })
  assertEquals(scanSourceFromMeta({ source: 'photo-ingest', keyframeCount: 0, droppedBlurry: 0 }), { source: 'photo-ingest' }, 'nothing to say')
})

test('a sidecar that names no source, or one this build does not know, gives no field at all', () => {
  for (const meta of [{}, { source: null }, { source: 'holodeck', keyframeCount: 9, measured: true }, { keyframeCount: 12 }]) {
    assertEquals(scanSourceFromMeta(meta), {})
  }
})

test('a scan is measured when a distance came with it or was recorded with its session later', () => {
  assertEquals(scanSourceFromMeta({ source: 'station-dome', measured: true }), { source: 'station-dome', measured: true })
  assertEquals(scanSourceFromMeta({ source: 'station-dome', knownDistances: [{ from: 'a', to: 'b', metres: 2.4 }] }), { source: 'station-dome', measured: true })
  assertEquals(scanSourceFromMeta({ source: 'station-dome', knownDistances: [] }), { source: 'station-dome' })
})

test('a refresh writes a row whose sidecar now says more and not one whose sidecar says less', () => {
  assert(scanSourceChanged({}, { source: 'photo-ingest' }))
  assert(scanSourceChanged({ source: 'station-dome' }, { source: 'station-dome', measured: true }))
  assert(!scanSourceChanged({ source: 'photo-ingest', droppedBlurry: 3 }, {}), 'a sidecar a job rewrote without them')
  assert(!scanSourceChanged({ source: 'photo-ingest', droppedBlurry: 3 }, { source: 'photo-ingest', droppedBlurry: 3 }))
})

/** A sharp JPEG: noise passes the blur filter. */
async function sharpJpeg(seed: number): Promise<File> {
  const raw = Buffer.alloc(96 * 96 * 3)
  let s = seed >>> 0
  for (let i = 0; i < raw.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0
    raw[i] = s & 0xff
  }
  const bytes = await sharp(raw, { raw: { width: 96, height: 96, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
  return new File([new Uint8Array(bytes)], `p${seed}.jpg`, { type: 'image/jpeg' })
}

/** A blurred JPEG: a gradient made bigger. */
async function blurryJpeg(): Promise<File> {
  const raw = Buffer.from(Array.from({ length: 8 * 8 * 3 }, (_, i) => (i * 7) % 200))
  const bytes = await sharp(raw, { raw: { width: 8, height: 8, channels: 3 } }).blur(4).resize(640, 640).jpeg({ quality: 85 }).toBuffer()
  return new File([new Uint8Array(bytes)], 'blurry.jpg', { type: 'image/jpeg' })
}

async function sendPhotos(server: RunningServer, files: File[], fields: Record<string, string>): Promise<{ scanId: string, sessionId: string, droppedBlurry: number }> {
  const form = new FormData()
  for (const file of files) form.append('files', file, file.name)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const response = await fetch(`${server.base}/ingest-photos`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) })
  const text = await response.text()
  assertEquals(response.status, 202, `${text}\n${server.log().slice(-2000)}`)
  return JSON.parse(text) as { scanId: string, sessionId: string, droppedBlurry: number }
}

const rowOf = (scans: ScanManifest[], scanId: string): ScanManifest => {
  const row = scans.find((scan) => scan.scanId === scanId)
  assert(row, `no row ${scanId} in ${scans.map((scan) => scan.scanId).join(', ')}`)
  return row
}

test('the real server: photos, a measured tripod and a scan from before the field, in the world the phone reads', { timeout: 180_000 }, async () => {
  const server = await startServer({}, {
    // A scan an older build made from a video and has since built: its sidecar named its source all along.
    scans: (scansDir) => writeScan(scansDir, 'sess-video-old', { source: 'video-ingest', keyframeCount: 48, pointCount: 12430, scanName: 'Old hall' }, Date.parse('2026-11-01T10:00:00Z')),
  })
  try {
    const photos = await sendPhotos(server, [await sharpJpeg(1), await blurryJpeg(), await sharpJpeg(2)], { name: 'Living room' })
    assertEquals(photos.droppedBlurry, 1)
    const spots = await Promise.all([3, 4, 5, 6, 7, 8, 9, 10].map(sharpJpeg))
    const measured = await sendPhotos(server, spots, {
      name: 'Bedroom',
      stations: JSON.stringify([0, 0, 0, 0, 1, 1, 1, 1]),
      knownDistances: JSON.stringify([{ from: viewpointId(0), to: viewpointId(1), metres: 2.4 }]),
    })
    const unmeasured = await sendPhotos(server, spots, { name: 'Kitchen', stations: JSON.stringify([0, 0, 0, 0, 1, 1, 1, 1]) })

    const { scans } = await readWorld(server)
    const living = rowOf(scans, photos.scanId)
    assertEquals([living.source, living.keyframeCount, living.droppedBlurry, living.measured], ['photo-ingest', 2, 1, undefined])
    assertEquals(living.status, 'processing', 'nothing is built yet')
    const bedroom = rowOf(scans, measured.scanId)
    assertEquals([bedroom.source, bedroom.keyframeCount, bedroom.measured], ['station-dome', 8, true])
    const kitchen = rowOf(scans, unmeasured.scanId)
    assertEquals([kitchen.source, kitchen.measured], ['station-dome', undefined])
    const old = scans.find((scan) => scan.name === 'Old hall')
    assertEquals([old?.source, old?.keyframeCount], ['video-ingest', 48])

    // A job has written the scan's 3D file: the row is laid over from the sidecar on the next read.
    await fs.writeFile(`${server.scansDir}/${photos.sessionId}.glb`, emptyGlb())
    const after = rowOf((await readWorld(server)).scans, photos.scanId)
    assertEquals([after.source, after.keyframeCount, after.droppedBlurry, after.status], ['photo-ingest', 2, 1, 'ready'])

    // A world file an older build wrote has a row with none of the fields: the next read gives it them, in the file too.
    const file = `${server.worldsDir}/default.json`
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { scans: Array<Record<string, unknown>> }
    for (const row of stored.scans) for (const key of ['source', 'keyframeCount', 'droppedBlurry']) delete row[key]
    await fs.writeFile(file, JSON.stringify(stored))
    const healed = rowOf((await readWorld(server)).scans, photos.scanId)
    assertEquals([healed.source, healed.keyframeCount, healed.droppedBlurry], ['photo-ingest', 2, 1])
    assertEquals(rowOf((await server.worldFile('default')).scans, photos.scanId).source, 'photo-ingest')
  } finally {
    await server.stop()
  }
})
