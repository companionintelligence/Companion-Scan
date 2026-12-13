/**
 * A splat made on a device, sent to the server as its scan's splat layer (G18), registered onto the server's app as
 * registerVpsMapRoutes is (server/vps/vps_map_routes.ts): everything server/main.ts owns is handed in.
 *
 *     POST /scans/<base>.glb/splat-layer?trained=scan-session|own-session[&background=<rows>][&session=<id>]
 *       body: SplatKit's PLY, as application/octet-stream
 *       201 { layer, replaced: false, bytes } the first time, 200 { layer, replaced: true, bytes } after
 *
 *     POST /scans/<base>.glb/splat-layer?…&check=1
 *       body: the PLY's first bytes, up to its end_header line
 *       200 { ok: true, gaussians, bytes }: what the whole PLY would be refused for, known before it is sent
 *
 * ./device_splat.ts reads the PLY, turns it into the scan frame and makes the layer; `trained` says where it goes in the
 * scan, and `background` how many rows at the end of the PLY are the background shell, which the layer leaves out.
 *
 * ## Order of the checks
 *
 *  1. the file name (400), and the scan, on disk (404);
 *  2. the scan's owner (deps.ownerGate: main.ts deviceSplatOwnerGate says who that is), before anything of the body;
 *  3. the parameters (400) and the content type (415): application/octet-stream only, so a page on another site cannot
 *     send one without the CORS preflight first, as the JSON routes ask application/json (server/wp-a-body.ts
 *     isJsonContentType, S-06);
 *  4. a Content-Length over the budget (413), before any byte is read;
 *  5. another conversion running (503 with Retry-After): one at a time, as a conversion holds about twice the layer;
 *  6. the PLY as it arrives: ./device_splat.ts's refusals, and 408 when nothing arrives for `idleMs` (`timeout`), when
 *     the upload averages under DEVICE_SPLAT_MIN_BYTES_PER_SECOND once `idleMs` has passed (`too-slow`), or when it
 *     takes longer than DEVICE_SPLAT_MAX_READ_MS (`too-long`): the conversion's one slot is held while it is read;
 *  7. the scan again (404): it may have been deleted meanwhile;
 *  8. the layer file over the budget (413).
 *
 * A refusal found in the body stops reading it. The answer is sent, but a client still sending may see the connection
 * close before it reads it, which is why `check=1` exists: the apps send the header first, and see a refusal in words.
 *
 * ## Replacing the layer
 *
 * A scan has one splat layer, `gaussian-splat`, whatever made it, so a second upload replaces the first, and replaces a
 * splat-finish's too. The record keeps its id and gets a new createdAt, later than the one it replaces even within the
 * same millisecond, and no updatedAt (the layer was made again, not moved: src/shared/scan-layers.ts). An editor that
 * has the splat drawn compares id, createdAt and updatedAt, sees the createdAt differ, and loads the file again, which
 * GET /scans/<base>.splat.glb serves with Cache-Control: no-store.
 *
 * The file is written whole and renamed into place, then the index is (./scan_layers.ts), in one turn of the layer
 * file's writers with splat-finish and splat-align (changeLayerFile). A scan deleted while its layer was being made has
 * the layer file removed again, so no layer is left without its scan: a `.splat.glb` with no scan beside it would be
 * listed as a scan (src/shared/scan-layers.ts isDerivedScanFile).
 */
import type { Context, Hono } from 'hono'
import * as fs from 'node:fs/promises'
import { SESSION_ID_RE } from '../../src/shared/session-id.ts'
import { layerFileName, layersIndexName } from '../../src/shared/scan-layers.ts'
import type { ExportSplatBudget } from './export_layers.ts'
import {
  buildDeviceSplatLayer,
  checkDeviceSplatHeader,
  DEVICE_SPLAT_BUDGET,
  DeviceSplatRefusal,
  readDeviceSplatPly,
  type DeviceSplatTrained,
} from './device_splat.ts'
import { changeLayerFile, readScanLayers, upsertScanLayer, writeFileAtomically } from './scan_layers.ts'

