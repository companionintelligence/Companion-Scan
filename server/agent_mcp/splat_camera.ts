/** A camera bundle is registered locally in an owned Scan session. No paths or free-form
 * positions are accepted from MCP. Rotations follow the editor's Y-up, -Z-forward convention. */
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { z } from 'zod'

export function cameraBinding(sub: string, file: string, sessionId: string) {
  return createHash('sha256').update(JSON.stringify([sub, file, sessionId])).digest('hex')
}

const vec = z.tuple([z.number(), z.number(), z.number()])
export const cameraBundle = z.strictObject({
  schema: z.literal(1),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  sessionId: z.string().min(1).max(128),
  scanId: z.string().min(1).max(128),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  axes: z.enum(['y-up', 'splatkit-z180']),
  simulated: z.boolean(),
  cameras: z
    .array(
      z.strictObject({
        frame: z.number().int().min(0).max(99999),
        description: z
          .string()
          .min(1)
          .max(90)
          .regex(/^[^\p{C}]*$/u),
        position: vec,
        rotation: z
          .tuple([z.number(), z.number(), z.number(), z.number()])
          .refine((q) => Math.abs(Math.hypot(...q) - 1) < 0.001),
      }),
    )
    .min(1)
    .max(96)
    .refine((xs) => new Set(xs.map((c) => c.frame)).size === xs.length),
})
export const lens = z.strictObject({
  frame: z.number().int().min(0).max(99999).describe('Starting camera returned by scene_cameras for this scan.'),
  yaw: z.number().int().min(-30).max(30).describe('Degrees right around world up. Negative turns left.'),
  pitch: z.number().int().min(-20).max(20).describe('Degrees up. Negative tilts down.'),
  fov: z.number().int().min(45).max(80).describe('Horizontal field of view in degrees. Smaller zooms in.'),
})
export type Lens = z.infer<typeof lens>
export type CameraBundle = z.infer<typeof cameraBundle>
export type CameraJob = { bytes: Uint8Array; bundle: CameraBundle; view: Lens }
export type Snapshot = { jpeg: string; gaussians: number; width: number; height: number; sha256: string }

let rendering = 0
/** Reserve capacity before reading a potentially large model. No unbounded job queue. */
export async function withRenderSlot<T>(task: () => Promise<T>) {
  if (rendering >= 1) return null
  rendering++
  try {
    return await task()
  } finally {
    rendering--
  }
}
export async function snapshot(job: CameraJob): Promise<Snapshot | null> {
  const worker = new Worker(new URL('./splat_raster.ts', import.meta.url), {
    workerData: job,
    resourceLimits: { maxOldGenerationSizeMb: 192 },
    env: {},
    execArgv: [],
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<Snapshot | null>((resolve) => {
      timer = setTimeout(() => resolve(null), 9000)
      worker.once('message', resolve)
      worker.once('error', () => resolve(null))
      worker.once('exit', () => resolve(null))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
