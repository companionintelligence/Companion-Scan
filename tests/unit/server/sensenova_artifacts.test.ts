import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { runSenseNovaVision, type SenseNovaTask } from '../../../server/sensenova_vision.ts'
import { validateSenseOutputs } from '../../../server/sensenova_artifacts.ts'

async function temp(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), 'sense-artifacts-'))
  t.after(() => fs.rm(root, { force: true, recursive: true }))
  return root
}

function map() {
  return sharp(Buffer.from([0, 25, 50, 180]), { raw: { width: 2, height: 2, channels: 1 } })
    .png()
    .toBuffer()
}

function points() {
  const header = "{'descr': '<f4', 'fortran_order': False, 'shape': (2, 2, 2, 3), }".padEnd(117) + '\n'
  const result = Buffer.alloc(128 + 2 * 2 * 2 * 3 * 4)
  result.write('934e554d50590100', 'hex')
  result.writeUInt16LE(header.length, 8)
  result.write(header, 10)
  for (let i = 128; i < result.length; i += 4) result.writeFloatLE(i / 100, i)
  return result
}

test('SenseNova accepts raw task formats and refuses empty, malformed and preview outputs', async (t) => {
  const root = await temp(t)
  const inputs = ['a', 'b'].map((file) => ({ file, sha256: 'test' }))
  const png = await map()
  const cases: [SenseNovaTask, string, Buffer | string, Buffer | string][] = [
    ['depth', 'raw.png', png, png.subarray(0, 12)],
    ['pan_seg', 'raw.png', png, 'dummy'],
    [
      'normal',
      'raw.png',
      png,
      await sharp({ create: { width: 10, height: 10, channels: 3, background: 'white' } })
        .png()
        .toBuffer(),
    ],
    [
      'camera_pose',
      'result_pose.json',
      JSON.stringify({ rotation: [[0, 0, 0, 1]], translation: [[1, 2, 3]] }),
      JSON.stringify({ rotation: [[0, 0, 0, 0]], translation: [[0, 0, 0]] }),
    ],
    [
      'bbox_detection',
      'result.txt',
      '<p>chair</p><bbox>[0,0.2,0.3,0.4]</bbox>',
      '<p>chair</p><bbox>[0,0.2,0,0.4]</bbox>',
    ],
    ['recon3d', 'result_pts3d.npy', points(), points().subarray(0, 140)],
  ]
  for (const [task, file, valid, invalid] of cases) {
    const dir = join(root, task)
    await fs.mkdir(join(dir, 'vis'), { recursive: true })
    await fs.writeFile(join(dir, 'vis', 'preview.png'), png)
    await fs.writeFile(join(dir, 'result_prompt.txt'), '<p>chair</p><bbox>[0,0.2,0.3,0.4]</bbox>')
    const validate = () => validateSenseOutputs(task, root, inputs)
    await assert.rejects(validate, /produced no valid/)
    const raw = join(dir, file)
    for (const bad of ['', invalid]) {
      await fs.writeFile(raw, bad)
      await assert.rejects(validate)
    }
    await fs.writeFile(raw, valid)
    const result = await validate()
    assert.deepEqual(result.files, [raw])
    assert.deepEqual(result.evidence.outputs, [
      { file, bytes: valid.length, sha256: createHash('sha256').update(valid).digest('hex') },
    ])
  }
})

test(
  'SenseNova isolates repeated runs, hashes exact inputs, and rejects a changed keyframe',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await temp(t)
    const sessionDir = join(root, 'session'),
      outputDir = join(root, 'out')
    const launcher = join(root, 'scripts', 'run_sensenova_vision.sh')
    await fs.mkdir(join(root, 'scripts'))
    await fs.mkdir(sessionDir)
    const image = join(sessionDir, 'kf-00001.jpg')
    await fs.writeFile(image, 'before')
    await fs.writeFile(join(root, 'raw.png'), await map())
    const run = async (script: string) => {
      await fs.writeFile(launcher, script)
      return runSenseNovaVision({
        sessionDir,
        outputDir,
        task: 'depth',
        repoDir: root,
        modelPath: root,
        bashBin: 'bash',
      })
    }
    const success = 'mkdir -p "$8/$2"; cp raw.png "$8/$2/result.png"'
    const result = await run(success)
  assert.equal(result.status, 'ok', result.error ?? result.remediation ?? 'missing output')
    assert.deepEqual(result.evidence?.inputs, [
      { file: 'kf-00001.jpg', sha256: createHash('sha256').update('before').digest('hex') },
    ])
    assert.equal(result.evidence?.outputs[0]?.file, 'result.png')
    const stale = await run('exit 0')
    assert.equal(stale.status, 'error')
    assert.equal(stale.evidence, undefined)
    assert.deepEqual(stale.files, [])
    const swapped = await run(success + '; echo other > "$4"')
    assert.equal(swapped.status, 'error')
    assert.match(swapped.error ?? '', /keyframes changed/)
    const symlink = await run('mkdir -p "$8/$2"; ln -s "$PWD/raw.png" "$8/$2/result.png"')
    assert.equal(symlink.status, 'error')
    assert.equal((await fs.readdir(outputDir)).length, 1)
    await fs.access(result.files[0]!)
  },
)
