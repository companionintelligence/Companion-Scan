/**
 * What the pose refinement tests share: a posed session whose recorded poses are known to be wrong by a known amount,
 * and a stand-in COLMAP for the four commands the refinement gives it. Not a test file: `npm run test:server` runs only
 * `*.test.ts`.
 *
 * The truth is a ring of cameras (`ringViews`). The recorded poses are the truth with noise on position and orientation.
 * The stand-in keeps a real SQLite `images` table (the driver reads the ids from it), gives the images ids in the
 * REVERSE of capture order, as threaded extraction may give them in any order, and writes as the bundle adjuster's
 * answer the truth carried into a frame of its own: another size, turned about a tilted axis, shifted.
 */
import { DatabaseSync } from 'node:sqlite'
import * as fs from 'node:fs/promises'

import { rotationToQuat } from '../../../server/colmap/colmap_model.ts'
import type { ColmapSpawn } from '../../../server/colmap/colmap_reference.ts'
import { encodeCamerasBin, encodeImagesBin, encodePoints3DBin, jpegHeader, type StubImage } from './colmap_model_fixtures.ts'
import { SOLVER, turnAbout } from './sfm_fixtures.ts'
import { gaussian, type M3, matMul, mulberry32, mulVec, ringViews, transpose, type V3 } from './toy_sfm_scene.ts'

export const WIDTH = 640
export const HEIGHT = 480
export const FOCAL = 520

export interface TruePose {
  centre: V3
  /** Camera-to-world, OpenGL camera axes. */
  rotation: M3
}

export const fileOf = (i: number): string => `kf-${String(i).padStart(5, '0')}.jpg`

export function truthRing(count = 24, radius = 1.3): Map<string, TruePose> {
  return new Map(ringViews([2.5, 0, 2], [radius, radius * 0.8], count, 0, 1.45, 11).map((v, i) => [fileOf(i), { centre: v.position, rotation: v.rotation }]))
}

export interface WriteOptions {
  /** Sigma of the noise on each recorded position coordinate, metres. */
  positionNoise?: number
  /** Sigma of the turn added to each recorded orientation, degrees. */
  turnNoiseDeg?: number
  /** Merged into every record. `intrinsics` is merged into the record's own. */
  record?: Record<string, unknown>
  intrinsics?: Record<string, unknown>
  seed?: number
}

/** Writes the session the server would hold. Returns the recorded (noisy) poses by file. */
export async function writePosedSession(sessionDir: string, truth: ReadonlyMap<string, TruePose>, options: WriteOptions = {}): Promise<Map<string, TruePose>> {
  const { positionNoise = 0.03, turnNoiseDeg = 1.5, seed = 5 } = options
  await fs.mkdir(sessionDir, { recursive: true })
  const next = mulberry32(seed)
  const recorded = new Map<string, TruePose>()
  const lines: string[] = []
  let i = 0
  for (const [file, pose] of truth) {
    await fs.writeFile(`${sessionDir}/${file}`, jpegHeader(WIDTH, HEIGHT, i))
    const centre = pose.centre.map((c) => c + gaussian(next) * positionNoise) as V3
    const axis: V3 = [gaussian(next), gaussian(next), gaussian(next)]
    const rotation = matMul(turnAbout(axis, gaussian(next) * turnNoiseDeg) as unknown as M3, pose.rotation)
    recorded.set(file, { centre, rotation })
    const [w, x, y, z] = rotationToQuat(rotation)
    lines.push(JSON.stringify({
      index: i,
      file,
      timestamp: i * 1000,
      pose: { position: { x: centre[0], y: centre[1], z: centre[2] }, rotation: { x, y, z, w } },
      epoch: 0,
      scaleMode: 'webxr-metric',
      ...options.record,
      intrinsics: { fovYDeg: (2 * Math.atan(HEIGHT / (2 * FOCAL)) * 180) / Math.PI, width: WIDTH, height: HEIGHT, ...options.intrinsics },
    }))
    i++
  }
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, lines.join('\n') + '\n')
  await fs.writeFile(`${sessionDir}/session.json`, JSON.stringify({ sessionId: sessionDir.split('/').pop() }))
  return recorded
}

