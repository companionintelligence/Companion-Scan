/**
 * The clean-up splat-finish can run before it writes the small files (server/splat/splat_clean.ts), on a made-up room:
 * walls, a thin floor lamp, a window with a garden behind it, and strays of each kind. Nothing here is a real scan.
 *
 * The first test runs the real, installed splat-transform (CPU only), so the flags the rules pass are checked against
 * what the tool does with them. The others stand in for it.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { cleanNote, type CleanCamera, splatCleanInputs, viewMask } from '../../../server/splat/splat_clean.ts'
import { runSplatFinish } from '../../../server/splat/splat_finish.ts'
import { parsePlyHeader, readPlyCentres } from '../../../server/splat/splat_ply_stats.ts'
import { poseToMatrix } from '../../../server/splat/splat_train_dataset.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import { startServer, waitForJob } from './server_core_harness.ts'

// ─── The made-up room ────────────────────────────────────────────────────

const PROPS = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3']

interface Blob {
  at: [number, number, number]
  /** Length along each axis, metres. */
  size?: [number, number, number]
  /** Raw (logit) opacity. */
  opacity?: number
}

/** `harmonics` adds nine zero columns, which make it a degree 1 splat: what a .sog compresses on a GPU. */
function ply(blobs: Blob[], harmonics = false): Uint8Array {
  const names = harmonics ? [...PROPS, ...Array.from({ length: 9 }, (_, i) => `f_rest_${i}`)] : PROPS
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${blobs.length}\n` +
    names.map((name) => `property float ${name}\n`).join('') + 'end_header\n'
  const body = new Float32Array(blobs.length * names.length)
  blobs.forEach(({ at, size = [0.08, 0.08, 0.008], opacity = 2 }, i) => {
    body.set([...at, 0.5, 0.2, 0.1, opacity, ...size.map(Math.log), 1, 0, 0, 0] as number[], i * names.length)
  })
  return Buffer.concat([Buffer.from(header), Buffer.from(body.buffer)])
}

const grid = (from: number, to: number, step = 0.2): number[] =>
  Array.from({ length: Math.round((to - from) / step) }, (_, i) => from + step * (i + 0.5))

/** A 4 x 2.6 x 3 m room, floor at y = 0, with a window in the back wall (z = -1.5). */
function walls(): Blob[] {
  const out: Blob[] = []
  for (const x of grid(-2, 2)) for (const z of grid(-1.5, 1.5)) out.push({ at: [x, 0, z] }, { at: [x, 2.6, z] })
  for (const z of grid(-1.5, 1.5)) for (const y of grid(0, 2.6)) out.push({ at: [-2, y, z] }, { at: [2, y, z] })
  for (const x of grid(-2, 2)) {
    for (const y of grid(0, 2.6)) {
      out.push({ at: [x, y, 1.5] })
      if (!(Math.abs(x) < 0.8 && y > 0.9 && y < 2)) out.push({ at: [x, y, -1.5] })
    }
  }
  return out
}

/** A 2.4 cm pole and a shade: the thin thing a voxel or size rule could eat. */
const lamp = (): Blob[] => [
  ...grid(0, 1.4, 0.02).map((y): Blob => ({ at: [1.35, y, 0.85], size: [0.012, 0.02, 0.012] })),
  ...grid(0, 2 * Math.PI, Math.PI / 12).flatMap((a) =>
    grid(1.4, 1.7, 0.05).map((y): Blob => ({ at: [1.35 + 0.17 * Math.cos(a), y, 0.85 + 0.17 * Math.sin(a)], size: [0.05, 0.05, 0.005] }))
  ),
]

/** What is seen through the window: a garden 2 m beyond the wall, and hills 7 m beyond it. */
const garden = (): Blob[] =>
  [-3.5, -8.5].flatMap((z) => grid(-0.8, 0.8).flatMap((x) => grid(0.9, 1.9).map((y): Blob => ({ at: [x, y, z] }))))

/** Strays, by the rule that should take them. */
const STRAYS = {
  nonFinite: [{ at: [NaN, 1, 0] }] as Blob[],
  faint: grid(-1, 1, 0.1).map((x): Blob => ({ at: [x, 1.2, 0.3], opacity: -4 })),
  oversized: [{ at: [0.2, 1.3, 0.1], size: [3, 0.02, 0.02] }] as Blob[],
  // Where the person stood: every camera has it behind, so no picture ever showed it.
  unseen: [{ at: [0, 1.4, 0] }, { at: [0.02, 1.43, -0.01] }, { at: [-0.02, 1.37, 0.02] }, { at: [0.01, 1.35, 0.01] }] as Blob[],
}
/** A stray under the floor, within reach of cameras that look down. Nothing is occluded, so the rule counts it seen. */
const HIDDEN_STRAY: Blob = { at: [0.3, -0.6, 0.2] }

const room = (): Blob[] => [...walls(), ...lamp(), ...garden()]

// ─── The walk ─────────────────────────────────────────────────────────────

const LENS = { fx: 415.7, fy: 415.7, cx: 320, cy: 240, width: 640, height: 480 }

/** Cameras turning on the spot near the middle of the room, at four tilts. */
const POSES = [-62, -25, 25, 62].flatMap((pitch) =>
  Array.from({ length: 16 }, (_, i) => {
    const yaw = (i / 16) * 2 * Math.PI, half = (pitch * Math.PI) / 360
    const [sy, cy, sp, cp] = [Math.sin(yaw / 2), Math.cos(yaw / 2), Math.sin(half), Math.cos(half)]
    return {
      position: { x: -0.1 * Math.sin(yaw), y: 1.4, z: -0.1 * Math.cos(yaw) },
      rotation: { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp },
    }
  })
)

/** The session folder of a Brush run over the walk: its frames' records, and the dataset built from them. */
async function writeCapture(sessionDir: string) {
  await fs.mkdir(join(sessionDir, 'brush-dataset'), { recursive: true })
  await fs.writeFile(join(sessionDir, 'keyframes.jsonl'), POSES.map((pose, index) =>
    JSON.stringify({ index, file: `kf-${String(index).padStart(5, '0')}.jpg`, pose, intrinsics: LENS, scaleMode: 'native-metric' })
  ).join('\n'))
  await fs.writeFile(join(sessionDir, 'brush-dataset', 'transforms.json'), JSON.stringify({
    camera_model: 'PERSPECTIVE',
    frames: POSES.map((pose, i) => ({
      file_path: `images/${i}.jpg`, transform_matrix: poseToMatrix(pose),
      fl_x: LENS.fx, fl_y: LENS.fy, cx: LENS.cx, cy: LENS.cy, w: LENS.width, h: LENS.height,
    })),
  }))
}

async function session(t: TestContext, blobs: Blob[], harmonics = false) {
  const root = await makeTempDir({ prefix: 'splat-clean-test-' })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const sessionDir = join(root, 'session')
  await writeCapture(sessionDir)
  const splatPlyPath = join(root, 'scan.splat.ply')
  await fs.writeFile(splatPlyPath, ply(blobs, harmonics))
  return {
    root,
    sessionDir,
    paths: {
      splatPlyPath,
      outputSogPath: join(root, 'scan.sog'),
      outputCompressedPlyPath: join(root, 'scan.compressed.ply'),
      manifestPath: join(root, 'scan.splat-finish.manifest.json'),
    },
  }
}

const BRUSH = { status: 'ok', tool: 'brush', poseFrame: 'capture', frameCount: POSES.length } as const

/** Sets SPLAT_FINISH_GPU for one test, whatever this machine's environment says. Unset is "auto". */
function gpuSetting(t: TestContext, value: string | undefined) {
  const before = process.env.SPLAT_FINISH_GPU
  const set = (to: string | undefined) => {
    if (to === undefined) delete process.env.SPLAT_FINISH_GPU
    else process.env.SPLAT_FINISH_GPU = to
  }
  set(value)
  t.after(() => set(before))
}

/** A splat-transform that does nothing but copy its input to its output, and records what it was asked. */
function copyingTool(fail?: (args: string[]) => boolean) {
  const calls: string[][] = []
  const spawn = async (_bin: string, args: string[]) => {
    calls.push(args.slice(1))
    if (fail?.(args)) return { code: 1, stderr: 'no such luck' }
    await fs.copyFile(args.slice(1).find((a) => a.endsWith('.ply'))!, args.at(-1)!)
    return { code: 0, stderr: '' }
  }
  return { spawn, calls }
}

/** A `copyingTool` that also answers `-L` with this list of adapters. */
function listingTool(listing: string) {
  const tool = copyingTool()
  const spawn = async (bin: string, args: string[]) => {
    if (args[1] !== '-L') return tool.spawn(bin, args)
    tool.calls.push(args.slice(1))
    return { code: 0, stderr: '', stdout: listing }
  }
  return { spawn, calls: tool.calls }
}

/** The positions in a PLY file, as strings to compare as a set. */
async function positions(path: string): Promise<Set<string>> {
  const { xyz } = readPlyCentres(await fs.readFile(path))!
  return new Set(Array.from({ length: xyz.length / 3 }, (_, i) => [0, 1, 2].map((a) => xyz[i * 3 + a]!.toFixed(3)).join()))
}
const key = (b: Blob) => b.at.map((v) => Math.fround(v).toFixed(3)).join()

// ─── The run ──────────────────────────────────────────────────────────────

test('the strays go from the small files and the room, the lamp and the window stay; the trained splat is not written', async (t) => {
  gpuSetting(t, 'cpu')
  const strays = Object.values(STRAYS).flat()
  const blobs = [...room(), HIDDEN_STRAY, ...strays]
  const { sessionDir, paths } = await session(t, blobs)
  const trained = await fs.readFile(paths.splatPlyPath)

  const result = await runSplatFinish({ ...paths, clean: await splatCleanInputs({ train: BRUSH, sessionDir }) })

  assert.equal(result.status, 'ok', result.log)
  const report = result.manifest.clean!
  assert.equal(report.status, 'ok', report.error ?? report.status)
  assert.deepEqual(
    Object.fromEntries(Object.entries(report.rules!).map(([name, rule]) => [name, rule.removed])),
    { nonFinite: 1, faint: STRAYS.faint.length, oversized: 1, unseen: STRAYS.unseen.length, floaters: 0 },
  )
  assert.match(report.rules!.floaters!.skipped!, /SPLAT_FINISH_GPU/)
  assert.equal(report.metres, true)
  assert.equal(report.cameraCount, POSES.length)
  assert.equal(report.inputCount, blobs.length)
  assert.equal(report.outputCount, blobs.length - strays.length)
  assert.equal(result.manifest.gaussianCount, blobs.length, 'the manifest still counts the trained splat')

  assert.deepEqual(await fs.readFile(paths.splatPlyPath), trained)
  const compressed = (await fs.readFile(paths.outputCompressedPlyPath)).subarray(0, 4096).toString()
  assert.equal(Number(/element vertex (\d+)/.exec(compressed)![1]), report.outputCount)
  assert.equal(JSON.parse(await fs.readFile(paths.manifestPath, 'utf8')).clean.outputCount, report.outputCount)
})

test('the copy the small files are made from holds every part of the room, and is gone afterwards', async (t) => {
  gpuSetting(t, 'cpu')
  const blobs = [...room(), ...STRAYS.unseen]
  const { sessionDir, paths } = await session(t, blobs)
  // The tool copies, so only the three-camera rule acts, and what reaches the compressed leg is its copy itself.
  const { spawn, calls } = copyingTool()

  const result = await runSplatFinish({ ...paths, _spawn: spawn, clean: await splatCleanInputs({ train: BRUSH, sessionDir }) })

  assert.equal(result.manifest.clean!.rules!.unseen!.removed, STRAYS.unseen.length)
  const kept = await positions(paths.outputCompressedPlyPath)
  for (const blob of room()) assert.ok(kept.has(key(blob)), `lost ${key(blob)}`)
  for (const stray of STRAYS.unseen) assert.ok(!kept.has(key(stray)), `kept ${key(stray)}`)
  const legInput = calls.at(-1)!.at(-2)!
  assert.notEqual(legInput, paths.splatPlyPath)
  await assert.rejects(fs.stat(legInput), 'the copy is removed once the legs have run')
})

test('a rule that would take more than a quarter of the splat is left unapplied', async (t) => {
  gpuSetting(t, 'cpu')
  const { sessionDir, paths } = await session(t, room())
  const inputs = await splatCleanInputs({ train: BRUSH, sessionDir })
  // Cameras that only ever saw one way: as a frame or a unit that does not match would look.
  const cameras = (inputs.cameras as CleanCamera[]).filter((c) => c.back[0] < -0.8)
  assert.ok(cameras.length >= 3)

  const result = await runSplatFinish({ ...paths, _spawn: copyingTool().spawn, clean: { ...inputs, cameras } })

  const unseen = result.manifest.clean!.rules!.unseen!
  assert.equal(unseen.removed, 0)
  assert.match(unseen.skipped!, /would have removed \d+ of \d+ blobs/)
  assert.equal(result.manifest.clean!.outputCount, room().length)
})

test('a tool that fails costs the clean-up, not the finish: the small files are made from the trained splat', async (t) => {
  gpuSetting(t, 'cpu')
  const { sessionDir, paths } = await session(t, room())
  const { spawn, calls } = copyingTool((args) => args.includes('-N'))

  const result = await runSplatFinish({ ...paths, _spawn: spawn, clean: await splatCleanInputs({ train: BRUSH, sessionDir }) })

  assert.equal(result.status, 'ok')
  assert.equal(result.manifest.clean!.status, 'error')
  assert.match(result.manifest.clean!.error!, /nonFinite.*exited 1.*no such luck/)
  assert.equal(calls.at(-1)!.at(-2), paths.splatPlyPath)
  assert.match(cleanNote(result.manifest.clean), /did not run/)
})

test('the floater filter runs only on a GPU, and its failure costs that rule alone', async (t) => {
  gpuSetting(t, 'cpu')
  const { sessionDir, paths } = await session(t, [...room(), ...STRAYS.unseen])
  const inputs = await splatCleanInputs({ train: BRUSH, sessionDir })

  const named = copyingTool()
  await runSplatFinish({ ...paths, gpu: '0', _spawn: named.spawn, clean: inputs })
  const floaters = named.calls.find((args) => args.includes('-G'))!
  assert.deepEqual([floaters[0], floaters[1], floaters.at(-3), floaters.at(-2)], ['-g', '0', '-G', '0.05,0.3,0.03'])

  const failing = copyingTool((args) => args.includes('-G'))
  const result = await runSplatFinish({ ...paths, gpu: '0', _spawn: failing.spawn, clean: inputs })
  const report = result.manifest.clean!
  assert.equal(report.status, 'ok')
  assert.match(report.rules!.floaters!.skipped!, /exited 1/)
  assert.equal(report.rules!.unseen!.removed, STRAYS.unseen.length, 'the other rules still count')
  assert.equal(report.outputCount, room().length)

  const cpu = copyingTool()
  await runSplatFinish({ ...paths, gpu: 'cpu', _spawn: cpu.spawn, clean: inputs })
  assert.ok(!cpu.calls.some((args) => args.includes('-G')))
})

test('on "auto" the floater filter and the .sog share the first GPU listed, looked for once', async (t) => {
  gpuSetting(t, undefined)
  const { sessionDir, paths } = await session(t, [...room(), ...STRAYS.unseen], true)
  const inputs = await splatCleanInputs({ train: BRUSH, sessionDir })
  const adapterOf = (args: string[]) => args[args.indexOf('-g') + 1]

  const listed = listingTool('[0] llvmpipe (LLVM 19)\n[1] Test GPU\n')
  const result = await runSplatFinish({ ...paths, _spawn: listed.spawn, clean: inputs })
  assert.equal(result.status, 'ok', result.log)
  assert.equal(listed.calls.filter((args) => args[0] === '-L').length, 1)
  const floaters = listed.calls.find((args) => args.includes('-G'))!
  const sog = listed.calls.find((args) => args.at(-1) === paths.outputSogPath)!
  assert.deepEqual([adapterOf(floaters), adapterOf(sog)], ['1', '1'])
  assert.notEqual(sog.at(-2), paths.splatPlyPath, 'the .sog is made from the cleaned copy')

  const none = listingTool('')
  const without = await runSplatFinish({ ...paths, _spawn: none.spawn, clean: inputs })
  assert.match(without.manifest.clean!.rules!.floaters!.skipped!, /none was found/)
  assert.ok(!none.calls.some((args) => args.includes('-G')))
})

test("the CPU's .sog limit is counted on the cleaned splat", async (t) => {
  gpuSetting(t, 'cpu')
  const faint = Array.from({ length: 200 }, (): Blob => ({ at: [0, 0, 1], opacity: -4 }))
  const finish = async (solidCount: number) => {
    const solid = Array.from({ length: solidCount }, (_, i): Blob => ({ at: [(i % 100) * 0.05, Math.floor(i / 100) * 0.05, 0] }))
    const { paths } = await session(t, [...solid, ...faint], true)
    // Only the faint rule takes anything out; every other call copies.
    const tool = copyingTool()
    const spawn = async (bin: string, args: string[]) => {
      if (!args.includes('opacity_raw,gte,-3.5')) return tool.spawn(bin, args)
      await fs.writeFile(args.at(-1)!, ply(solid, true))
      return { code: 0, stderr: '' }
    }
    const clean = { cameras: { skipped: 'no cameras here' }, metres: false, backgroundCount: 0 }
    const result = await runSplatFinish({ ...paths, _spawn: spawn, clean })
    assert.equal(result.status, 'ok', result.log)
    assert.equal(result.manifest.clean!.outputCount, solidCount)
    return result.manifest.legs!.sog
  }

  assert.equal((await finish(29_900)).status, 'ok', '30,100 trained, 29,900 after cleaning')
  const left = await finish(30_050)
  assert.equal(left.status, 'skipped')
  assert.match(left.reason!, /30,050 splats/)
})

test('the background SplatKit bakes into the end of its PLY is not touched; without its count, no rule that could reach it runs', async (t) => {
  gpuSetting(t, 'cpu')
  // SplatKit writes its PLY turned 180° about Z from the frame the cameras are recorded in.
  const turned = (b: Blob): Blob => ({ ...b, at: [-b.at[0], -b.at[1], b.at[2]] })
  const sphere = grid(0, 2 * Math.PI, Math.PI / 20).flatMap((a) =>
    [-30, 0, 30].map((y): Blob => ({ at: [40 * Math.cos(a), y, 40 * Math.sin(a)], size: [4, 4, 0.4], opacity: 2.2 }))
  )
  const blobs = [...[...room(), ...STRAYS.unseen].map(turned), ...sphere]
  const { sessionDir, paths } = await session(t, blobs)
  const train = { status: 'ok', tool: 'splatkit', poseFrame: 'capture', backgroundCount: sphere.length }
  const { spawn } = copyingTool()

  const result = await runSplatFinish({ ...paths, _spawn: spawn, clean: await splatCleanInputs({ train, sessionDir }) })

  const report = result.manifest.clean!
  assert.equal(report.backgroundCount, sphere.length)
  assert.equal(report.rules!.unseen!.removed, STRAYS.unseen.length, 'the cameras are turned as the PLY is')
  assert.equal(report.outputCount, blobs.length - STRAYS.unseen.length)
  const written = readPlyCentres(await fs.readFile(paths.outputCompressedPlyPath))!.xyz
  assert.deepEqual(
    Array.from(written.subarray(written.length - sphere.length * 3)),
    Array.from(readPlyCentres(ply(sphere))!.xyz),
  )

  const old = await runSplatFinish({ ...paths, _spawn: spawn, clean: await splatCleanInputs({ train: { ...train, backgroundCount: undefined }, sessionDir }) })
  for (const name of ['oversized', 'unseen', 'floaters'] as const) {
    assert.match(old.manifest.clean!.rules![name]!.skipped!, /background/, name)
  }
  assert.equal(old.manifest.clean!.outputCount, blobs.length)
})

// ─── What the rules are told ──────────────────────────────────────────────

test('lengths are used only where the splat is known to be in metres', async (t) => {
  const { sessionDir } = await session(t, room())
  const metres = async (train: Parameters<typeof splatCleanInputs>[0]['train'], extra = {}) =>
    (await splatCleanInputs({ train, sessionDir, ...extra })).metres
  assert.equal(await metres(BRUSH), true)
  assert.equal(await metres({ ...BRUSH, poseFrame: 'solver' }), false, 'a pose solver\'s unit is its own')
  assert.equal(await metres(BRUSH, { scaleKind: 'arbitrary' }), false, 'the scan\'s calibration decides')
  assert.equal(await metres(null), false)
})

test('cameras come from what the trainer was given, or the reason there are none', async (t) => {
  const { sessionDir } = await session(t, room())
  const cameras = async (train: Parameters<typeof splatCleanInputs>[0]['train']) =>
    (await splatCleanInputs({ train, sessionDir })).cameras
  assert.equal((await cameras(BRUSH) as CleanCamera[]).length, POSES.length)
  assert.match(((await cameras({ ...BRUSH, frameCount: 3 })) as { skipped: string }).skipped, /trained on 3/)
  assert.match(((await cameras({ ...BRUSH, tool: 'spirula' })) as { skipped: string }).skipped, /spirula/)
  assert.match(((await cameras({ ...BRUSH, status: 'error' })) as { skipped: string }).skipped, /no finished/)
  const splatkit = await cameras({ ...BRUSH, tool: 'splatkit' }) as CleanCamera[]
  const brush = await cameras(BRUSH) as CleanCamera[]
  assert.deepEqual(splatkit[0]!.centre, [-brush[0]!.centre[0], -brush[0]!.centre[1], brush[0]!.centre[2]])
})

test('a blob is kept when three cameras have its centre in their picture, however far, and from 0.1 m in metres', async () => {
  const camera: CleanCamera = { centre: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], back: [0, 0, 1], fx: 0.65, fy: 0.87, cx: 0.5, cy: 0.5 }
  const points = [
    [0, 0, -2], // ahead
    [0, 0, 2], // behind
    [1.6, 0, -2], // off the side of the picture
    [0, 1.2, -2], // above it
    [0, 0, -0.05], // against the lens
    [0, 0, -70], // far: a view through a window can be any distance off
  ]
  const xyz = Float64Array.from(points.flat())
  assert.deepEqual([...await viewMask(xyz, [camera, camera, camera], true)], [1, 0, 0, 0, 0, 1])
  assert.deepEqual([...await viewMask(xyz, [camera, camera, camera], false)], [1, 0, 0, 0, 1, 1])
  assert.deepEqual([...await viewMask(xyz, [camera, camera], true)], [0, 0, 0, 0, 0, 0], 'two cameras are not enough')
})

// ─── The job ──────────────────────────────────────────────────────────────

/** The smallest valid GLB: a header and an asset-only JSON chunk. */
function glb(): Uint8Array {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }).padEnd(28))
  const head = new Uint32Array([0x46546C67, 2, 20 + json.length, json.length, 0x4E4F534A])
  return Buffer.concat([Buffer.from(head.buffer), json])
}

for (const [setting, cleans] of [['1', true], ['', false]] as const) {
  test(`the splat-finish job ${cleans ? 'cleans and says what it removed with SPLAT_FINISH_CLEAN=1' : 'leaves the splat whole unless asked'}`, async () => {
    const sessionId = 'sess-clean'
    const base = '1700000000004_clean'
    const blobs = [...room(), ...STRAYS.unseen]
    // On the CPU, so that what the job removes does not depend on this machine's GPU.
    const server = await startServer({ SPLAT_FINISH_CLEAN: setting, SPLAT_FINISH_GPU: 'cpu' }, async ({ scansDir, sessionsDir }) => {
      await writeCapture(`${sessionsDir}/${sessionId}`)
      await fs.writeFile(`${sessionsDir}/${sessionId}/session.json`, JSON.stringify({ sessionId, glbFilename: `${base}.glb` }))
      await fs.writeFile(`${scansDir}/${base}.glb`, glb())
      await fs.writeFile(`${scansDir}/${base}.json`, JSON.stringify({ sessionId }))
      await fs.writeFile(`${scansDir}/${base}.splat.ply`, ply(blobs))
      await fs.writeFile(`${scansDir}/${base}.splat-train.manifest.json`, JSON.stringify(BRUSH))
    })
    try {
      const queued = await server.post('/worlds/default/jobs', { type: 'splat-finish', scanId: scanIdFor(`${base}.glb`) })
      assert.equal(queued.status, 202, `${queued.text}\n${server.log()}`)
      const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { timeoutMs: 120_000 })
      assert.equal(job.status, 'completed', `${job.error}\n${server.log()}`)
      const manifest = JSON.parse(await fs.readFile(`${server.scansDir}/${base}.splat-finish.manifest.json`, 'utf8'))
      if (cleans) {
        assert.equal(manifest.clean.rules.unseen.removed, STRAYS.unseen.length)
        assert.match(job.result!, new RegExp(`Clean-up removed ${STRAYS.unseen.length} of`))
      } else {
        assert.equal(manifest.clean, undefined)
        assert.doesNotMatch(job.result!, /Clean-up/)
      }
    } finally {
      await server.stop()
    }
  })
}
