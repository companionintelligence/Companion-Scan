/**
 * A new photo-real build beside the one a scan has: which of the two is shown, and what becomes of the other. The better
 * one on the photos both were checked against is kept, and where that cannot be told, the new one. The other stays beside
 * it, so a person can have it back (`payload.useOther`), until the next build takes its place.
 *
 * tests/unit/server/splat_candidate.test.ts and tests/unit/server/splat_keep_better.test.ts
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { copyFile, link, lstat, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { buildOf, buildOutcomeText, compareFits, type SplatFit } from '../../src/shared/splat-compare.ts'

type Fit = SplatFit & { sessionId?: string; scanId?: string; evaluationSet?: string }
type Candidate = { status: string; manifest: Fit; compressedPlyPath?: string }

/** What a scan's splat is called on disk, and the build kept beside it. Both go with the scan (main.ts SPLAT_ARTIFACT_MIME). */
const PLY = '.splat.ply', MANIFEST = '.splat-train.manifest.json'
export const OTHER_PLY = '.splat-other.ply', OTHER_MANIFEST = '.splat-other.manifest.json'

const UNFINISHED = 'The new fit did not finish the same photo checks.'

/**
 * Why the new model must not replace the old one, or nothing when it may. Photos both were checked against decide, by what
 * is in them, so corrected poses can be compared with the phone's own. Without those, only the same lenses, views, image
 * bytes and resolution count. A build that can't be compared is shown, as the one somebody just asked for, and the one it
 * replaces is kept beside it.
 */
export function regression(old: Fit, fresh: Fit): string | undefined {
  if (fresh.quality?.degenerate) return 'The new model failed its geometry checks.'
  if (old.status !== 'ok' || old.quality?.degenerate) return
  const compared = compareFits(old, fresh)
  if (compared.basis === 'photos') {
    return compared.better === 'first' ? 'The new fit lost detail on the same check photos.' : undefined
  }
  const a = old.holdout, b = fresh.holdout
  if (!a || !b || !old.evaluationSet || old.evaluationSet !== fresh.evaluationSet) return
  if ((a.psnr != null && b.psnr == null) || (a.ssim != null && b.ssim == null) ||
      (a.detail && !b.detail)) return UNFINISHED
  if ((a.psnr != null && b.psnr != null && b.psnr < a.psnr - .25) ||
      (a.ssim != null && b.ssim != null && b.ssim < a.ssim - .005) ||
      (a.detail && b.detail && b.detail.patchErrorPct > a.detail.patchErrorPct + 1))
    return 'The new fit lost detail on the same check photos.'
}

