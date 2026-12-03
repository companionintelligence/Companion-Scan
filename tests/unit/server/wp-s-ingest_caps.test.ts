/**
 * The count and per-photo caps on POST /ingest-photos (photoUploadRefusal in server/wp-a-body.ts).
 *
 * The total byte cap does not bound the number of parts, so a flood of tiny photos would write one
 * file each. The route writes no photo past the count and cuts a photo off at the size cap as it
 * arrives, then asks this of the tally of every photo part it was sent (how many, and the largest)
 * and removes what it wrote when this refuses (ingest_stream_server.test.ts).
 */
import { assertEquals } from './assert.ts'
import { photoUploadRefusal } from '../../../server/wp-a-body.ts'
import { test } from 'node:test'

const LIMITS = { maxCount: 1000, maxPartBytes: 12_000_000 }

/** The tally of `count` photos, the largest `largest` bytes. */
function photos(count: number, largest: number): { count: number; largest: number } {
  return { count, largest }
}

test('a tripod capture at its largest (8 spots of 64 photos) is admitted', () => {
  assertEquals(photoUploadRefusal(photos(512, 900_000), LIMITS), null)
})

test('the count cap admits exactly the cap and refuses one more', () => {
  assertEquals(photoUploadRefusal(photos(1000, 1), LIMITS), null, 'at the cap')
  assertEquals(
    photoUploadRefusal(photos(1001, 1), LIMITS),
    'too many photos: 1001 sent, at most 1000 per upload',
    'one over the cap',
  )
})

test('a flood of tiny parts is refused by count, whatever their size', () => {
  const reason = photoUploadRefusal(photos(50_000, 1), LIMITS)
  assertEquals(reason?.startsWith('too many photos'), true)
})

test('a photo over the per-photo cap is refused, even when the count is fine', () => {
  assertEquals(
    photoUploadRefusal(photos(3, 12_000_001), LIMITS),
    'a photo is 12000001 bytes; the limit is 12000000 bytes per photo',
  )
})

test('a photo exactly at the per-photo cap is admitted', () => {
  assertEquals(photoUploadRefusal(photos(1, 12_000_000), LIMITS), null)
})

test('an empty upload has nothing to refuse', () => {
  assertEquals(photoUploadRefusal(photos(0, 0), LIMITS), null)
})
