// A cached dependency tree can be present even when postinstall never populated public/.
// Compare against the installed libraries so stale JS glue cannot pair with newer WASM.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function checkRuntimeAssets(root, outDir, includeInference) {
  function check(folder, source, name) {
    const relative = folder + '/' + name
    const expected = readFileSync(join(root, 'node_modules', source, name))
    const built = join(outDir, relative)
    try {
      if (expected.length && expected.equals(readFileSync(built))) return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    throw new Error('Missing or stale ' + relative + ' in the build. Run npm run postinstall at the repository root and rebuild.')
  }
  for (const file of ['draco_decoder.js', 'draco_wasm_wrapper.js', 'draco_decoder.wasm']) {
    check('draco', 'three/examples/jsm/libs/draco/gltf', file)
  }
  // The native shells deliberately strip the on-device model runtime.
  if (includeInference) {
    for (const suffix of ['mjs', 'wasm', 'jsep.mjs', 'jsep.wasm']) {
      check('ort', 'onnxruntime-web/dist', 'ort-wasm-simd-threaded.' + suffix)
    }
  }
}
