/**
 * The LAS 1.2 writer (server/las.ts), read back by a reader written from the specification (./las_reader.ts): the
 * header's fields, the variable length record, the point count, coordinates within the stored step, and colour.
 */
import { assert, assertEquals, assertThrows } from './assert.ts'

import { lasQuantization, writeLas } from '../../../server/las.ts'
import { readLas } from './las_reader.ts'
import { test } from 'node:test'

const CREATED = new Date('2026-11-27T12:00:00Z')
const names = { systemIdentifier: 'LingBot-Map estimate', generatingSoftware: 'Companion Scan LAS export', createdAt: CREATED }

const POSITIONS = [1.2345, -3.0002, 0, 4.5, 2.25, 2.4999, -0.75, 0.001, 1.1]
const RGB = Uint16Array.from([65535, 0, 257, 0, 65535, 514, 12850, 25700, 38550])

test('the header names the version, the writer, the day, and where the points are', () => {
  const written = writeLas({ ...names, positions: POSITIONS, rgb: RGB })
  const las = readLas(written.bytes)
  assertEquals(las.signature, 'LASF')
  assertEquals(las.version, '1.2')
  assertEquals(las.systemIdentifier, 'LingBot-Map estimate')
  assertEquals(las.generatingSoftware, 'Companion Scan LAS export')
  assertEquals([las.creationDay, las.creationYear], [331, 2026], '27 November is day 331')
  assertEquals(las.headerSize, 227)
  assertEquals(las.pointsAt, 227)
  assertEquals(las.vlrCount, 0)
  assertEquals(las.pointFormat, 2)
  assertEquals(las.recordLength, 26)
  assertEquals(las.pointCount, 3)
  assertEquals(las.pointsByReturn, [3, 0, 0, 0, 0])
  assertEquals(written.pointCount, 3)
})

test('coordinates come back within half the stored step, with the header\'s extents those of the stored points', () => {
  const las = readLas(writeLas({ ...names, positions: POSITIONS, rgb: RGB }).bytes)
  assertEquals(las.scale, [0.001, 0.001, 0.001])
  assertEquals(las.offset, [-1, -4, 0], 'each minimum rounded down')
  las.points.forEach((point, i) => {
    for (let k = 0; k < 3; k++) {
      const want = POSITIONS[3 * i + k]!
      assert(Math.abs(point.position[k]! - want) <= las.scale[k]! / 2 + 1e-9, `point ${i} axis ${k}: ${point.position[k]} vs ${want}`)
    }
    assertEquals(point.returnByte, 0b0000_1001, 'return 1 of 1')
  })
  for (let k = 0; k < 3; k++) {
    const stored = las.points.map((p) => p.position[k]!)
    assertEquals(las.min[k], Math.min(...stored))
    assertEquals(las.max[k], Math.max(...stored))
  }
})

test('colour is written as given, and a cloud with none is point format 0', () => {
  const coloured = readLas(writeLas({ ...names, positions: POSITIONS, rgb: RGB }).bytes)
  assertEquals(coloured.points.map((p) => p.rgb), [[65535, 0, 257], [0, 65535, 514], [12850, 25700, 38550]])
  const bare = readLas(writeLas({ ...names, positions: POSITIONS }).bytes)
  assertEquals(bare.pointFormat, 0)
  assertEquals(bare.recordLength, 20)
  assertEquals(bare.points.map((p) => p.rgb), [null, null, null])
  assertEquals(bare.points.length, 3)
})

test('a variable length record sits between the header and the points', () => {
  const data = new TextEncoder().encode('{"scanId":"scan-a"}')
  const las = readLas(writeLas({
    ...names,
    positions: POSITIONS,
    vlrs: [{ userId: 'companion-scan', recordId: 1, description: 'estimated, not surveyed', data }],
  }).bytes)
  assertEquals(las.vlrCount, 1)
  assertEquals(las.pointsAt, 227 + 54 + data.length)
  assertEquals(las.vlrs[0]!.userId, 'companion-scan')
  assertEquals(las.vlrs[0]!.recordId, 1)
  assertEquals(las.vlrs[0]!.description, 'estimated, not surveyed')
  assertEquals(new TextDecoder().decode(las.vlrs[0]!.data), '{"scanId":"scan-a"}')
  assert(Math.abs(las.points[1]!.position[0] - 4.5) <= 0.0005)
})

test('a small cloud gets a finer step, and a huge one a coarser step that still fits 32 bits', () => {
  // A cloud a few centimetres of solver units across: a thousandth would leave about thirty steps.
  const small = [0.5001, 0.5, 0.5, 0.5371, 0.5002, 0.53, 0.51, 0.52, 0.5]
  const las = readLas(writeLas({ ...names, positions: small }).bytes)
  assert(las.scale[0]! <= 0.037 / 1e3, `step ${las.scale[0]}`)
  las.points.forEach((p, i) => p.position.forEach((v, k) => assert(Math.abs(v - small[3 * i + k]!) <= las.scale[0]!)))

  const huge = [0, 0, 0, 5e6, 1, 1]
  const wide = readLas(writeLas({ ...names, positions: huge }).bytes)
  assert(wide.scale[0]! > 0.001, `step ${wide.scale[0]}`)
  assert(Math.abs(wide.points[1]!.position[0] - 5e6) <= wide.scale[0]!)

  assertEquals(lasQuantization([2, 2, 2], [2, 2, 2]), { scale: 0.001, offset: [2, 2, 2] }, 'one point')
})

test('what no record can hold is refused, not written wrong', () => {
  assertThrows(() => writeLas({ ...names, positions: [0, Number.NaN, 0] }), Error, 'not finite')
  assertThrows(() => writeLas({ ...names, positions: [0, 0] }), Error, 'triples')
  assertThrows(() => writeLas({ ...names, positions: [0, 0, 0], rgb: new Uint16Array(6) }), Error, 'colours')
  assertThrows(() => writeLas({ ...names, systemIdentifier: 'x'.repeat(33), positions: [0, 0, 0] }), Error, '32-byte')
  assertThrows(() => writeLas({ ...names, systemIdentifier: 'café', positions: [0, 0, 0] }), Error, 'ASCII')
})
