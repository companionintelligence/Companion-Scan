// Compare withheld pairs, including all refusals. Never conflate an offer with a correct pose.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { rooms, summarizePositions, alignedPosition } from './replay-indoor-position.mjs'
import { boundedFile } from './lib/room-geometry.mjs'

function check(run) {
  assert(run?.simulated === true && ['even','novel'].includes(run.mode) && [16,32].includes(run.maxReferences))
  assert.equal(run.rows.length, rooms.length * 16)
  const byRoom = new Map()
  for (const [index,room] of rooms.entries()) {
    const meta = run.summary[room]
    assert(/^[0-9a-f]{64}$/.test(meta.manifest), 'Missing replay manifest')
    if (run.mode === 'novel') assert.equal(meta.closePairs, 0)
    const rows = run.rows.filter(r => r.room === room)
    assert.equal(rows.length, 16)
    const pairs = new Map()
    for (const r of rows) {
      assert.equal(typeof r.wrongRoom, 'boolean')
      assert.equal(typeof r.accepted, 'boolean')
      assert.equal(r.queryRoom, r.wrongRoom ? rooms[(index+1)%rooms.length] : room)
      assert(Number.isInteger(r.pair) && r.pair >= 0 && r.pair < 8)
      assert.equal(r.first, r.pair === 0 && !r.wrongRoom)
      assert(Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0)
      if (r.accepted && !r.wrongRoom) {
        assert([r.distance,r.heading,r.rotation].every(x => Number.isFinite(x) && x >= 0))
      }
      const key = r.pair + (r.wrongRoom ? 8 : 0)
      assert(!pairs.has(key), 'Duplicate visit')
      pairs.set(key, r)
    }
    byRoom.set(room, pairs)
  }
  return byRoom
}

export function compareRuns(before, after) {
  const a = check(before), b = check(after)
  assert.equal(before.mode, after.mode)
  assert.equal(before.maxReferences, after.maxReferences)
  const changes = {}
  for (const room of rooms) {
    const m = before.summary[room], n = after.summary[room]
    assert.equal(m.manifest, n.manifest, 'Different map or visit inputs for ' + room)
    assert.equal(m.references, n.references)
    const gained = [], lost = []
    for (let i=0; i<8; i++) {
      const was = alignedPosition(a.get(room).get(i)), now = alignedPosition(b.get(room).get(i))
      if (was !== now) (was ? lost : gained).push(i)
    }
    changes[room] = { before: summarizePositions([...a.get(room).values()]),
      after: summarizePositions([...b.get(room).values()]), gained, lost }
  }
  return { simulated: true, mode: before.mode, before: summarizePositions(before.rows), after: summarizePositions(after.rows), changes }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [a,b] = process.argv.slice(2)
  assert(a && b, 'Usage: node scripts/compare-indoor-position.mjs BEFORE.json AFTER.json')
  const read = async path => JSON.parse(await boundedFile(path, 4 << 20))
  console.log(JSON.stringify(compareRuns(await read(a), await read(b)),null,2))
}
