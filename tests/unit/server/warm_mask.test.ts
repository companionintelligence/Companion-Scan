import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { WarmMask } from '../../../server/compute/warm_mask.ts'
import { whichPath } from '../../../server/exec_probe.ts'

const skip = process.platform === 'win32' || !await whichPath('python3')
const exited = (pid: number) => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })

// Real Python helper and child lifecycle, with an offline fixture in place of the GPU.
async function fixture(t: TestContext, idle?: number) {
  const cwd = process.cwd()
  const dir = await mkdtemp(join(tmpdir(), 'warm-masks-'))
  const worker = new WarmMask(idle)
  t.after(async () => {
    process.chdir(cwd)
    await worker.stop()
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(join(dir, 'bin'))
  await mkdir(join(dir, 'scripts'))
  await copyFile(new URL('../../../scripts/warm_mask_worker.py', import.meta.url), join(dir, 'scripts/warm_mask_worker.py'))
  process.chdir(dir)
  await writeFile('bin/mask-python', '#!/bin/sh\nexec python3 "$@"\n', { mode: 0o700 })
  await writeFile('scripts/torch.py', '')
  await writeFile('scripts/_torch_device.py', 'def resolve_mask_device(*args): return type("Device", (), {"is_cuda":False})')
  await writeFile('scripts/scan_tag_models.py', 'MASK_ENGINES = {"one", "two"}')
  await writeFile('scripts/grounded_sam2_worker.py', `
import os, time, json
def infer(args, labels, chosen, torch):
    assert args.raw_masks and not labels and args.scan_id is None
    print("startup noise", flush=True)
    if args.threshold == .8: return 1
    frames = [(args.session_dir / name).read_text() for name in args.frame]
    args.out.write_text(json.dumps([os.getpid(), args.engine, args.frame, args.threshold, frames]))
    if args.threshold == .9: time.sleep(30)
    return 0
`)
  const signal = AbortSignal.timeout(10_000)
  let index = 0
  async function batch(count: number) {
    // Like the service, reuse frame names but allocate a fresh directory and distinct bytes per batch.
    const root = 'jobs/sess-' + String(++index).padStart(6, '0') + '/sess-worker'
    await mkdir(root, { recursive: true })
    const names = Array.from({ length: count }, (_, i) => 'kf-' + i + '.jpg')
    const photos = names.map(name => root + '/' + name)
    await Promise.all(names.map((name, i) => writeFile(join(root, name), photos[i])))
    const read = async () => JSON.parse(await readFile(join(root, 'masks.json'), 'utf8'))
    const run = async (engine = 'one', threshold = .3) => {
      assert.equal(await worker.run(root, engine, names, threshold, signal), true)
      const [pid, ...rest] = await read()
      assert.deepEqual(rest, [engine, names, threshold, photos])
      return pid as number
    }
    return { root, names, read, run }
  }
  async function run(count: number, engine = 'one', threshold = .3) {
    const next = await batch(count)
    return next.run(engine, threshold)
  }
  return { worker, batch, run, signal }
}

test('one fixed model releases on switch, idle and abort', { skip, timeout: 15_000 }, async t => {
  const { worker, batch, run, signal } = await fixture(t, 300)
  const first = await run(1)
  assert.equal(await run(2, 'one', .4), first)
  const second = await run(1, 'two', .2)
  exited(first)
  assert.notEqual(second, first)
  await wait(500)
  exited(second)
  const third = await run(1, 'two')
  const { root, names, read } = await batch(1)
  await assert.rejects(worker.run(root, 'two', names, .9, AbortSignal.timeout(100)), { name: 'TimeoutError' })
  exited(third)
  // Unsupported helpers decline for cold fallback. An invalid name must never reach infer().
  await rm(join(root, 'masks.json'), { force: true })
  assert.equal(await worker.run(root, 'one', ['../kf-1.jpg'], .2, signal), false)
  await assert.rejects(read(), { code: 'ENOENT' })
})

test('16 unequal batches keep distinct frame contents and the 17th starts a fresh process',
  { skip, timeout: 15_000 }, async t => {
    const { run } = await fixture(t)
    const first = await run(16)
    for (let count = 15; count >= 1; count--) assert.equal(await run(count), first)
    exited(first)
    assert.notEqual(await run(16), first)
  })

test('a failed warm inference cannot return stale output and the next job restarts',
  { skip, timeout: 15_000 }, async t => {
    const { batch, worker, run, signal } = await fixture(t)
    const good = await batch(4)
    const first = await good.run()
    const original = await good.read()
    const failed = await batch(2)
    await assert.rejects(worker.run(failed.root, 'one', failed.names, .8, signal), /Fixed model unavailable/)
    exited(first)
    await assert.rejects(failed.read(), { code: 'ENOENT' })
    assert.notEqual(await run(2), first)
    assert.deepEqual(await good.read(), original)
    await assert.rejects(failed.read(), { code: 'ENOENT' })
  })
