/**
 * Splat clean-up: takes the faint blobs out of a trained splat before splat-finish writes the small files and the splat
 * layer from it, so they reach neither the phone nor the editor. The trained `<base>.splat.ply` is only read; the
 * compressed PLY, the SOG and the layer are made from a cleaned copy in a temporary folder.
 *
 * It is one splat-transform pass: non-finite values go (-N), and blobs with raw opacity below MIN_RAW_OPACITY (-V).
 * SplatKit appends its background sphere at export, 90% opaque (raw 2.2, TrainingLoop.swift), so the pass leaves it.
 * What the value costs and saves is in docs/pipelines/splat-toolbox.md, "Clean-up".
 */

import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import type { SplatCleanReport } from '../../src/world/types.ts'
import { parsePlyHeader } from './splat_ply_stats.ts'

/** Raw (logit) opacity below which a blob is taken out: about 8% opaque. */
export const MIN_RAW_OPACITY = -2.5

/** A pass that would take more than this share of the blobs is not applied: that splat is unlike the measured ones. */
export const MAX_REMOVED_SHARE = 0.25

export interface CleanSplatOptions {
  /** The trained splat. Only read. */
  inputPath: string
  /** A folder of the caller's for the cleaned copy; the caller removes it. */
  workDir: string
  /** Runs splat-transform with these arguments (the CLI's path is the caller's to add). */
  runTool: (args: string[]) => Promise<{ code: number; stderr: string }>
}

export interface CleanSplatResult {
  report: SplatCleanReport
  /** The cleaned copy, when the pass removed anything. Otherwise the small files are made from the trained splat. */
  path?: string
}

/** The number of blobs a PLY's header declares, reading only the start of the file. */
async function blobCount(path: string): Promise<number | null> {
  const file = await fs.open(path, 'r')
  try {
    const head = new Uint8Array(65536)
    const { bytesRead } = await file.read(head, 0, head.byteLength, 0)
    return parsePlyHeader(head.subarray(0, bytesRead))?.vertexCount ?? null
  } finally {
    await file.close()
  }
}

export async function cleanSplat(opts: CleanSplatOptions): Promise<CleanSplatResult> {
  try {
    const inputCount = await blobCount(opts.inputPath)
    if (inputCount === null) return { report: { status: 'skipped', error: 'the trained splat is not a PLY' } }
    const path = join(opts.workDir, 'cleaned.ply')
    const run = await opts.runTool(['-w', opts.inputPath, '-N', '-V', `opacity_raw,gte,${MIN_RAW_OPACITY}`, path])
    if (run.code !== 0) throw new Error(`splat-transform exited ${run.code}: ${run.stderr.slice(-400)}`)
    const outputCount = await blobCount(path)
    if (outputCount === null) throw new Error('splat-transform wrote no readable PLY')
    const removed = inputCount - outputCount
    if (removed > inputCount * MAX_REMOVED_SHARE) {
      const share = Math.round((100 * removed) / inputCount)
      const error = `${removed} of ${inputCount} blobs (${share}%) are faint, more than the quarter it will take out`
      return { report: { status: 'skipped', inputCount, error } }
    }
    return { report: { status: 'ok', inputCount, outputCount }, ...(removed > 0 ? { path } : {}) }
  } catch (e) {
    return { report: { status: 'error', error: e instanceof Error ? e.message : String(e) } }
  }
}

/** The sentence the finish job's result gains about the clean-up. `layer`: the run made a splat layer as well. */
export function cleanNote(report: SplatCleanReport | undefined, layer = false): string {
  if (!report) return ''
  const made = layer ? 'small files and the splat layer' : 'small files'
  if (report.status !== 'ok') return ` Clean-up did not run: ${report.error}. The ${made} hold the whole splat.`
  const removed = (report.inputCount ?? 0) - (report.outputCount ?? 0)
  return ` Clean-up removed ${removed.toLocaleString('en-US')} of ${(report.inputCount ?? 0).toLocaleString('en-US')} ` +
    `blobs from the ${made}; the trained .splat.ply keeps them all.`
}
