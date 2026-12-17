/** Read the first GLB chunk only. Cameras, images and network weights live
 * in binary chunks and have no place in a motion answer. */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { readTracking, type Tracking } from '../../src/shared/object-tracks.ts'
import { roomFile } from '../room/reconstruct.ts'
import { normalizeThingLabel } from '../thing_match.ts'
import { NOT_PLACE_CONTENTS } from './place_facts.ts'
import { figure, positionFigureSchema } from './answer_contract.ts'

export interface ObjectTracks {
  status: Tracking['status']
  tracks: Tracking['tracks']
  metric: boolean
}

export async function readObjectTracks(
  scansDir: string,
  filename: string,
): Promise<ObjectTracks | undefined> {
  const file = await open(
    join(scansDir, roomFile(filename)),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined
    throw err
  })
  if (!file) return
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size < 40 || info.size > 96 * 1024 * 1024) throw Error('Invalid room')
    const header = Buffer.alloc(20)
    const { bytesRead } = await file.read(header, 0, 20, 0)
    const size = header.readUInt32LE(12)
    if (
      bytesRead !== 20 ||
      header.readUInt32LE(0) !== 0x46546c67 ||
      header.readUInt32LE(4) !== 2 ||
      header.readUInt32LE(8) !== info.size ||
      header.readUInt32LE(16) !== 0x4e4f534a ||
      size % 4 !== 0 ||
      !size ||
      size > 4 * 1024 * 1024 ||
      20 + size > info.size
    )
      throw Error('Invalid room header')
    const json = Buffer.alloc(size)
    if ((await file.read(json, 0, size, 20)).bytesRead !== size) throw Error('Incomplete room header')
    const metadata = JSON.parse(json.toString('utf8'))?.extras?.roomReconstruction
    if (metadata?.version !== 1) return
    const result = readTracking(metadata.tracking, metadata.epoch)
    if (result)
      return {
        status: result.status,
        tracks: result.tracks,
        metric: metadata.scale === 'metric' || metadata.scale === 'estimated-metric',
      }
  } finally {
    await file.close()
  }
}

export const tracksOutput = {
  notice: z.string(),
  place: z.string(),
  scan: z.string(),
  status: z.enum(['off', 'unavailable', 'failed', 'no-prompts', 'completed', 'not-recorded']),
  basis: z.literal('estimated'),
  matched: z.number().int(),
  tracks: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      motion: z.enum(['moving', 'stationary', 'uncertain']),
      observations: z.number().int(),
      samples: z.array(
        z.object({ frame: z.number().int(), timeMs: z.number(), position: positionFigureSchema }),
      ),
    }),
  ),
  notes: z.array(z.string()),
}

function safeLabel(label: string) {
  return (
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ()-]{0,89}$/u.test(label) &&
    !label.split(/[ ()-]/).some((word) => NOT_PLACE_CONTENTS.has(normalizeThingLabel(word)))
  )
}

export function tracksForAgent(
  place: string,
  scan: string,
  result: ObjectTracks | undefined,
  query: { id?: string; label?: string; limit?: number },
) {
  const matched =
    result?.status === 'completed'
      ? result.tracks.filter(
          (t) =>
            /^wt-\d+-\d+-\d+$/.test(t.id) &&
            safeLabel(t.label) &&
            (!query.id || query.id === t.id) &&
            (!query.label || t.label.toLowerCase().includes(query.label.toLowerCase())),
        )
      : []
  return {
    place,
    scan,
    status: result?.status ?? 'not-recorded',
    basis: 'estimated',
    matched: matched.length,
    tracks: matched.slice(0, query.limit ?? 5).map((t) => {
      const count = t.observations.length
      const n = Math.min(6, count)
      const samples = Array.from({ length: n }, (_, i) => {
        const o = t.observations[Math.round((i * (count - 1)) / Math.max(1, n - 1))]
        const [x, y, z] = o.center
        return {
          frame: o.frame,
          timeMs: o.timeMs,
          position: {
            ...figure(
              { x, y, z },
              result?.metric ? 'm' : 'session',
              'estimated',
              'wildtrack3d-centre',
              o.score >= 0.7 ? 'medium' : 'low',
              [scan],
            ),
            frame: 'scan',
          },
        }
      })
      return { id: t.id, label: t.label, motion: t.motion, observations: count, samples }
    }),
    notes: [
      'WildTrack3D predicts motion and object centres. These are model estimates. A track does not prove identity, movement or absence.',
      'Positions are local to this scan. The samples include the first and last observed frames and up to four intermediate frames. Times are milliseconds from capture start.',
    ],
  }
}