export interface DeviceSplatRouteDeps {
  scansDir: string
  /** The server's own filename rules, so a scan is named here as everywhere else. */
  safeScanName(raw: string): string | null
  isDerivedScanFile(name: string): boolean
  /** The refusal to send a caller that is not the scan's owner, or null to let it in. */
  ownerGate(c: Context, scanFile: string): Promise<Response | null>
  /** Whether the scan's deletion has been asked for (server/scan_job_guard.ts). */
  scanIsBeingDeleted(scanFile: string): boolean
  budget?: ExportSplatBudget
  now?: () => Date
  /** How long the upload may send nothing before it is refused with 408. Default two minutes, as the ingests. */
  idleMs?: number
  /** The longest the whole upload may take before it is refused with 408. Default {@link DEVICE_SPLAT_MAX_READ_MS}. */
  maxReadMs?: number
  /** The clock the upload's length and rate are measured with, in milliseconds. Default performance.now(). */
  readClock?: () => number
}

/** Two minutes without a byte, as server/multipart_stream.ts DEFAULT_IDLE_MS: a phone that lost its connection. */
export const DEVICE_SPLAT_IDLE_MS = 120_000

/**
 * The average an upload must keep, counted from its start once it has had the idle time to get going: 128 KiB a second,
 * about 1 Mbit/s.
 *
 * The idle limit bounds a pause, not the upload. A sender that declares a large body and sends one byte a little more
 * often than every two minutes would otherwise hold the one conversion (one at a time, as each holds two to three times
 * the layer) for as long as it liked, and every other send would get 503. Against this floor it is refused at its first
 * byte after the grace, within four minutes. A phone's splat of 300 MB (about 1.2 million Gaussians at 248 bytes each)
 * arrives in under 40 minutes even at the floor, and the LAN, Wi-Fi or tailnet the apps send over is many times faster:
 * a send slower than this is better made again from a faster connection than kept waiting for.
 */
export const DEVICE_SPLAT_MIN_BYTES_PER_SECOND = 128 * 1024

/**
 * The longest one upload may take, whatever its rate: an hour, the longest every other send should be kept waiting. It
 * is checked as each piece arrives, so a send holds the conversion at most the idle time longer. A layer at the full
 * budget (1 GiB) arrives within it at about 2.4 Mbit/s. An hour at the floor above is 450 MiB, so a smaller layer sent
 * slowly enough to take the hour falls under the floor first: for those the floor is the limit that bites.
 */
export const DEVICE_SPLAT_MAX_READ_MS = 60 * 60_000

/** The longest header `check=1` reads: the reader's own limit (./device_splat.ts). */
const CHECK_MAX_BYTES = 64 * 1024

/** Seconds a sender is asked to wait while another conversion runs. */
const BUSY_RETRY_SECONDS = 5

const TRAINED: readonly DeviceSplatTrained[] = ['scan-session', 'own-session']

function refusal(c: Context, status: 400 | 404 | 408 | 413 | 415 | 422, code: string, error: string): Response {
  return c.json({ error, code }, status, { 'Cache-Control': 'no-store' })
}

/** The next piece of the body, or a 408 refusal once `ms` pass without one. */
async function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeviceSplatRefusal(408, 'timeout', `The upload stopped: nothing arrived for ${Math.round(ms / 1000)} s.`)), ms)
  })
  try {
    return await Promise.race([reader.read(), idle])
  } catch (err) {
    if (err instanceof DeviceSplatRefusal) throw err
    // The sender went away, or the connection failed, partway through.
    throw new DeviceSplatRefusal(400, 'incomplete', 'The upload stopped before it ended.')
  } finally {
    clearTimeout(timer)
  }
}

/** What bounds the read of one upload. */
interface ReadLimits {
  idleMs: number
  minBytesPerSecond: number
  maxMs: number
  clock: () => number
}

