import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkRuntimeAssets } from '../../../scripts/lib/check-runtime-assets.mjs'

test('a shell requires matching Draco files and the browser also requires the inference runtime', t => {
  const root = mkdtempSync(join(tmpdir(), 'scan-output-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, 'dist')
  function stage(source: string, target: string, files: string[]) {
    for (const dir of [join(root, 'node_modules', source), join(out, target)]) {
      mkdirSync(dir, { recursive: true })
      for (const file of files) writeFileSync(join(dir, file), file)
    }
  }
  stage('three/examples/jsm/libs/draco/gltf', 'draco', ['draco_decoder.js', 'draco_wasm_wrapper.js', 'draco_decoder.wasm'])
  checkRuntimeAssets(root, out, false)
  stage('onnxruntime-web/dist', 'ort', ['wasm', 'mjs', 'jsep.wasm', 'jsep.mjs'].map(s => 'ort-wasm-simd-threaded.' + s))
  const runtime = join(out, 'ort/ort-wasm-simd-threaded.wasm')
  rmSync(runtime)
  assert.throws(() => checkRuntimeAssets(root, out, true), /ort.*postinstall/)
  writeFileSync(runtime, 'ort-wasm-simd-threaded.wasm')
  checkRuntimeAssets(root, out, true)
  writeFileSync(join(out, 'ort/ort-wasm-simd-threaded.jsep.mjs'), 'stale')
  assert.throws(() => checkRuntimeAssets(root, out, true), /jsep.mjs/)
  rmSync(join(out, 'draco/draco_decoder.wasm'))
  for (const browser of [true, false]) assert.throws(() => checkRuntimeAssets(root, out, browser), /draco_decoder.wasm/)
})
