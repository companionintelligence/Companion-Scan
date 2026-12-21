import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { WarmMask } from '../../../server/compute/warm_mask.ts'

// Real Python helper and child lifecycle, with an offline fixture in place of the GPU.
test('one fixed model serves independent batches and releases on switch, idle and abort',
  { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
    const cwd = process.cwd()
    const dir = await mkdtemp(join(tmpdir(), 'warm-masks-'))
    const worker = new WarmMask(300)
    t.after(async () => {
      process.chdir(cwd)
      await worker.stop()
      await rm(dir, { recursive: true, force: true })
    })
    await mkdir(join(dir, 'bin'))
    await mkdir(join(dir, 'scripts'))
    await copyFile(new URL('../../../scripts/warm_mask_worker.py', import.meta.url), join(dir, 'scripts/warm_mask_worker.py'))
    process.chdir(dir)
    const root = 'jobs/sess-ABC123/sess-worker'
    await mkdir(root, { recursive: true })
    await writeFile('bin/mask-python', '#!/bin/sh\nexec python3 "$@"\n', { mode: 0o700 })
    await writeFile('scripts/torch.py', '')
    await writeFile('scripts/_torch_device.py', 'def resolve_mask_device(*args): return type("Device", (), {"is_cuda":False})')
    await writeFile('scripts/scan_tag_models.py', 'MASK_ENGINES = {"one", "two"}')
    await writeFile('scripts/grounded_sam2_worker.py', `
import os, time, json
def infer(args, labels, chosen, torch):
    assert args.raw_masks and not labels and args.scan_id is None
    print("startup noise", flush=True)
    args.out.write_text(json.dumps([os.getpid(), args.engine, args.frame, args.threshold]))
    if args.threshold == .9: time.sleep(30)
    return 0
`)
    const signal = AbortSignal.timeout(10_000)
    const read = async () => JSON.parse(await readFile(join(root, 'masks.json'), 'utf8'))
    const run = async (engine: string, frame: string, threshold: number) => {
      assert.equal(await worker.run(root, engine, [frame], threshold, signal), true)
      const [pid, ...rest] = await read()
      assert.deepEqual(rest, [engine, [frame], threshold])
      return pid
    }
    const exited = (pid: number) => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    const first = await run('one', 'kf-1.jpg', .3)
    await rm(join(root, 'masks.json'))
    assert.equal(await run('one', 'kf-2.jpg', .4), first)
    const second = await run('two', 'kf-3.jpg', .2)
    exited(first)
    assert.notEqual(second, first)
    await wait(500)
    exited(second)
    const third = await run('two', 'kf-4.jpg', .3)
    await assert.rejects(worker.run(root, 'two', ['kf-5.jpg'], .9, AbortSignal.timeout(100)), { name: 'TimeoutError' })
    exited(third)
    // Unsupported helpers decline for cold fallback. An invalid name must never reach infer().
    await rm(join(root, 'masks.json'))
    assert.equal(await worker.run(root, 'one', ['../kf-1.jpg'], .2, signal), false)
    await assert.rejects(read(), { code: 'ENOENT' })
  })