function duration(ms: number): string {
  return ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} s`
}

/**
 * The 408 for a read `elapsed` ms long that has had `received` bytes: when it has gone on longer than its limit, or,
 * once the idle time has passed, has had fewer than the floor's bytes for every second after it.
 */
function paceRefusal(limits: ReadLimits, elapsed: number, received: number): DeviceSplatRefusal | null {
  if (elapsed > limits.maxMs) {
    return new DeviceSplatRefusal(408, 'too-long', `The upload took longer than ${duration(limits.maxMs)}, the most the server gives one splat while other sends wait.`)
  }
  if (elapsed > limits.idleMs && received < ((elapsed - limits.idleMs) / 1000) * limits.minBytesPerSecond) {
    return new DeviceSplatRefusal(408, 'too-slow',
      `The upload was too slow: under ${Math.round(limits.minBytesPerSecond / 1024)} KiB a second, and the server makes one splat at a time. Send it again over a faster connection.`)
  }
  return null
}

/**
 * The body as it arrives. A pause is bounded by the idle timer (readWithin), and the whole read by its length and its
 * rate, checked as each piece arrives: a sender that keeps sending too little is refused at its next piece. Stopping
 * early, on a refusal, stops reading it.
 */
async function* bodyChunks(body: ReadableStream<Uint8Array>, limits: ReadLimits): AsyncGenerator<Uint8Array> {
  const reader = body.getReader()
  const start = limits.clock()
  let received = 0
  try {
    for (;;) {
      const { done, value } = await readWithin(reader, limits.idleMs)
      if (done) return
      received += value.byteLength
      const refused = paceRefusal(limits, limits.clock() - start, received)
      if (refused) throw refused
      if (value.byteLength > 0) yield value
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** The first `max` bytes of the body, or all of it when it is shorter. */
async function bodyHead(body: ReadableStream<Uint8Array> | null, max: number, limits: ReadLimits): Promise<Uint8Array> {
  const out = new Uint8Array(max)
  let size = 0
  if (body) {
    for await (const chunk of bodyChunks(body, limits)) {
      const take = Math.min(chunk.byteLength, max - size)
      out.set(chunk.subarray(0, take), size)
      size += take
      if (size === max) break
    }
  }
  return out.subarray(0, size)
}

function contentLength(c: Context): number | null {
  const raw = c.req.header('content-length')
  if (raw === undefined || !/^[0-9]{1,16}$/.test(raw.trim())) return null
  return Number(raw.trim())
}

async function isFile(path: string): Promise<boolean> {
  return fs.stat(path).then((info) => info.isFile(), () => false)
}

export function registerDeviceSplatRoute(app: Hono, deps: DeviceSplatRouteDeps): void {
  const budget = deps.budget ?? DEVICE_SPLAT_BUDGET
  const limits: ReadLimits = {
    idleMs: deps.idleMs ?? DEVICE_SPLAT_IDLE_MS,
    minBytesPerSecond: DEVICE_SPLAT_MIN_BYTES_PER_SECOND,
    maxMs: deps.maxReadMs ?? DEVICE_SPLAT_MAX_READ_MS,
    clock: deps.readClock ?? (() => performance.now()),
  }
  const now = deps.now ?? (() => new Date())
  let converting = false

  app.post('/scans/:filename/splat-layer', async (c) => {
    const filename = deps.safeScanName(c.req.param('filename'))
    if (!filename || !filename.endsWith('.glb') || deps.isDerivedScanFile(filename)) return refusal(c, 400, 'bad-filename', 'Invalid filename')
    const scanPath = `${deps.scansDir}/${filename}`
    if (!(await isFile(scanPath))) return refusal(c, 404, 'not-found', 'Scan not found')

    const denied = await deps.ownerGate(c, filename)
    if (denied) return denied

    const trained = c.req.query('trained') as DeviceSplatTrained | undefined
    if (!trained || !TRAINED.includes(trained)) {
      return refusal(c, 400, 'bad-trained', 'Say where the splat was trained: trained=scan-session (from this scan\'s frames) or own-session.')
    }
    const backgroundText = c.req.query('background')
    if (backgroundText !== undefined && !/^[0-9]{1,10}$/.test(backgroundText)) {
      return refusal(c, 400, 'bad-background', 'background must be a whole number of rows.')
    }
    const background = backgroundText === undefined ? 0 : Number(backgroundText)
    const sessionId = c.req.query('session')
    if (sessionId !== undefined && (sessionId.length > 128 || !SESSION_ID_RE.test(sessionId))) {
      return refusal(c, 400, 'bad-session', 'session must be a capture session id.')
    }
    if ((c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/octet-stream') {
      return refusal(c, 415, 'bad-content-type', 'Send the splat\'s PLY as application/octet-stream.')
    }
    const declared = contentLength(c)

    try {
      if (c.req.query('check') === '1') {
        if (declared !== null && declared > CHECK_MAX_BYTES) return refusal(c, 413, 'too-large', `A header to check is at most ${CHECK_MAX_BYTES} bytes.`)
        const header = checkDeviceSplatHeader(await bodyHead(c.req.raw.body, CHECK_MAX_BYTES, limits), { budget, background })
        return c.json({ ok: true, gaussians: header.rows - background, bytes: header.headerBytes + header.rows * header.stride }, 200, { 'Cache-Control': 'no-store' })
      }

      if (declared !== null && declared > budget.maxBytes) {
        return refusal(c, 413, 'too-large', `It is ${declared} bytes, more than the ${budget.maxBytes} the server takes for one splat.`)
      }
      if (!c.req.raw.body) return refusal(c, 400, 'bad-header', 'The upload is empty.')
      if (converting) {
        return c.json({ error: 'The server is making another splat into a layer. Try again in a moment.', code: 'busy', retryAfterSeconds: BUSY_RETRY_SECONDS },
          503, { 'Retry-After': String(BUSY_RETRY_SECONDS), 'Cache-Control': 'no-store' })
      }
      converting = true
      try {
        const splat = await readDeviceSplatPly(bodyChunks(c.req.raw.body, limits), { budget, background, declaredBytes: declared })
        if (deps.scanIsBeingDeleted(filename) || !(await isFile(scanPath))) return refusal(c, 404, 'not-found', 'Scan not found')

        const layerPath = `${deps.scansDir}/${layerFileName(filename, 'gaussian-splat')}`
        // What is there is read, and the layer made and written, in one turn of the layer file's writers
        // (./scan_layers.ts changeLayerFile): a splat-align moving a splat-finish layer meanwhile writes before this
        // reads, or after this has written, and then leaves this layer alone (./splat_layer.ts placeSplatLayer).
        return await changeLayerFile(layerPath, async () => {
          const previous = (await readScanLayers(deps.scansDir, filename)).layers.find((layer) => layer.type === 'gaussian-splat')
          const replaced = await isFile(layerPath)
          // Later than the record it replaces, so an editor that has that one drawn sees a new layer.
          let created = now().getTime()
          const before = previous ? Date.parse(previous.createdAt) : Number.NaN
          if (Number.isFinite(before) && created <= before) created = before + 1
          const { bytes, record } = await buildDeviceSplatLayer(splat, {
            scanFile: filename,
            trained,
            createdAt: new Date(created).toISOString(),
            ...(sessionId ? { sessionId } : {}),
          })
          if (bytes.byteLength > budget.maxBytes) {
            return refusal(c, 413, 'too-large', `Its layer is ${bytes.byteLength} bytes, more than the ${budget.maxBytes} the server keeps for one splat.`)
          }
          await writeFileAtomically(layerPath, bytes)
          await upsertScanLayer(deps.scansDir, filename, record)
          // Deleted while the layer was written: the deletion may have run before the file was there, so it goes now.
          if (deps.scanIsBeingDeleted(filename) || !(await isFile(scanPath))) {
            await fs.rm(layerPath, { force: true })
            if (!(await isFile(scanPath))) await fs.rm(`${deps.scansDir}/${layersIndexName(filename)}`, { force: true })
            return refusal(c, 404, 'not-found', 'Scan not found')
          }
          return c.json({ layer: record, replaced, bytes: bytes.byteLength }, replaced ? 200 : 201, { 'Cache-Control': 'no-store' })
        })
      } finally {
        converting = false
      }
    } catch (err) {
      if (err instanceof DeviceSplatRefusal) return refusal(c, err.status, err.code, err.message)
      console.error('[device splat] the layer could not be made:', err instanceof Error ? err.message : String(err))
      return c.json({ error: 'The splat could not be made into a layer.', code: 'failed' }, 500, { 'Cache-Control': 'no-store' })
    }
  })
}