async function regular(file: string) {
  try {
    if (!(await lstat(file)).isFile()) throw Error('Unexpected splat output type')
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}

const fitAt = (path: string): Promise<Fit | null> => readFile(path, 'utf8').then((text) => JSON.parse(text) as Fit | null).catch(() => null)

/** The check photos of the build a scan shows, or of the one kept beside it: the ones a new build holds out again. */
export async function keptCheckPhotos(dir: string, base: string): Promise<string[]> {
  for (const name of [MANIFEST, OTHER_MANIFEST]) {
    const photos = (await fitAt(join(dir, base + name)))?.holdout?.photos
    if (Array.isArray(photos) && photos.length) return photos.map(({ id }) => id).filter((id) => typeof id === 'string')
  }
  return []
}

type Dated = { createdAt: string; trainedAt?: string }

/**
 * The manifest of the build a scan shows when that is `build` already (buildOf, src/shared/splat-compare.ts). A swap the
 * server stopped in and starts again would otherwise swap back.
 */
export async function shownAlready<T extends Fit & Dated>(dir: string, base: string, build: unknown): Promise<T | null> {
  const live = await fitAt(join(dir, base + MANIFEST)) as T | null
  return live?.status === 'ok' && typeof build === 'string' && buildOf(live) === build && await regular(join(dir, base + PLY)) ? live : null
}

/** Whether the small copies splat-finish makes are of the build a scan shows: they were made after it landed. */
export async function finishedSinceShown(dir: string, base: string): Promise<boolean> {
  const [finished, shown] = await Promise.all(['.splat-finish.manifest.json', PLY].map((name) => stat(join(dir, base + name)).then(({ mtimeMs }) => mtimeMs, () => 0)))
  return finished! > shown!
}

/**
 * Ends a swap the server stopped in once the build asked for was live: that build is then also the one kept beside it, and
 * the one it replaced is only under its rollback name. Puts that one beside it, or where it is gone offers none.
 */
export async function endSwap(dir: string, base: string): Promise<void> {
  const [live, other] = await Promise.all([fitAt(join(dir, base + MANIFEST)), fitAt(join(dir, base + OTHER_MANIFEST))]) as Array<Fit & Dated | null>
  if (!live || !other || buildOf(live) !== buildOf(other)) return
  for (const folder of (await readdir(dir)).filter((name) => name.startsWith('.fit-'))) {
    for (const previous of (await readdir(join(dir, folder)).catch(() => [])).filter((name) => name.startsWith('previous-'))) {
      const stem = join(dir, folder, previous, 'file')
      const old = await fitAt(stem + MANIFEST) as Fit & Dated | null
      if (old?.status !== 'ok' || !live.scanId || old.scanId !== live.scanId || buildOf(old) === buildOf(live) || !await regular(stem + PLY)) continue
      await keepOther(dir, base, stem + PLY, stem + MANIFEST)
      await rm(join(dir, folder), { recursive: true, force: true })
      return
    }
  }
  await rm(join(dir, base + OTHER_MANIFEST), { force: true })
  await rm(join(dir, base + OTHER_PLY), { force: true })
}

/** Puts the build kept beside the live one at `stem`, as a training would leave it. Null when there is none, or when it isn't the `build` asked for. */
export async function stageOther<T extends Fit & Dated & { timing?: { elapsedMs?: number } }>(dir: string, base: string, stem: string, build?: unknown): Promise<T | null> {
  const other = await fitAt(join(dir, base + OTHER_MANIFEST)) as T | null
  if (other?.status !== 'ok' || (typeof build === 'string' && buildOf(other) !== build) || !await regular(join(dir, base + OTHER_PLY))) return null
  // A second name for the same bytes, where the disk can: a splat runs to hundreds of megabytes.
  await link(join(dir, base + OTHER_PLY), stem + PLY).catch(() => copyFile(join(dir, base + OTHER_PLY), stem + PLY))
  // Boxes and a fit made since it was last shown are of the other build. The server's readers tell by the files' times.
  const now = new Date()
  await utimes(stem + PLY, now, now)
  // A fit or boxes made from the build shown until now are not this one's. A reader tells by their being older than when
  // the build landed, which is `createdAt` and the training's length after it (src/viewer/splat-layer.ts).
  const { timing } = other
  const landed = new Date(Date.now() - (timing?.elapsedMs ?? 0)).toISOString()
  const manifest = { ...other, trainedAt: buildOf(other), createdAt: landed } as T
  await writeFile(stem + MANIFEST, JSON.stringify(manifest, null, 2))
  // A reader drops a manifest older than its splat, and the clock a write is stamped with can run behind this one.
  await utimes(stem + MANIFEST, now, now)
  return manifest
}

/**
 * Keeps a build beside the live one. The manifest goes first and comes back last, so one that is there always has its
 * splat. Failing to keep it costs the way back and never the build that is shown.
 */
async function keepOther(dir: string, base: string, ply: string, manifest: string): Promise<boolean> {
  try {
    await rm(join(dir, base + OTHER_MANIFEST), { force: true })
    await rename(ply, join(dir, base + OTHER_PLY))
    await rename(manifest, join(dir, base + OTHER_MANIFEST))
    return true
  } catch (error) {
    console.warn('[splat-train] could not keep the other build:', error instanceof Error ? error.name : 'unknown')
    await rm(join(dir, base + OTHER_PLY), { force: true }).catch(() => {})
    return false
  }
}

// Keep the live files available throughout training. A failed, skipped or
// cancelled retrain must not overwrite even the old manifest. Prepare all
// outputs first and roll back publication on filesystem errors.
export async function stagedTrain<T extends Candidate>(dir: string, base: string,
  signal: AbortSignal | undefined, train: (stem: string) => Promise<T>,
  beginPublish?: () => Promise<void>, onPublish?: (result:T) => Promise<void>,
  /** A person asked for this very build, so it is not judged against the one they turned down. */
  chosen = false): Promise<T & { keptPrevious?: boolean; otherKept?: boolean; outcome?: string }> {
  if (!base || /[/\\\0]/.test(base) || base === '.' || base === '..') throw Error('Invalid splat name')
  const folder = await mkdtemp(join(dir, '.fit-'))
  const stem = join(folder, base)
  const live = join(dir, base)
  const manifest = MANIFEST
  try {
    const result = await train(stem)
    signal?.throwIfAborted()
    const previous = await regular(live+PLY)
    let old: Fit | null = null
    if (previous) {
      // A skip (no trainer on this server, say) says why as a first training's does and leaves the live files as they are.
      // The manifest beside the scan is then still the previous fit's, which the caller must not offer as this run's.
      if (result.status === 'skipped') return { ...result, keptPrevious: true }
      if (result.status !== 'ok') throw Error('Retraining did not produce a model. Kept the previous splat.')
      old = await fitAt(live+manifest)
      if (!chosen) {
        const reason = regression(old ?? {status:'unknown'}, result.manifest)
        if (reason !== undefined) {
          if (!await regular(stem+PLY) || !await regular(stem+manifest)) throw Error('Incomplete splat outputs')
          // One that came out misshapen is no use to go back to, and does not push out one that is.
          const otherKept = !result.manifest.quality?.degenerate && await keepOther(dir, base, stem+PLY, stem+manifest)
          return { ...result, keptPrevious: true, otherKept, outcome: buildOutcomeText(old, result.manifest, 'previous', { unfinished: reason === UNFINISHED }) }
        }
      }
    }
    const files = [...(result.status === 'ok' ? ['.splat.ply'] : []),
      ...(result.compressedPlyPath ? ['.compressed.ply'] : []),
      ...(await regular(stem+'.splat-train.log') ? ['.splat-train.log'] : []), manifest]
    const backups = new Set<string>()
    const backup = await mkdtemp(join(folder,'previous-'))
    for (const ext of files) {
      if (!await regular(stem+ext)) throw Error('Incomplete splat outputs')
      if (await regular(live+ext)) {
        await link(live+ext, join(backup,'file'+ext))
        backups.add(ext)
      }
    }
    await beginPublish?.()
    const changed: string[] = []
    try {
      for (const ext of files) {
        signal?.throwIfAborted()
        await rename(stem+ext, live+ext)
        changed.push(ext)
      }
      signal?.throwIfAborted()
      await onPublish?.(result)
    } catch (e) {
      for (const ext of changed.reverse()) {
        if (backups.has(ext)) await rename(join(backup,'file'+ext),live+ext)
        else await rm(live+ext,{force:true})
      }
      throw e
    }
    // The build that was shown until now, from the names its rollback kept.
    const otherKept = previous && result.status === 'ok' && old?.status === 'ok' && !old.quality?.degenerate && backups.has(manifest) &&
      await keepOther(dir, base, join(backup,'file'+PLY), join(backup,'file'+manifest))
    if (result.status === 'ok' && !files.includes('.splat-train.log')) await rm(live+'.splat-train.log',{force:true}).catch(()=>{})
    return { ...result, otherKept, ...(previous && result.status === 'ok' && !chosen ? { outcome: buildOutcomeText(old, result.manifest, 'made', { otherKept }) } : {}) }
  } finally {
    await rm(folder,{recursive:true,force:true})
  }
}

// The destination paths are internal only. This digest lets later fits tell
// whether they scored the same held-out photographs under the same calibration.
export async function evaluationSet(dataset: string, frames: number, resolution: number,
                                    every: number, signal?: AbortSignal): Promise<string | undefined> {
  if (frames < every || frames > 512 || every < 1) return
  const hash = createHash('sha256').update(JSON.stringify([resolution, frames, every]))
  const data = JSON.parse(await readFile(join(dataset, 'transforms.json'), 'utf8'))
  if (!Array.isArray(data.frames) || data.frames.length !== frames) return
  for (let i = 0; i < frames; i += every) {
    signal?.throwIfAborted()
    const row = data.frames[i]
    if (!/^images\/kf-\d{1,8}\.jpg$/.test(row.file_path)) return
    hash.update(JSON.stringify(row))
    hash.update(await readFile(join(dataset, row.file_path), { signal }))
  }
  return hash.digest('hex')
}

/** At most this many photos are read to match check photos: past it a run is scored and not compared. */
const MOST_FRAMES = 1024
const FRAME_FILE = /^images\/kf-\d{1,8}\.jpg$/

interface DatasetFile { frames: Array<{ file_path: string }> }

async function datasetFrames(dataset: string): Promise<DatasetFile> {
  const data = JSON.parse(await readFile(join(dataset, 'transforms.json'), 'utf8')) as DatasetFile
  if (!Array.isArray(data.frames) || data.frames.length > MOST_FRAMES || !data.frames.every((f) => FRAME_FILE.test(f.file_path))) {
    throw Error('This dataset cannot be matched by its photos')
  }
  return data
}

/** What stands for a photo at the size it is scored at, wherever its camera was. */
async function photoId(dataset: string, file: string, resolution: number, signal?: AbortSignal): Promise<string> {
  return createHash('sha256').update(`${resolution}\n`).update(await readFile(join(dataset, file), { signal })).digest('hex').slice(0, 32)
}

/** The ids of the photos a trainer that holds out every `every`th frame will not train on, in that order. */
export async function checkPhotoIds(dataset: string, resolution: number, every: number, signal?: AbortSignal): Promise<string[]> {
  const { frames } = await datasetFrames(dataset)
  const ids: string[] = []
  for (let i = 0; i < frames.length; i += every) ids.push(await photoId(dataset, frames[i]!.file_path, resolution, signal))
  return ids
}

/** `count` of the list, spread over it. */
const spread = <T>(list: readonly T[], count: number): T[] =>
  Array.from({ length: Math.min(count, list.length) }, (_, i) => list[Math.floor(i * list.length / Math.min(count, list.length))]!)

/**
 * Orders the dataset so that a trainer that holds out every `every`th frame holds out the photos in `known` again. A walk
 * that grew, or lost photos to a stricter pose check, would otherwise be checked against other photos than last time, and
 * some of last time's would now be trained on. The other places go to photos spread over the rest. The order says nothing
 * else: a frame carries its own pose and lens.
 */
export async function holdOutSamePhotos(dataset: string, known: readonly string[], resolution: number, every: number, signal?: AbortSignal): Promise<void> {
  if (!known.length) return
  const data = await datasetFrames(dataset)
  const wanted = new Set(known)
  const again: typeof data.frames = [], rest: typeof data.frames = []
  for (const frame of data.frames) (wanted.has(await photoId(dataset, frame.file_path, resolution, signal)) ? again : rest).push(frame)
  if (!again.length) return
  const places = Math.ceil(data.frames.length / every)
  const checked = spread(again, places)
  const others = new Set(spread(rest, places - checked.length))
  const held = new Set([...checked, ...others])
  const holding = data.frames.filter((frame) => held.has(frame)), training = data.frames.filter((frame) => !held.has(frame))
  const frames = data.frames.map((_, i) => (i % every === 0 ? holding.shift() : training.shift())!)
  const file = join(dataset, 'transforms.json')
  await writeFile(file + '.part', JSON.stringify({ ...data, frames }, null, 2))
  await rename(file + '.part', file)
}
