import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeHistory } from '../../../src/capture/home-history.ts'
import { createHomeStitch } from '../../../src/capture/home-stitch.ts'
import type { CaptureRecord } from '../../../src/scene/store.ts'

test('saved track review separates camera runs, epoch resets and discarded images', () => {
  function photo(arRunId: string, room: number, epoch: number) {
    return { arRunId, captureIndex: room, blob: new Blob(['synthetic']), checkpoint: { room, epoch, wholeHome: true } } as CaptureRecord
  }
  const first = photo('first', 1, 0)
  first.checkpoint!.graph = createHomeStitch().report()
  const { tracks, next } = homeHistory([
    photo('second', 4, 0), first, photo('first', 2, 0), photo('first', 3, 1),
    { ...photo('second', 5, 0), blob: undefined } as CaptureRecord,
    { ...photo('second', 6, 0), checkpoint: { room: 6, epoch: 0 } },
  ])
  assert.equal(next, 5)
  assert.deepEqual(tracks.map(t => [...t.rooms]), [[1, 2], [3], [4]])
  assert.equal(tracks[0]!.graph, first.checkpoint!.graph)
  assert.equal(tracks[1]!.graph, undefined)
  assert.equal(tracks[2]!.graph, undefined)
})
