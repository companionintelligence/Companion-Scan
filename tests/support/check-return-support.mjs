// Verify that only holes in the six first-pass return views could change.
// node tests/support/check-return-support.mjs CEILING_STEP_INPUTS RETURN_SUPPORT_INPUTS
import assert from 'node:assert/strict'
import { readFrame } from './select-return-views.mjs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const [base, trial] = process.argv.slice(2)
assert(base && trial && base !== trial)
const rooms = (await readdir(base)).sort()
assert(rooms.length)
assert.deepEqual((await readdir(trial)).sort(), rooms)
const report = {}

for (const room of rooms) {
  let added = 0, retained = 0
  for (const pass of ['first', 'second', 'holdout']) {
    const dirs = [base, trial].map(root => join(root, room, pass))
    const [left, right] = await Promise.all(dirs.map(async dir =>
      (await readFile(join(dir, 'keyframes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)))
    assert.equal(left.length, pass === 'holdout' ? 18 : 48)
    assert.equal(right.length, left.length)
    for (let i = 0; i < left.length; i++) {
      const { depth: a } = await readFrame(dirs[0], i, left[i])
      const { depth: b } = await readFrame(dirs[1], i, right[i])
      if (pass !== 'first' || i < 42) {
        assert.deepEqual(left[i], right[i])
        continue
      }
      // Byte counts and hashes can change. Camera, tracking, depth format
      // and every other piece of frame metadata must remain identical.
      const { bytes, sha256, depthSha256 } = left[i]
      assert.deepEqual(left[i], { ...right[i], bytes, sha256, depthSha256 })
      for (let j = 0; j < a.length; j += 2) {
        const before = a.readUInt16LE(j), after = b.readUInt16LE(j)
        if (before) {
          assert.equal(after, before)
          retained++
        } else if (after) added++
      }
    }
  }
  report[room] = { added, retained }
}
console.log(JSON.stringify(report, null, 2))