export interface FakeRefineOptions {
  /** True poses by keyframe file. */
  truth: ReadonlyMap<string, TruePose>
  /** What the solve says about a frame, in the capture's frame. The truth by default. */
  solve?: (file: string, truth: TruePose) => TruePose
  /** Triangulated observations of a frame in the final model. 200 by default. A frame with none keeps the pose it was given. */
  observations?: (file: string) => number
  points?: number
  reprojectionPx?: number
  focalPx?: number
  failOn?: { command: string; stderr?: string }
}

export interface FakeRefine {
  spawn: ColmapSpawn
  /** Every command line, as words. */
  calls: string[][]
  /** The pair list `matches_importer` was given, one `[name, name]` each. */
  pairs: Array<[string, string]>
  /** The text of the input model's `images.txt` and `cameras.txt`, as the first triangulation read it. */
  inputModel: { images: string; cameras: string } | null
}

const argOf = (args: readonly string[], name: string): string => args[args.indexOf(name) + 1]!

/** A camera-to-world pose (OpenGL axes) as `images.bin` holds it: world-to-camera, OpenCV axes. */
function stubImage(id: number, name: string, pose: TruePose, observations: number): StubImage {
  const cameraToWorld = pose.rotation.map((row) => [row[0]!, -row[1]!, -row[2]!]) as unknown as M3
  const worldToCamera = transpose(cameraToWorld)
  const t = mulVec(worldToCamera, pose.centre).map((v) => -v)
  return { id, q: [...rotationToQuat(worldToCamera)], t, cam: 1, name, observations }
}

function inSolverFrame(pose: TruePose): TruePose {
  const turned = mulVec(SOLVER.rotation as unknown as M3, pose.centre)
  return {
    centre: turned.map((v, i) => SOLVER.scale * v + SOLVER.translation[i]!) as V3,
    rotation: matMul(SOLVER.rotation as unknown as M3, pose.rotation),
  }
}

export function fakeRefineColmap(options: FakeRefineOptions): FakeRefine {
  const fake: FakeRefine = { calls: [], pairs: [], inputModel: null, spawn: async () => ({ code: 0, stderr: '' }) }
  let names: string[] = []
  fake.spawn = async (_bin, args) => {
    fake.calls.push([...args])
    const command = args[0]!
    if (options.failOn?.command === command) return { code: 1, stderr: options.failOn.stderr ?? `E ${command} failed` }

    if (command === 'feature_extractor') {
      names = (await fs.readFile(argOf(args, '--image_list_path'), 'utf8')).split('\n').filter(Boolean)
      const db = new DatabaseSync(argOf(args, '--database_path'))
      db.exec('CREATE TABLE images (image_id INTEGER PRIMARY KEY, name TEXT NOT NULL, camera_id INTEGER NOT NULL)')
      const insert = db.prepare('INSERT INTO images (image_id, name, camera_id) VALUES (?, ?, 1)')
      names.forEach((name, i) => insert.run(names.length - i, name))
      db.close()
    }
    if (command === 'matches_importer') {
      for (const line of (await fs.readFile(argOf(args, '--match_list_path'), 'utf8')).split('\n').filter(Boolean)) {
        fake.pairs.push(line.split(' ') as [string, string])
      }
    }
    // The first round's input is the text model of the recorded poses; later rounds read a binary one.
    if (command === 'point_triangulator' && fake.inputModel === null && argOf(args, '--input_path').endsWith('/recorded')) {
      const input = argOf(args, '--input_path')
      fake.inputModel = {
        images: await fs.readFile(`${input}/images.txt`, 'utf8'),
        cameras: await fs.readFile(`${input}/cameras.txt`, 'utf8'),
      }
    }
    if (command === 'bundle_adjuster') {
      const out = argOf(args, '--output_path')
      const images = names.map((name, i) => {
        const file = name.slice(name.indexOf('/') + 1)
        const truth = options.truth.get(file)!
        const solved = options.solve ? options.solve(file, truth) : truth
        return stubImage(names.length - i, name, inSolverFrame(solved), options.observations ? options.observations(file) : 200)
      })
      await fs.writeFile(`${out}/images.bin`, encodeImagesBin(images))
      await fs.writeFile(`${out}/cameras.bin`, encodeCamerasBin([{ id: 1, w: WIDTH, h: HEIGHT, params: [options.focalPx ?? FOCAL, WIDTH / 2, HEIGHT / 2, 0] }]))
      await fs.writeFile(`${out}/points3D.bin`, encodePoints3DBin(options.points ?? 400, options.reprojectionPx ?? 0.5))
    }
    return { code: 0, stderr: '' }
  }
  return fake
}
