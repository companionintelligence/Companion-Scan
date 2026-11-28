/**
 * The `.sog` splat-finish produces must be one the shipped viewer decodes.
 *
 * The two sides are separate dependencies: @playcanvas/splat-transform writes
 * the bundle and @sparkjsdev/spark reads it. splat-transform 3.11.0 added a SOG
 * version 3, its new default, with `--sog-version` to ask for an older one.
 * Earlier releases have no such option, so `buildSogArgs` can only pass it once
 * the locked splat-transform is 3.11.0 or later.
 *
 * Unlike splat_finish.test.ts this runs the real, installed CLI (CPU only), so
 * an upgrade of either package is checked against what is actually written.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { getSplatFileType, isPcSogs, SplatFileType } from '@sparkjsdev/spark'
import { runSplatFinish } from '../../../server/splat/splat_finish.ts'
import { makeTempDir } from '../../../server/fs_util.ts'

/**
 * SOG `meta.json` versions each Spark release reads. Add a release only after
 * checking its decoder: a version it does not know can load wrongly without an
 * error, as well as not at all.
 */
const SOG_VERSIONS_SPARK_DECODES: Record<string, number[]> = {
  '2.1.0': [2],
}

const repoFile = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url))
const readJson = async (path: string) => JSON.parse(await fs.readFile(repoFile(path), 'utf8'))

/** A small valid INRIA 3DGS PLY, SH degree 0. */
function splatPly(count: number): Uint8Array {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2',
    'rot_0', 'rot_1', 'rot_2', 'rot_3']
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\n` +
    props.map((name) => `property float ${name}\n`).join('') + 'end_header\n'
  const body = new Float32Array(count * props.length)
  for (let i = 0; i < count; i++) {
    const t = i / count
    body.set([t, 1 - t, (i % 7) / 7, t, 0.5, 1 - t, 2, -4 + t, -4, -4, 1, 0, 0, 0], i * props.length)
  }
  return Buffer.concat([Buffer.from(header), Buffer.from(body.buffer)])
}

/** One file out of a ZIP, found through its central directory. */
function zipEntry(zip: Buffer, name: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'the .sog is a ZIP bundle')
  let at = zip.readUInt32LE(end + 16)
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28)
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const method = zip.readUInt16LE(at + 10)
      const size = zip.readUInt32LE(at + 20)
      const local = zip.readUInt32LE(at + 42)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + size)
      assert.ok(method === 0 || method === 8, `unexpected ZIP method ${method}`)
      return method === 0 ? data : inflateRawSync(data)
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  assert.fail(`${name} is not in the .sog`)
}

test('the .sog splat-finish writes has a meta version the shipped Spark decodes', async () => {
  const lock = await readJson('package-lock.json')
  const spark: string = lock.packages['node_modules/@sparkjsdev/spark'].version
  assert.equal((await readJson('node_modules/@sparkjsdev/spark/package.json')).version, spark,
    'the installed Spark is the locked one')
  assert.equal(
    (await readJson('node_modules/@playcanvas/splat-transform/package.json')).version,
    lock.packages['node_modules/@playcanvas/splat-transform'].version,
    'the installed splat-transform is the locked one',
  )
  const decodable = SOG_VERSIONS_SPARK_DECODES[spark]
  assert.ok(decodable, `Spark ${spark} is not listed: check which SOG versions it decodes and add it here`)

  const tmp = await makeTempDir({ prefix: 'splat-sog-version-' })
  try {
    await fs.writeFile(`${tmp}/scan.splat.ply`, splatPly(512))
    const result = await runSplatFinish({
      splatPlyPath: `${tmp}/scan.splat.ply`,
      outputSogPath: `${tmp}/scan.sog`,
      outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
      // This checkout's CLI and this node, whatever SPLAT_* the environment sets.
      cliPath: repoFile('node_modules/@playcanvas/splat-transform/bin/cli.mjs'),
      nodeBin: process.execPath,
      gpu: 'cpu',
      iterations: 1,
    })
    assert.equal(result.status, 'ok', result.log)

    const sog = await fs.readFile(`${tmp}/scan.sog`)
    const meta = zipEntry(sog, 'meta.json').toString('utf8')
    const { version } = JSON.parse(meta) as { version?: number }
    assert.ok(
      version !== undefined && decodable.includes(version),
      `splat-transform wrote SOG version ${version}; Spark ${spark} decodes ${decodable.join(', ')}`,
    )
    // The shipped decoder's own recognition of the metadata and of the bundle.
    assert.equal(isPcSogs(meta), true)
    assert.equal(getSplatFileType(new Uint8Array(sog)), SplatFileType.PCSOGSZIP)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
