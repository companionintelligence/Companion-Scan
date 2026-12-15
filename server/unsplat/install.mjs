// Runs only on explicit setup. This same file travels with a download so the tools can be installed on the
// Blender machine instead. No checkout, agent, sample scene or server-supplied path is ever executed here.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export const revision = 'dbffbe4878eed90f3f2655362b10a21e1abb923e'
const files = {
  'LICENSE': '50de1e4480810956d6ebddf711a56a4eaf8301050b0b918e1452ff9a0e0bf609',
  'SKILL.md': 'ffcbce0e36e51e16fb4d111849e92ff4e0b86e1e8575c30ae90fc691da3c78af',
  'materials.json': 'f721d5efc7cbbb40f17b35a54c50d5e402834f89c5f1ac21ad268d7282fb12d7',
  'app/index.html': '96254c2e9e21e4a837ef3e1738091b5e53e9655924e7d71d85121ec3e0f121c5',
  'app/serve.py': 'c39b7065af8e398739f61b217d9b2014bca9fdc28d5e5722e55c1d07f921cfe5',
  'tools/check_render.py': 'f7c7d9cb2ab5166655bec5e68bc229f86bda8a30c01470d99971418db31aad5b',
  'tools/export_edit_scene.py': '0ef176965546810129455f38649b4700beb6654301fa509c46c914936e68776d',
  'tools/export_usd_scene.py': '2840e71c9d24da9e1618037fd96429c9d9b76ec3a69e0b7987738428b8203bb6',
  'tools/usd_set_physics.py': 'd0145847193e3286485e909f70933ad1e323ac1717aad7e89580b8658b908a5b',
}

/** Only these exact bytes may travel with a capture, even if the checkout has been edited since setup. */
export async function readTools(directory) {
  return Promise.all(Object.entries(files).map(async ([name, expected]) => {
    const path = join(directory, name)
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.size > 64 * 1024) throw new Error('Unexpected Unsplat file ' + name)
    const data = await fs.readFile(path)
    if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error('Unsplat checksum mismatch for ' + name)
    return { name: 'unsplat/' + name, data }
  }))
}

async function install(directory) {
  await fs.mkdir(dirname(directory), { recursive: true })
  const temp = await fs.mkdtemp(directory + '.tmp-')
  try {
    for (const name of Object.keys(files)) {
      const response = await fetch('https://raw.githubusercontent.com/bhqanhuit/unsplat/' + revision + '/' + name,
        { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(name + ' returned HTTP ' + response.status)
      const path = join(temp, name)
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.writeFile(path, new Uint8Array(await response.arrayBuffer()))
    }
    await readTools(temp)
    await fs.rename(temp, directory)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const directory = resolve(process.argv[2] ?? 'unsplat')
  try {
    await fs.stat(directory)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await install(directory)
  }
  await readTools(directory)
  console.log('Verified Unsplat ' + revision + ' in ' + directory)
}
